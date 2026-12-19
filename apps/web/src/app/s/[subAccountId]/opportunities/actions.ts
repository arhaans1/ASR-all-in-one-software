"use server";

import {
  setPipelineAllowDuplicates,
  addNote,
  addStage,
  bulkAssignDealOwner,
  bulkDeleteOpportunities,
  bulkEnrollDealContacts,
  bulkTagDealContacts,
  bulkUpdateOpportunities,
  listNotes,
  contactPeek,
  visibleModules,
  type ContactPeek,
  savePreferences,
  canManage,
  createOpportunity,
  createPipeline,
  DEAL_IMPORT_BATCH_MAX,
  importOpportunities,
  isPermissionDenied,
  type DealImportOptions,
  type DealImportResult,
  type DealImportRow,
  deleteOpportunity,
  deletePipeline,
  deleteStage,
  DuplicateDealError,
  listCustomFields,
  moveOpportunity,
  parseCustomValues,
  renamePipeline,
  renameStage,
  reorderStages,
  updateOpportunity,
  UserFacingError,
  dealHistory,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import type { UserTx } from "@asr/db";
import { rawCustomValues } from "@/components/custom-field-input";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const boardPath = (subAccountId: string) => `/s/${subAccountId}/opportunities`;

/** Deal custom field values from the form, validated against the account's deal fields. */
async function dealCustom(tx: UserTx, subAccountId: string, form: FormData) {
  const defs = await listCustomFields(tx, subAccountId, "opportunity");
  const parsed = parseCustomValues(defs, rawCustomValues(defs, form));
  if (parsed.errors.length) throw new UserFacingError(parsed.errors[0]!);
  return { set: parsed.set, clear: parsed.clear };
}

async function requirePipelineManager(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "opportunities");
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can change pipelines.");
  return ctx;
}

// ── Deals ───────────────────────────────────────────────────────────────────────────

export async function createOpportunityAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "opportunities");
    try {
      await asUser(async (tx) =>
        createOpportunity(
          tx,
          { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId },
          {
            pipelineId: formText(form, "pipelineId"),
            stageId: formText(form, "stageId"),
            contactId: formText(form, "contactId"),
            title: formText(form, "title"),
            value: formText(form, "value") || 0,
            currency: formText(form, "currency") || "INR",
            productId: formText(form, "productId"),
          },
          await dealCustom(tx, subAccountId, form),
          { allowDuplicate: formText(form, "allowDuplicate") === "1" },
        ),
      );
    } catch (error) {
      // The contact already has an open deal here: the board asks before adding another (with a link to that deal).
      if (error instanceof DuplicateDealError) {
        // "duplicate_deal_only": the pipeline allows one open deal per contact, so there's no "Add anyway".
        return { ok: false, error: error.message, code: error.canAddAnyway ? error.code : `${error.code}_only`, link: `${boardPath(subAccountId)}?deal=${error.existing.id}` };
      }
      throw error;
    }
    revalidatePath(boardPath(subAccountId));
    return { message: "Deal added." };
  });
}

/** Called directly by the board when a card is dropped on another stage. */
export async function moveOpportunityAction(subAccountId: string, opportunityId: string, stageId: string): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "opportunities");
    const moved = await asUser((tx) => moveOpportunity(tx, subAccountId, opportunityId, stageId));
    if (!moved) throw new UserFacingError("That deal no longer exists.");
    revalidatePath(boardPath(subAccountId));
  });
}

export async function updateOpportunityAction(
  subAccountId: string,
  opportunityId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "opportunities");
    await asUser(async (tx) => {
      const stageId = formText(form, "stageId");
      if (stageId) await moveOpportunity(tx, subAccountId, opportunityId, stageId);
      await updateOpportunity(
        tx,
        subAccountId,
        opportunityId,
        {
          title: formText(form, "title"),
          value: formText(form, "value") || 0,
          contactId: formText(form, "contactId"),
          status: formText(form, "status") as "open",
          lostReason: formText(form, "lostReason"),
        },
        await dealCustom(tx, subAccountId, form),
      );
    });
    revalidatePath(boardPath(subAccountId));
    return { message: "Deal saved." };
  });
}

export async function deleteOpportunityAction(subAccountId: string, opportunityId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "opportunities");
    await asUser((tx) => deleteOpportunity(tx, subAccountId, opportunityId));
    revalidatePath(boardPath(subAccountId));
    return { message: "Deal deleted." };
  });
}

// ── Pipelines and stages (admins and agency staff) ──────────────────────────────────

export async function createPipelineAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requirePipelineManager(subAccountId);
    const stages = formText(form, "stages")
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    await asUser((tx) =>
      createPipeline(tx, { agencyId: ctx.agency.id, subAccountId }, { name: formText(form, "name"), stages: stages.length ? stages : undefined }),
    );
    revalidatePath(boardPath(subAccountId));
    return { message: "Pipeline created." };
  });
}

export async function renamePipelineAction(subAccountId: string, pipelineId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requirePipelineManager(subAccountId);
    await asUser((tx) => renamePipeline(tx, subAccountId, pipelineId, formText(form, "name")));
    revalidatePath(boardPath(subAccountId));
    return { message: "Pipeline renamed." };
  });
}

/** Edit pipeline's "Allow duplicate deals" switch (docs/CONTACTS.md "Duplicate deals"). */
export async function setPipelineDuplicatesAction(subAccountId: string, pipelineId: string, allow: boolean): Promise<ActionState> {
  return runAction(async () => {
    await requirePipelineManager(subAccountId);
    await asUser((tx) => setPipelineAllowDuplicates(tx, subAccountId, pipelineId, allow));
    revalidatePath(boardPath(subAccountId));
    return { message: allow ? "Duplicate deals allowed in this pipeline." : "One open deal per contact in this pipeline." };
  });
}

export async function deletePipelineAction(subAccountId: string, pipelineId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requirePipelineManager(subAccountId);
    await asUser((tx) => deletePipeline(tx, subAccountId, pipelineId));
    revalidatePath(boardPath(subAccountId));
    return { message: "Pipeline deleted." };
  });
}

export async function addStageAction(subAccountId: string, pipelineId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requirePipelineManager(subAccountId);
    await asUser((tx) => addStage(tx, { agencyId: ctx.agency.id, subAccountId }, pipelineId, formText(form, "name")));
    revalidatePath(boardPath(subAccountId));
    return { message: "Stage added." };
  });
}

export async function renameStageAction(subAccountId: string, stageId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requirePipelineManager(subAccountId);
    await asUser((tx) => renameStage(tx, subAccountId, stageId, formText(form, "name")));
    revalidatePath(boardPath(subAccountId));
    return { message: "Stage renamed." };
  });
}

/** Called directly by the stage list after drag-to-reorder. */
export async function reorderStagesAction(subAccountId: string, pipelineId: string, stageIds: string[]): Promise<ActionState> {
  return runAction(async () => {
    await requirePipelineManager(subAccountId);
    await asUser((tx) => reorderStages(tx, subAccountId, pipelineId, stageIds));
    revalidatePath(boardPath(subAccountId));
  });
}

export async function deleteStageAction(subAccountId: string, stageId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requirePipelineManager(subAccountId);
    await asUser((tx) => deleteStage(tx, subAccountId, stageId, formText(form, "moveTo") || null));
    revalidatePath(boardPath(subAccountId));
    return { message: "Stage deleted." };
  });
}

// ── Deal cards: per-person card fields, and the contact's notes ─────────────────────

export async function saveCardFieldsAction(subAccountId: string, fields: string[]): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "opportunities");
    await asUser((tx) => savePreferences(tx, ctx.userId, { dealCard: fields }));
    revalidatePath(boardPath(subAccountId));
    return null;
  });
}

export type DealHistoryRow = { id: string; at: string; kind: string; text: string; by: string | null };

/** The deal window's History: stage, value, owner and status changes with who and when (docs/CONTACTS.md "Deal history"). */
export async function dealHistoryAction(subAccountId: string, dealId: string): Promise<DataResult<DealHistoryRow[]>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "opportunities");
    const rows = await asUser((tx) => dealHistory(tx, subAccountId, dealId));
    return rows.map((r) => ({ id: r.id, at: r.at.toISOString(), kind: r.kind, text: r.text, by: r.by }));
  });
}

export type DealNote = { id: string; body: string; createdAt: string; author: string };

export async function dealNotesAction(subAccountId: string, contactId: string): Promise<DataResult<DealNote[]>> {
  return runDataAction(async () => {
    await requireModule(subAccountId, "contacts");
    const notes = await asUser((tx) => listNotes(tx, subAccountId, contactId));
    return notes.map((n) => ({ id: n.id, body: n.body, createdAt: n.createdAt.toISOString(), author: n.authorName || n.authorEmail || "Someone" }));
  });
}

/** The contact drawer on a deal card (docs/CONTACTS.md "Contact drawer"): read only, as the person (RLS). */
export async function contactPeekAction(subAccountId: string, contactId: string): Promise<DataResult<ContactPeek>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    const visible = new Set(visibleModules(ctx.level, ctx.modules).map((m) => m.key as string));
    const peek = await asUser((tx) => contactPeek(tx, subAccountId, contactId, { calendars: visible.has("calendars"), payments: visible.has("payments"), deals: visible.has("opportunities") }));
    if (!peek) throw new UserFacingError("This contact was deleted or you can't see it.");
    return peek;
  });
}

export async function addDealNoteAction(subAccountId: string, contactId: string, body: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const ctx = await requireModule(subAccountId, "contacts");
    await asUser((tx) => addNote(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, contactId, { body }));
    revalidatePath(boardPath(subAccountId));
    return null;
  });
}

// ── List view: bulk actions ─────────────────────────────────────────────────────────

/** Moves the selected deals to a stage and/or sets their status (the list view's bulk bar). */
export async function bulkUpdateDealsAction(
  subAccountId: string,
  ids: string[],
  change: { stageId?: string; status?: "open" | "won" | "lost" | "abandoned"; lostReason?: string },
): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "opportunities");
    const n = await asUser((tx) => bulkUpdateOpportunities(tx, subAccountId, ids, change));
    revalidatePath(boardPath(subAccountId));
    return { message: `${n} ${n === 1 ? "deal" : "deals"} updated.` };
  });
}

export async function bulkDeleteDealsAction(subAccountId: string, ids: string[]): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "opportunities");
    const n = await asUser((tx) => bulkDeleteOpportunities(tx, subAccountId, ids));
    revalidatePath(boardPath(subAccountId));
    return { message: `${n} ${n === 1 ? "deal" : "deals"} deleted.` };
  });
}

/** Gives the selected deals an owner, or clears it (the list view's bulk bar). */
export async function bulkDealOwnerAction(subAccountId: string, ids: string[], userId: string | null): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireModule(subAccountId, "opportunities");
    const n = await asUser((tx) => bulkAssignDealOwner(tx, { agencyId: ctx.agency.id, subAccountId }, ids, userId));
    revalidatePath(boardPath(subAccountId));
    const deals = `${n} ${n === 1 ? "deal" : "deals"}`;
    return { message: userId ? `Assigned ${deals}.` : `Removed the owner from ${deals}.` };
  });
}

/** Adds or removes a tag on the contacts of the selected deals. */
export async function bulkDealTagAction(subAccountId: string, ids: string[], tag: string, mode: "add" | "remove"): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "opportunities");
    const n = await asUser((tx) => bulkTagDealContacts(tx, subAccountId, ids, tag, mode));
    revalidatePath(boardPath(subAccountId));
    const people = `${n.toLocaleString("en-IN")} ${n === 1 ? "contact" : "contacts"}`;
    return { message: mode === "add" ? `Tagged ${people}.` : `Untagged ${people}.` };
  });
}

/** Adds the contacts of the selected deals to an active automation. */
export async function bulkDealEnrollAction(subAccountId: string, ids: string[], workflowId: string): Promise<ActionState> {
  return runAction(async () => {
    await requireModule(subAccountId, "opportunities");
    const { added, contacts } = await asUser((tx) => bulkEnrollDealContacts(tx, subAccountId, ids, workflowId));
    revalidatePath(boardPath(subAccountId));
    const people = (n: number) => `${n.toLocaleString("en-IN")} ${n === 1 ? "contact" : "contacts"}`;
    const skipped = contacts - added;
    return { message: `Added ${people(added)} to the automation.${skipped > 0 ? ` ${people(skipped)} already in it were skipped.` : ""}` };
  });
}

// ── Import ──────────────────────────────────────────────────────────────────────────

/** One batch of mapped spreadsheet rows from the deal import wizard. */
export async function importDealsBatchAction(
  subAccountId: string,
  rows: DealImportRow[],
  options: DealImportOptions,
): Promise<{ ok: true; result: DealImportResult } | { ok: false; error: string }> {
  try {
    const ctx = await requireModule(subAccountId, "opportunities");
    if (!Array.isArray(rows) || rows.length > DEAL_IMPORT_BATCH_MAX) throw new UserFacingError("Too many rows in one batch.");
    const result = await asUser((tx) => importOpportunities(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, rows, options));
    revalidatePath(boardPath(subAccountId));
    return { ok: true, result };
  } catch (error) {
    if (error instanceof UserFacingError) return { ok: false, error: error.message };
    if (isPermissionDenied(error)) return { ok: false, error: "You don't have permission to add these deals or contacts." };
    console.error("deal import batch failed", error);
    return { ok: false, error: "Something went wrong importing this batch." };
  }
}
