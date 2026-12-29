import { agencyFunnelTypes, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { FUNNEL_KIND_KEYS } from "./funnel-settings";
import { BUILTIN_FUNNEL_TYPES, cleanFunnelTemplate, funnelTemplateInput, normalizeFunnelKey, type AgencyFunnelType, type FunnelTypePhase } from "./project-templates";

/**
 * Funnel types and task templates per agency (docs/ONBOARDING-REVAMP.md §9). An agency uses the built-in list until it
 * customises; the first change copies that list into `agency_funnel_types` (keeping the built-in keys, which accounts
 * and projects hold), so nothing changes for accounts already on a type. Types the agency adds get "agency_<slug>"
 * keys. Keys never change; types are archived, never deleted. Agency members read them; `client_delivery.manage`
 * changes them (RLS), and the database checks every template again.
 */

export type AgencyFunnelTypes = { customised: boolean; types: AgencyFunnelType[] };

const rowToType = (r: typeof agencyFunnelTypes.$inferSelect): AgencyFunnelType => ({
  key: r.key,
  name: r.name,
  projectName: r.projectName,
  builderType: r.builderType,
  template: (r.template ?? []) as FunnelTypePhase[],
  archived: r.archivedAt !== null,
});

/** The agency's funnel types in order (archived ones last, only when asked), or the built-in list before it customises. */
export async function listAgencyFunnelTypes(tx: UserTx, agencyId: string, opts: { includeArchived?: boolean } = {}): Promise<AgencyFunnelTypes> {
  const rows = await tx.select().from(agencyFunnelTypes).where(eq(agencyFunnelTypes.agencyId, agencyId)).orderBy(asc(agencyFunnelTypes.position), asc(agencyFunnelTypes.createdAt));
  if (!rows.length) return { customised: false, types: BUILTIN_FUNNEL_TYPES };
  const types = rows.map(rowToType);
  return { customised: true, types: opts.includeArchived ? [...types.filter((t) => !t.archived), ...types.filter((t) => t.archived)] : types.filter((t) => !t.archived) };
}

/** One of the agency's funnel types by key (old spellings mapped); archived ones only with `includeArchived`. */
export async function getAgencyFunnelType(tx: UserTx, agencyId: string, key: unknown, opts: { includeArchived?: boolean } = {}): Promise<AgencyFunnelType | null> {
  const k = normalizeFunnelKey(key);
  if (!k) return null;
  const { types } = await listAgencyFunnelTypes(tx, agencyId, { includeArchived: opts.includeArchived });
  return types.find((t) => t.key === k) ?? null;
}

async function guarded<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    const msg = String((error as { cause?: { message?: string } }).cause?.message ?? "");
    if (code === "42501") throw new UserFacingError("Only agency owners and admins can change funnel types.");
    if (code === "22023") throw new UserFacingError(`${msg.replace(/^[a-z]/, (c) => c.toUpperCase())}.`);
    if (code === "23505") throw new UserFacingError("There's already a funnel type with that key.");
    throw error;
  }
}

/** Copies the built-in list into the agency's own (the first change does this). Returns whether it copied. */
export async function customiseFunnelTypes(tx: UserTx, agencyId: string): Promise<boolean> {
  const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(agencyFunnelTypes).where(eq(agencyFunnelTypes.agencyId, agencyId))) as [{ n: number }];
  if (n > 0) return false;
  await guarded(() =>
    tx.insert(agencyFunnelTypes).values(BUILTIN_FUNNEL_TYPES.map((t, position) => ({ agencyId, key: t.key, name: t.name, projectName: t.projectName, builderType: t.builderType, template: t.template, position }))),
  );
  return true;
}

const builderType = z.enum(FUNNEL_KIND_KEYS as [string, ...string[]]).nullable();
const typeName = z.string().trim().min(1, "Name the funnel type").max(80, "Funnel type names can be up to 80 characters");
const projectName = z.string().trim().min(1, "Name the project").max(120, "Project names can be up to 120 characters");

const parse = <T extends z.ZodType>(schema: T, input: unknown): z.output<T> => {
  const r = schema.safeParse(input);
  if (!r.success) throw new UserFacingError(r.error.issues[0]?.message ?? "Check the funnel type.");
  return r.data;
};

export const createFunnelTypeInput = z.object({
  name: typeName,
  projectName: projectName.optional(),
  builderType: builderType.optional(),
  /** Start from a copy of this type's template (otherwise empty). */
  copyFrom: z.string().optional(),
});

/** "Webinar Funnel" for "Webinar", "Workshop funnel" stays as it is. */
const defaultProjectName = (name: string) => (/funnel$/i.test(name) ? name : `${name} Funnel`);
const slug = (name: string) =>
  name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 50) || "type";

/** Adds a funnel type ("agency_<slug>" key) at the end of the list. Returns it. */
export async function createAgencyFunnelType(tx: UserTx, agencyId: string, input: z.input<typeof createFunnelTypeInput>): Promise<AgencyFunnelType> {
  const v = parse(createFunnelTypeInput, input);
  await customiseFunnelTypes(tx, agencyId);
  const rows = await tx.select({ key: agencyFunnelTypes.key, position: agencyFunnelTypes.position }).from(agencyFunnelTypes).where(eq(agencyFunnelTypes.agencyId, agencyId));
  const source = v.copyFrom ? await getAgencyFunnelType(tx, agencyId, v.copyFrom, { includeArchived: true }) : null;
  if (v.copyFrom && !source) throw new UserFacingError("The funnel type to copy wasn't found.");
  const base = `agency_${slug(v.name)}`;
  let key = base;
  for (let i = 2; rows.some((r) => r.key === key); i++) key = `${base}_${i}`;
  const [row] = await guarded(() =>
    tx
      .insert(agencyFunnelTypes)
      .values({
        agencyId,
        key,
        name: v.name,
        projectName: v.projectName ?? defaultProjectName(v.name),
        builderType: v.builderType ?? source?.builderType ?? null,
        template: source?.template ?? [],
        position: rows.reduce((m, r) => Math.max(m, r.position + 1), 0),
      })
      .returning(),
  );
  return rowToType(row!);
}

/**
 * Adds a built-in funnel type the agency's own list doesn't have (one added to the built-in list after the agency
 * customised, like Lead generation and Start from scratch) at the end of the list. An archived copy is brought back
 * instead. Returns it.
 */
export async function addBuiltinFunnelType(tx: UserTx, agencyId: string, key: string): Promise<AgencyFunnelType> {
  const builtin = BUILTIN_FUNNEL_TYPES.find((t) => t.key === normalizeFunnelKey(key));
  if (!builtin) throw new UserFacingError("That isn't one of the built-in funnel types.");
  if (await customiseFunnelTypes(tx, agencyId)) return builtin;
  const rows = await tx.select({ key: agencyFunnelTypes.key, position: agencyFunnelTypes.position, archivedAt: agencyFunnelTypes.archivedAt }).from(agencyFunnelTypes).where(eq(agencyFunnelTypes.agencyId, agencyId));
  const existing = rows.find((r) => r.key === builtin.key);
  if (existing) {
    if (existing.archivedAt) await archiveAgencyFunnelType(tx, agencyId, builtin.key, false);
    return (await getAgencyFunnelType(tx, agencyId, builtin.key))!;
  }
  const [row] = await guarded(() =>
    tx
      .insert(agencyFunnelTypes)
      .values({
        agencyId,
        key: builtin.key,
        name: builtin.name,
        projectName: builtin.projectName,
        builderType: builtin.builderType,
        template: builtin.template,
        position: rows.reduce((m, r) => Math.max(m, r.position + 1), 0),
      })
      .returning(),
  );
  return rowToType(row!);
}

/** After an update that changed nothing: the type is missing, or RLS hid the row from someone who can't change it. */
async function missingOrDenied(tx: UserTx, agencyId: string, key: string): Promise<never> {
  const [row] = await tx.select({ key: agencyFunnelTypes.key }).from(agencyFunnelTypes).where(and(eq(agencyFunnelTypes.agencyId, agencyId), eq(agencyFunnelTypes.key, key)));
  throw new UserFacingError(row ? "Only agency owners and admins can change funnel types." : "Funnel type not found.");
}

export const updateFunnelTypeInput = z.object({
  name: typeName.optional(),
  projectName: projectName.optional(),
  builderType: builderType.optional(),
  template: funnelTemplateInput.optional(),
});

/** Renames a funnel type, changes its project name, builder type or template. Fields left out stay as they are. */
export async function updateAgencyFunnelType(tx: UserTx, agencyId: string, key: string, input: z.input<typeof updateFunnelTypeInput>): Promise<AgencyFunnelType> {
  const v = parse(updateFunnelTypeInput, input);
  await customiseFunnelTypes(tx, agencyId);
  const set = {
    ...(v.name !== undefined ? { name: v.name } : {}),
    ...(v.projectName !== undefined ? { projectName: v.projectName } : {}),
    ...(v.builderType !== undefined ? { builderType: v.builderType } : {}),
    ...(v.template !== undefined ? { template: cleanFunnelTemplate(v.template) } : {}),
  };
  if (!Object.keys(set).length) {
    const same = await getAgencyFunnelType(tx, agencyId, key, { includeArchived: true });
    if (!same) throw new UserFacingError("Funnel type not found.");
    return same;
  }
  const [row] = await guarded(() =>
    tx
      .update(agencyFunnelTypes)
      .set(set)
      .where(and(eq(agencyFunnelTypes.agencyId, agencyId), eq(agencyFunnelTypes.key, key)))
      .returning(),
  );
  if (!row) return missingOrDenied(tx, agencyId, key);
  return rowToType(row);
}

/** Archives a funnel type (accounts and projects on it keep it) or brings it back. At least one stays. */
export async function archiveAgencyFunnelType(tx: UserTx, agencyId: string, key: string, archived = true) {
  await customiseFunnelTypes(tx, agencyId);
  if (archived) {
    const { types } = await listAgencyFunnelTypes(tx, agencyId);
    if (types.length === 1 && types[0]!.key === key) throw new UserFacingError("Keep at least one funnel type.");
  }
  const rows = await guarded(() =>
    tx
      .update(agencyFunnelTypes)
      .set({ archivedAt: archived ? new Date() : null })
      .where(and(eq(agencyFunnelTypes.agencyId, agencyId), eq(agencyFunnelTypes.key, key)))
      .returning({ key: agencyFunnelTypes.key }),
  );
  if (!rows.length) await missingOrDenied(tx, agencyId, key);
}

/** Puts the funnel types in this order (keys not listed keep their place after the listed ones). */
export async function reorderAgencyFunnelTypes(tx: UserTx, agencyId: string, keys: string[]) {
  if (new Set(keys).size !== keys.length) throw new UserFacingError("A funnel type is listed twice.");
  await customiseFunnelTypes(tx, agencyId);
  const rows = await tx.select({ key: agencyFunnelTypes.key, position: agencyFunnelTypes.position }).from(agencyFunnelTypes).where(eq(agencyFunnelTypes.agencyId, agencyId)).orderBy(asc(agencyFunnelTypes.position));
  const unknown = keys.find((k) => !rows.some((r) => r.key === k));
  if (unknown) throw new UserFacingError(`Funnel type ${unknown} not found.`);
  const order = [...keys, ...rows.map((r) => r.key).filter((k) => !keys.includes(k))];
  for (const [position, key] of order.entries()) {
    const updated = await guarded(() =>
      tx
        .update(agencyFunnelTypes)
        .set({ position })
        .where(and(eq(agencyFunnelTypes.agencyId, agencyId), eq(agencyFunnelTypes.key, key)))
        .returning({ key: agencyFunnelTypes.key }),
    );
    if (!updated.length) await missingOrDenied(tx, agencyId, key);
  }
}

/** The name of the account's funnel type for anyone who can open the account (the client too), or null. */
export async function accountFunnelTypeName(tx: UserTx, subAccountId: string, key: string | null): Promise<string | null> {
  return key ? funnelTypeLabel(key, await savedFunnelTypeName(tx, subAccountId)) : null;
}

/** The account's funnel type as its agency named it; null for a built-in one or none. */
export async function savedFunnelTypeName(tx: UserTx, subAccountId: string): Promise<string | null> {
  const [row] = await tx.execute<{ name: string | null }>(sql`select app.funnel_type_name(${subAccountId}::uuid) as name`);
  return row?.name ?? null;
}

export const funnelTypeLabel = (key: string | null, saved: string | null): string | null => (key ? (saved ?? BUILTIN_FUNNEL_TYPES.find((t) => t.key === key)?.name ?? null) : null);
