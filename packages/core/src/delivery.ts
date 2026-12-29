import { agencyDelivery, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { starterLibraryFolders, type DeliveryStarter, DELIVERY_STARTERS } from "./delivery-starter";
import { UserFacingError } from "./errors";
import type { LibraryTemplateFolder } from "./library-client";
import { MEDIA_FOLDERS } from "./media-client";
import { BUILTIN_ONBOARDING_STEPS, cleanOnboardingSteps, type OnboardingStep } from "./onboarding-steps";
import { INTAKE_SECTIONS, type IntakeSection, type IntakeUploadKind } from "./client-intake-form";
import { cleanIntakeForm, formForSteps, resolveIntakeForm, toStoredIntakeForm, type StoredIntakeSection } from "./intake-form-builder";

/**
 * Client delivery (docs/ONBOARDING-REVAMP.md §9): how an agency delivers to its managed client accounts. This part
 * holds the Library folder template; the database applies it to new accounts (app.library_apply_template) and checks
 * its shape again. Agency members read it; `client_delivery.manage` changes it (RLS).
 */

export type AgencyDelivery = { exists: boolean; starter: DeliveryStarter | null; libraryFolders: LibraryTemplateFolder[]; updatedAt: string | null };

const key = z
  .string()
  .trim()
  .regex(/^[a-z0-9_]{1,40}$/, "Folder keys use lower-case letters, digits and _");
const name = z
  .string()
  .trim()
  .min(1, "Give every folder a name")
  .max(80, "Folder names can be up to 80 characters")
  .refine((n) => !n.includes("/"), "Folder names can't contain /");
const files = z.array(z.enum(MEDIA_FOLDERS)).max(10).optional();

const uniqueBy = <T>(list: T[], by: (x: T) => string) => new Set(list.map(by)).size === list.length;

const childFolder = z.object({ key, name, files });
const tabFolder = z.object({ key, name, files, funnels: z.boolean().optional(), responses: z.boolean().optional(), children: z.array(childFolder).max(30).optional() });

export const libraryTemplateInput = z
  .array(tabFolder)
  .max(30, "Up to 30 top-level folders")
  .refine((tabs) => uniqueBy(tabs, (t) => t.key) && uniqueBy(tabs, (t) => t.name.toLowerCase()), "Two top-level folders share a name")
  .refine((tabs) => tabs.every((t) => uniqueBy(t.children ?? [], (c) => c.key) && uniqueBy(t.children ?? [], (c) => c.name.toLowerCase())), "Two folders in the same place share a name")
  .refine((tabs) => tabs.filter((t) => t.funnels).length <= 1, "Only one folder can hold the funnels")
  .refine((tabs) => tabs.filter((t) => t.responses).length <= 1, "Only one folder can show the onboarding answers");

/** Drops empty optional fields so the stored JSON stays small and stable. */
function clean(folders: z.output<typeof libraryTemplateInput>): LibraryTemplateFolder[] {
  return folders.map((t) => ({
    key: t.key,
    name: t.name,
    ...(t.files?.length ? { files: t.files } : {}),
    ...(t.funnels ? { funnels: true } : {}),
    ...(t.responses ? { responses: true } : {}),
    ...(t.children?.length ? { children: t.children.map((c) => ({ key: c.key, name: c.name, ...(c.files?.length ? { files: c.files } : {}) })) } : {}),
  }));
}

export async function getAgencyDelivery(tx: UserTx, agencyId: string): Promise<AgencyDelivery> {
  const [row] = await tx.select().from(agencyDelivery).where(eq(agencyDelivery.agencyId, agencyId)).limit(1);
  if (!row) return { exists: false, starter: null, libraryFolders: [], updatedAt: null };
  return { exists: true, starter: row.starter && row.starter in DELIVERY_STARTERS ? (row.starter as DeliveryStarter) : null, libraryFolders: row.libraryFolders ?? [], updatedAt: row.updatedAt.toISOString() };
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    const msg = String((error as { cause?: { message?: string } }).cause?.message ?? "");
    if (code === "42501") throw new UserFacingError("You don't have permission to change client delivery.");
    if (code === "22023") throw new UserFacingError(`${msg.replace(/^[a-z]/, (c) => c.toUpperCase())}.`);
    throw error;
  }
}

/** Starts the agency's setup from a built-in starter (a copy it then owns) or blank. Replaces what was there. */
export async function startAgencyDelivery(tx: UserTx, agencyId: string, starter: DeliveryStarter | null) {
  const folders = starter ? starterLibraryFolders(starter) : [];
  await guarded(() =>
    tx
      .insert(agencyDelivery)
      .values({ agencyId, starter, libraryFolders: folders })
      .onConflictDoUpdate({ target: agencyDelivery.agencyId, set: { starter, libraryFolders: folders } }),
  );
}

/** Saves the Library folder template. New managed accounts get it; existing ones only through "Apply". */
export async function saveLibraryTemplate(tx: UserTx, agencyId: string, input: unknown): Promise<LibraryTemplateFolder[]> {
  const parsed = libraryTemplateInput.safeParse(input);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]?.message ?? "Check the folders.");
  const folders = clean(parsed.data);
  await guarded(() =>
    tx
      .insert(agencyDelivery)
      .values({ agencyId, libraryFolders: folders })
      .onConflictDoUpdate({ target: agencyDelivery.agencyId, set: { libraryFolders: folders } }),
  );
  return folders;
}

/** Adds the template's missing folders to every live client account of the agency (never removes or renames). */
export async function applyLibraryTemplate(tx: UserTx, agencyId: string): Promise<number> {
  const rows = await guarded(() => tx.execute<{ n: number }>(sql`select app.library_apply_template_all(${agencyId}::uuid) as n`));
  return Number(rows[0]?.n ?? 0);
}

// ── Onboarding steps ────────────────────────────────────────────────────────────────────────────────────────────

/** The agency's onboarding checklist; `customised` is false while it uses the built-in steps. */
export async function getAgencyOnboardingSteps(tx: UserTx, agencyId: string): Promise<{ customised: boolean; steps: OnboardingStep[] }> {
  const [row] = await tx.select({ steps: agencyDelivery.onboardingSteps }).from(agencyDelivery).where(eq(agencyDelivery.agencyId, agencyId)).limit(1);
  return row?.steps ? { customised: true, steps: row.steps as OnboardingStep[] } : { customised: false, steps: BUILTIN_ONBOARDING_STEPS };
}

/**
 * Saves the onboarding checklist (null goes back to the built-in steps). Projects launched from now on get it; the
 * client's checklist follows it straight away. Needs Client delivery set up first (a starter or blank).
 */
export async function saveOnboardingSteps(tx: UserTx, agencyId: string, input: unknown): Promise<{ customised: boolean; steps: OnboardingStep[] }> {
  let steps: OnboardingStep[] | null = null;
  if (input !== null) {
    try {
      steps = cleanOnboardingSteps(input);
    } catch (error) {
      throw new UserFacingError((error as Error).message);
    }
  }
  const [exists] = await tx.select({ id: agencyDelivery.agencyId }).from(agencyDelivery).where(eq(agencyDelivery.agencyId, agencyId)).limit(1);
  if (!exists) throw new UserFacingError("Set up client delivery first: copy the starter or start blank.");
  const rows = await guarded(() => tx.update(agencyDelivery).set({ onboardingSteps: steps }).where(eq(agencyDelivery.agencyId, agencyId)).returning({ id: agencyDelivery.agencyId }));
  if (!rows.length) throw new UserFacingError("You don't have permission to change client delivery.");
  return steps ? { customised: true, steps } : { customised: false, steps: BUILTIN_ONBOARDING_STEPS };
}

/** A client account's onboarding checklist, for the client's screens too (app.account_onboarding_steps). */
export async function accountOnboardingSteps(tx: UserTx, subAccountId: string): Promise<OnboardingStep[]> {
  const rows = await tx.execute<{ steps: OnboardingStep[] | null }>(sql`select app.account_onboarding_steps(${subAccountId}::uuid) as steps`);
  return rows[0]?.steps ?? BUILTIN_ONBOARDING_STEPS;
}

// ── The onboarding form (intake form builder, docs/ONBOARDING-REVAMP.md §9) ─────────────────────────────────────

/** The agency's onboarding form as the editor and MCP read it: the built-in form until it's changed. */
export async function getAgencyIntakeForm(tx: UserTx, agencyId: string): Promise<{ customised: boolean; sections: StoredIntakeSection[] }> {
  const [row] = await tx.select({ form: agencyDelivery.intakeForm }).from(agencyDelivery).where(eq(agencyDelivery.agencyId, agencyId)).limit(1);
  return row?.form ? { customised: true, sections: toStoredIntakeForm(resolveIntakeForm(row.form)) } : { customised: false, sections: toStoredIntakeForm(INTAKE_SECTIONS) };
}

/**
 * Saves the onboarding form (null goes back to the built-in form). Every account's client sees it straight away;
 * answers already given stay saved (a removed question's answer is kept, just not shown). Needs Client delivery set up.
 */
export async function saveIntakeForm(tx: UserTx, agencyId: string, input: unknown): Promise<{ customised: boolean; sections: StoredIntakeSection[] }> {
  let form: StoredIntakeSection[] | null = null;
  if (input !== null) {
    try {
      form = cleanIntakeForm(input);
    } catch (error) {
      throw new UserFacingError((error as Error).message);
    }
  }
  const [exists] = await tx.select({ id: agencyDelivery.agencyId }).from(agencyDelivery).where(eq(agencyDelivery.agencyId, agencyId)).limit(1);
  if (!exists) throw new UserFacingError("Set up client delivery first: copy the starter or start blank.");
  const rows = await guarded(() => tx.update(agencyDelivery).set({ intakeForm: form }).where(eq(agencyDelivery.agencyId, agencyId)).returning({ id: agencyDelivery.agencyId }));
  if (!rows.length) throw new UserFacingError("You don't have permission to change client delivery.");
  return getAgencyIntakeForm(tx, agencyId);
}

/**
 * What a client account's client is asked (app.account_intake_form, also for the client's screens): the agency's form,
 * without the domain, payment and Meta sections or the uploads whose onboarding step the agency removed.
 */
export async function accountIntakeForm(tx: UserTx, subAccountId: string, stepsLoad: Promise<OnboardingStep[]> = accountOnboardingSteps(tx, subAccountId)): Promise<{ sections: IntakeSection[]; uploads: IntakeUploadKind[] }> {
  const [rows, steps] = await Promise.all([tx.execute<{ form: unknown }>(sql`select app.account_intake_form(${subAccountId}::uuid) as form`), stepsLoad]);
  return formForSteps(resolveIntakeForm(rows[0]?.form ?? null), steps);
}
