"use server";

import {
  addFunnelStep,
  type addFunnelStepInput,
  canManage,
  duplicateFunnelStep,
  copyFunnelToAccount,
  type FunnelCopyGap,
  deleteFunnel,
  deleteFunnels,
  duplicateFunnel,
  funnelStepReferences,
  moveFunnelStep,
  publishFunnelStepPage,
  removeFunnelStep,
  renameFunnel,
  renameFunnelStep,
  setFunnelStepPath,
  setFunnelStepUrl,
  type FunnelStepReference,
  instantiateFunnelTemplate,
  publishFunnel,
  saveFunnelSettings,
  setFunnelDomain,
  resetFunnelAutomations,
  AutomationChangesNeedConfirm,
  type AutomationsReport,
  type PendingAutomationChange,
  setFunnelChecklistItem,
  setFunnelLook,
  unpublishFunnel,
  updatePaidVsl,
  UserFacingError,
  createFolder,
  renameFolder,
  deleteFolder,
  moveToFolder,
  saveFunnelStepSettings,
  moveFunnelStepToFunnel,
  deletePage,
  type FolderKind,
  type FunnelSettings,
  type ProviderKey,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import type { z } from "zod";
import { redirect } from "next/navigation";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { purgeAccountPages } from "@/lib/public-cache";

const base = (subAccountId: string) => `/s/${subAccountId}/funnels`;

async function adminScope(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "funnels");
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can create and change funnels.");
  return { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
}

/** "Duplicate" on a funnel (docs/FUNNELS.md "Duplicating a funnel"): a draft copy with its own pages, forms and automations; opens it. */
export async function duplicateFunnelAction(subAccountId: string, funnelId: string, _: ActionState): Promise<ActionState> {
  let id = "";
  const state = await runAction(async () => {
    const scope = await adminScope(subAccountId);
    id = (await asUser((tx) => duplicateFunnel(tx, scope, funnelId))).id;
    revalidatePath(base(subAccountId));
  });
  if (state?.error) return state;
  redirect(`${base(subAccountId)}/${id}`);
}

const GAP_LABELS: Record<FunnelCopyGap, string> = {
  product: "the offer product",
  calendar: "the booking calendar",
  metaDataset: "the Meta dataset",
  productSteps: "the checkout and upsell steps' products",
};

/** "Copy to account" (docs/FUNNELS.md "Copying a funnel to another client account"): a draft copy in another client account. */
export async function copyFunnelToAccountAction(subAccountId: string, funnelId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const scope = await adminScope(subAccountId);
    const target = String(form.get("target") ?? "");
    if (!target) throw new UserFacingError("Pick the client account to copy it to.");
    const copy = await asUser((tx) => copyFunnelToAccount(tx, scope, funnelId, target));
    revalidatePath(base(target));
    const gaps = copy.gaps.map((g) => GAP_LABELS[g]);
    return {
      ok: true,
      message: `Copied as a draft: "${copy.name}" in the other account.${gaps.length ? ` Set ${gaps.join(", ")} again there.` : ""}`,
    };
  });
}

export async function createFunnelAction(subAccountId: string, input: { type: string; name: string; settings: Partial<FunnelSettings> }): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const scope = await adminScope(subAccountId);
    const { id } = await asUser((tx) => instantiateFunnelTemplate(tx, scope, input));
    revalidatePath(base(subAccountId));
    return id;
  }, "createFunnel");
}

/**
 * Saves the settings form. Without bookAfterMinutes the "Book your call" delay is kept (it's edited on the watch page).
 * The funnel's automations are only re-pointed (docs/FUNNELS.md "Settings and the funnel's automations"); when that
 * needs steps changed, added or removed, nothing is saved and the list comes back for the person to confirm.
 */
export async function saveFunnelSettingsAction(subAccountId: string, funnelId: string, settings: Omit<FunnelSettings, "bookAfterMinutes"> & { bookAfterMinutes?: number }, confirmAutomationChanges = false): Promise<DataResult<{ automations: AutomationsReport } | { confirm: PendingAutomationChange[] }>> {
  return runDataAction(async () => {
    const scope = await adminScope(subAccountId);
    try {
      const { automations } = await asUser((tx) => saveFunnelSettings(tx, scope, funnelId, settings, { confirmAutomationChanges }));
      revalidatePath(`${base(subAccountId)}/${funnelId}`);
      return { automations };
    } catch (error) {
      if (error instanceof AutomationChangesNeedConfirm) return { confirm: error.changes };
      throw error;
    }
  });
}

/** The site domain the funnel's links use; null: automatic. Published pages link to the next step on it. */
export async function setFunnelDomainAction(subAccountId: string, funnelId: string, domainId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    await asUser((tx) => setFunnelDomain(tx, subAccountId, funnelId, domainId));
    purgeAccountPages(subAccountId);
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

/** "Reset automations to template": only when someone asks for it. Each automation's old version stays in its History. */
export async function resetFunnelAutomationsAction(subAccountId: string, funnelId: string): Promise<DataResult<{ count: number }>> {
  return runDataAction(async () => {
    const scope = await adminScope(subAccountId);
    const { reset } = await asUser((tx) => resetFunnelAutomations(tx, scope, funnelId));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    revalidatePath(`/s/${subAccountId}/automations`);
    return { count: reset.length };
  });
}

export async function setChecklistItemAction(subAccountId: string, funnelId: string, key: string, done: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    await asUser((tx) => setFunnelChecklistItem(tx, subAccountId, funnelId, key, done));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

/** Paid VSL: the payment gateway the funnel's checkout uses (it must be connected). */
export async function setPaidVslGatewayAction(subAccountId: string, funnelId: string, gateway: ProviderKey): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const scope = await adminScope(subAccountId);
    await asUser((tx) => updatePaidVsl(tx, scope, funnelId, { gateway }));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

/** Publishes or unpublishes; the data is a warning to show after publishing (the payment gateway isn't connected, no Zoom / Meet link yet), or null. */
export async function publishFunnelAction(subAccountId: string, funnelId: string, on: boolean, allowPlaceholders = false): Promise<DataResult<string | null>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    const warning = await asUser(async (tx) => {
      if (on) return (await publishFunnel(tx, subAccountId, funnelId, { allowPlaceholders })).warning;
      await unpublishFunnel(tx, subAccountId, funnelId);
      return null;
    });
    purgeAccountPages(subAccountId);
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return warning;
  });
}

export async function deleteFunnelAction(subAccountId: string, funnelId: string, _: ActionState, formData: FormData): Promise<ActionState> {
  const state = await runAction(async () => {
    await adminScope(subAccountId);
    await asUser((tx) => deleteFunnel(tx, subAccountId, funnelId, { keepPages: formData.get("keepPages") === "on" }));
    purgeAccountPages(subAccountId);
  });
  if (state?.error) return state;
  redirect(base(subAccountId));
}

// ---- Funnel steps (Overview tab) ----

export async function renameFunnelStepAction(subAccountId: string, funnelId: string, stepId: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    await asUser((tx) => renameFunnelStep(tx, subAccountId, funnelId, stepId, name));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

export async function setFunnelStepPathAction(subAccountId: string, funnelId: string, stepId: string, slug: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    const r = await asUser((tx) => setFunnelStepPath(tx, subAccountId, funnelId, stepId, slug));
    // The old address redirects now, not when the edge-cached copy runs out (docs/FUNNELS.md "Speed").
    purgeAccountPages(subAccountId);
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return r.slug;
  });
}

export async function setFunnelStepUrlAction(subAccountId: string, funnelId: string, stepId: string, url: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    await asUser((tx) => setFunnelStepUrl(tx, subAccountId, funnelId, stepId, url));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

export async function moveFunnelStepAction(subAccountId: string, funnelId: string, stepId: string, toIndex: number): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    await asUser((tx) => moveFunnelStep(tx, subAccountId, funnelId, stepId, toIndex));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

export async function addFunnelStepAction(
  subAccountId: string,
  funnelId: string,
  input: z.input<typeof addFunnelStepInput>,
): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const scope = await adminScope(subAccountId);
    await asUser((tx) => addFunnelStep(tx, scope, funnelId, input));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

export async function publishFunnelStepPageAction(subAccountId: string, funnelId: string, stepId: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    await asUser((tx) => publishFunnelStepPage(tx, subAccountId, funnelId, stepId));
    purgeAccountPages(subAccountId);
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

export async function funnelStepReferencesAction(subAccountId: string, funnelId: string, stepId: string): Promise<DataResult<FunnelStepReference[]>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    return asUser((tx) => funnelStepReferences(tx, subAccountId, funnelId, stepId));
  });
}

/** Duplicate a step in its funnel, or (with `toFunnelId`) copy it to the end of another funnel of the account. */
export async function duplicateFunnelStepAction(subAccountId: string, funnelId: string, stepId: string, toFunnelId?: string): Promise<DataResult<{ funnelName: string }>> {
  return runDataAction(async () => {
    const scope = await adminScope(subAccountId);
    const r = await asUser((tx) => duplicateFunnelStep(tx, scope, funnelId, stepId, { toFunnelId }));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    if (r!.funnelId !== funnelId) revalidatePath(`${base(subAccountId)}/${r!.funnelId}`);
    return { funnelName: r!.funnelName };
  });
}

export async function removeFunnelStepAction(subAccountId: string, funnelId: string, stepId: string, force: boolean, alsoDeletePage = false): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    await asUser(async (tx) => {
      const r = await removeFunnelStep(tx, subAccountId, funnelId, stepId, { force });
      // "Delete the page too" (the step menu's Delete): its address stops working.
      if (alsoDeletePage && r?.pageKept) await deletePage(tx, subAccountId, r.pageKept);
    });
    if (alsoDeletePage) purgeAccountPages(subAccountId);
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return null;
  });
}

/** The step's quick settings drawer and Page settings tab: name, address, search and share details, page code. */
export async function saveFunnelStepSettingsAction(
  subAccountId: string,
  funnelId: string,
  stepId: string,
  input: { name?: string; slug?: string; seoTitle?: string; seoDescription?: string; seoImage?: string | null; noindex?: boolean; headCode?: string; bodyCode?: string },
): Promise<DataResult<{ changed: string[]; previousSlug: string | null }>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    const r = await asUser((tx) => saveFunnelStepSettings(tx, subAccountId, funnelId, stepId, input));
    if (r.changed.includes("address")) purgeAccountPages(subAccountId);
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return r;
  });
}

/** The step menu's "Move to another funnel". */
export async function moveFunnelStepToFunnelAction(subAccountId: string, funnelId: string, stepId: string, toFunnelId: string): Promise<DataResult<{ funnelName: string }>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    const r = await asUser((tx) => moveFunnelStepToFunnel(tx, subAccountId, funnelId, stepId, toFunnelId));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    revalidatePath(`${base(subAccountId)}/${toFunnelId}`);
    return { funnelName: r!.funnelName };
  });
}

/** Funnel look (docs/FUNNELS.md "Funnel look"): colour, style and fonts on every section page of the funnel (drafts). */
export async function setFunnelLookAction(subAccountId: string, funnelId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await adminScope(subAccountId);
    const r = await asUser((tx) =>
      setFunnelLook(tx, subAccountId, funnelId, {
        primaryColor: formText(form, "primaryColor") || undefined,
        style: formText(form, "style") === "dark" ? "dark" : "light",
        font: formText(form, "font") === "serif" ? "serif" : "sans",
        headingFont: formText(form, "headingFont"),
        bodyFont: formText(form, "bodyFont"),
      }),
    );
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    const pages = `${r.updated} page${r.updated === 1 ? "" : "s"}`;
    return { message: `Look set on ${pages}${r.skipped ? ` (${r.skipped} website page${r.skipped === 1 ? "" : "s"} kept their own)` : ""}. Publish the funnel to make it live.` };
  });
}

// ---- Folders on the Funnels and Websites lists (docs/FUNNELS.md "Funnels list and folders") ----

async function folderScope(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "funnels");
  return { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId };
}

const listPath = (subAccountId: string, kind: FolderKind) => (kind === "website" ? `/s/${subAccountId}/websites` : base(subAccountId));

export async function createFolderAction(subAccountId: string, kind: FolderKind, name: string, websiteId?: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const scope = await folderScope(subAccountId);
    const id = await asUser((tx) => createFolder(tx, scope, { kind, name, websiteId }));
    revalidatePath(listPath(subAccountId, kind));
    return id;
  });
}

export async function renameFolderAction(subAccountId: string, kind: FolderKind, folderId: string, name: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    await folderScope(subAccountId);
    await asUser((tx) => renameFolder(tx, subAccountId, folderId, name));
    revalidatePath(listPath(subAccountId, kind));
    return null;
  });
}

export async function deleteFolderAction(subAccountId: string, kind: FolderKind, folderId: string): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await folderScope(subAccountId);
    const r = await asUser((tx) => deleteFolder(tx, subAccountId, folderId));
    revalidatePath(listPath(subAccountId, kind));
    return r.kept;
  });
}

export async function moveToFolderAction(subAccountId: string, kind: FolderKind, ids: string[], folderId: string | null): Promise<DataResult<number>> {
  return runDataAction(async () => {
    await folderScope(subAccountId);
    const n = await asUser((tx) => moveToFolder(tx, subAccountId, kind, ids, folderId));
    revalidatePath(listPath(subAccountId, kind));
    return n;
  });
}

/** Row menu on the Funnels list: duplicate, copy to account and delete without opening the funnel. */
export async function duplicateFunnelRowAction(subAccountId: string, funnelId: string): Promise<DataResult<{ id: string; name: string }>> {
  return runDataAction(async () => {
    const scope = await adminScope(subAccountId);
    const copy = await asUser((tx) => duplicateFunnel(tx, scope, funnelId));
    revalidatePath(base(subAccountId));
    return copy;
  });
}

export async function copyFunnelRowAction(subAccountId: string, funnelId: string, target: string): Promise<DataResult<string>> {
  return runDataAction(async () => {
    const scope = await adminScope(subAccountId);
    if (!target) throw new UserFacingError("Pick the client account to copy it to.");
    const copy = await asUser((tx) => copyFunnelToAccount(tx, scope, funnelId, target));
    revalidatePath(base(target));
    const gaps = copy.gaps.map((g) => GAP_LABELS[g]);
    return `Copied as a draft: "${copy.name}" in the other account.${gaps.length ? ` Set ${gaps.join(", ")} again there.` : ""}`;
  });
}

/** The Funnels list's bulk Delete: the funnels and their step pages (unless `keepPages`); forms and automations stay. */
export async function deleteFunnelsAction(subAccountId: string, funnelIds: string[], keepPages = false): Promise<DataResult<{ funnels: number; pagesDeleted: number; keptPages: string[] }>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    const r = await asUser((tx) => deleteFunnels(tx, subAccountId, funnelIds, { keepPages }));
    purgeAccountPages(subAccountId);
    revalidatePath(base(subAccountId));
    return r;
  });
}

/** Rename a funnel (the Funnels list's row menu and the funnel page's header). */
export async function renameFunnelAction(subAccountId: string, funnelId: string, name: string): Promise<DataResult<{ name: string }>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    const r = await asUser((tx) => renameFunnel(tx, subAccountId, funnelId, name));
    revalidatePath(base(subAccountId));
    revalidatePath(`${base(subAccountId)}/${funnelId}`);
    return r;
  });
}

export async function deleteFunnelRowAction(subAccountId: string, funnelId: string, keepPages = false): Promise<DataResult<{ pagesDeleted: number; keptPages: string[] }>> {
  return runDataAction(async () => {
    await adminScope(subAccountId);
    const r = await asUser((tx) => deleteFunnel(tx, subAccountId, funnelId, { keepPages }));
    purgeAccountPages(subAccountId);
    revalidatePath(base(subAccountId));
    return r;
  });
}
