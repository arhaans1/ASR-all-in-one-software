"use server";

import {
  addBuiltinFunnelType,
  applyLibraryTemplate,
  archiveAgencyFunnelType,
  createAgencyFunnelType,
  DELIVERY_STARTERS,
  reorderAgencyFunnelTypes,
  saveIntakeForm,
  saveLibraryTemplate,
  saveOnboardingSteps,
  setAgencyOnboardingVideo,
  startAgencyDelivery,
  updateAgencyFunnelType,
  UserFacingError,
  type AgencyFunnelType,
  type DeliveryStarter,
  type FunnelTypePhase,
  type LibraryTemplateFolder,
  type OnboardingStep,
  type StoredIntakeSection,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, assertAgencySection } from "@/lib/session";

/** Client delivery (docs/ONBOARDING-REVAMP.md §9). RLS lets only `client_delivery.manage` write; this checks first for a clear message. */
async function manager(agencyId: string) {
  const ctx = await assertAgencySection(agencyId, "client_delivery");
  if (!ctx.permissions.includes("client_delivery.manage")) throw new UserFacingError("Only agency owners and admins can change client delivery.");
  return ctx;
}

const page = (agencyId: string) => `/agency/${agencyId}/client-delivery`;

export async function startDeliveryAction(agencyId: string, starter: DeliveryStarter | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await manager(agencyId);
    if (starter && !(starter in DELIVERY_STARTERS)) throw new UserFacingError("Unknown starter.");
    await asUser((tx) => startAgencyDelivery(tx, agencyId, starter));
    revalidatePath(page(agencyId));
    return null;
  }, "startDelivery");
}

export async function saveLibraryTemplateAction(agencyId: string, folders: LibraryTemplateFolder[]): Promise<DataResult<LibraryTemplateFolder[]>> {
  return runDataAction(async () => {
    await manager(agencyId);
    const saved = await asUser((tx) => saveLibraryTemplate(tx, agencyId, folders));
    revalidatePath(page(agencyId));
    return saved;
  }, "saveLibraryTemplate");
}

export async function applyLibraryTemplateAction(agencyId: string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await manager(agencyId);
    return asUser((tx) => applyLibraryTemplate(tx, agencyId));
  }, "applyLibraryTemplate");
}

// ── Funnel types and task templates ─────────────────────────────────────────────────────────────────────────────

/** "New funnel type": opens its template editor. */
export async function createFunnelTypeAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  let key = "";
  const state = await runAction(async () => {
    await manager(agencyId);
    const t = await asUser((tx) =>
      createAgencyFunnelType(tx, agencyId, { name: formText(form, "name"), projectName: formText(form, "projectName") || undefined, copyFrom: formText(form, "copyFrom") || undefined }),
    );
    key = t.key;
  });
  if (state?.error) return state;
  revalidatePath(page(agencyId));
  redirect(`${page(agencyId)}/funnel-types/${key}`);
}

export async function saveFunnelTypeAction(agencyId: string, key: string, patch: { name: string; projectName: string; builderType: string | null; template: FunnelTypePhase[] }): Promise<DataResult<AgencyFunnelType>> {
  return runDataAction(async () => {
    await manager(agencyId);
    const saved = await asUser((tx) => updateAgencyFunnelType(tx, agencyId, key, patch));
    revalidatePath(page(agencyId));
    return saved;
  }, "saveFunnelType");
}

export async function archiveFunnelTypeAction(agencyId: string, key: string, archived: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await manager(agencyId);
    await asUser((tx) => archiveAgencyFunnelType(tx, agencyId, key, archived));
    revalidatePath(page(agencyId));
    return null;
  }, "archiveFunnelType");
}

export async function addBuiltinFunnelTypeAction(agencyId: string, key: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await manager(agencyId);
    await asUser((tx) => addBuiltinFunnelType(tx, agencyId, key));
    revalidatePath(page(agencyId));
    return null;
  }, "addBuiltinFunnelType");
}

export async function reorderFunnelTypesAction(agencyId: string, keys: string[]): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await manager(agencyId);
    await asUser((tx) => reorderAgencyFunnelTypes(tx, agencyId, keys));
    revalidatePath(page(agencyId));
    return null;
  }, "reorderFunnelTypes");
}

// ── Onboarding steps ────────────────────────────────────────────────────────────────────────────────────────────

/** Saves the onboarding checklist; null goes back to the built-in steps. */
export async function saveOnboardingStepsAction(agencyId: string, steps: OnboardingStep[] | null): Promise<DataResult<{ customised: boolean; steps: OnboardingStep[] }>> {
  return runDataAction(async () => {
    await manager(agencyId);
    const saved = await asUser((tx) => saveOnboardingSteps(tx, agencyId, steps));
    revalidatePath(page(agencyId));
    return saved;
  }, "saveOnboardingSteps");
}

/** Saves the agency's onboarding form (null: back to the built-in form). Clients see it straight away. */
export async function saveIntakeFormAction(agencyId: string, sections: StoredIntakeSection[] | null): Promise<DataResult<{ customised: boolean; sections: StoredIntakeSection[] }>> {
  return runDataAction(async () => {
    await manager(agencyId);
    const saved = await asUser((tx) => saveIntakeForm(tx, agencyId, sections));
    revalidatePath(page(agencyId));
    return saved;
  }, "saveIntakeForm");
}

/** Client delivery → Onboarding video (docs/ONBOARDING-REVAMP.md "Onboarding video"); empty clears it. */
export async function saveOnboardingVideoAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await manager(agencyId);
    const url = await asUser((tx) => setAgencyOnboardingVideo(tx, agencyId, formText(form, "url"), formText(form, "poster")));
    revalidatePath(page(agencyId));
    return { message: url ? "Saved: clients of locked accounts see it the first time they sign in" : "Removed: no video" };
  });
}
