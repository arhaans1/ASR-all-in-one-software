"use server";

import { createSheet, libraryNativeHref, moveSheet, renameSheet, setSheetBinned, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { runDataAction, type DataResult } from "@/lib/actions";
import { docAccess } from "@/lib/docs";
import { asUser, requireModule } from "@/lib/session";
import { deleteSheetForeverAction } from "./s/[subAccountId]/sheets/actions";

/**
 * Docs and sheets as files in the Library (docs/SHEETS.md "In the Library"): "New file" in a folder, and each item's
 * menu (rename, move, bin, restore, delete forever). Everything runs as the person; docs.* permissions decide, and the
 * database checks the folder belongs to the account.
 */

// Docs' code loads only when a doc is acted on: docs.ts brings the doc converters (marked, sanitize-html, turndown),
// which would otherwise load with every Library page (docs/ARCHITECTURE.md "Heavy modules stay out of the shell").
const docsCore = () => import("@asr/core/docs");

type Kind = "doc" | "sheet";
const kindOf = (k: string): Kind => {
  if (k !== "doc" && k !== "sheet") throw new UserFacingError("Choose a document or a sheet.");
  return k;
};

async function access(sub: string, need: "edit" | "delete") {
  const ctx = await requireModule(sub, "docs");
  const can = docAccess(ctx);
  if (!can.view) throw new UserFacingError("You can't open docs and sheets here.");
  if (need === "edit" && !can.edit) throw new UserFacingError("You can view docs and sheets here but not change them.");
  if (need === "delete" && !can.delete) throw new UserFacingError("Only people who can delete docs and sheets can do that.");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

function refresh(sub: string) {
  revalidatePath(`/s/${sub}/media`);
  revalidatePath(`/s/${sub}/docs`, "layout");
  revalidatePath(`/s/${sub}/sheets`, "layout");
}

/** "New file" → Document or Sheet: a blank one in the folder; returns where it opens. */
export async function createNativeAction(sub: string, kind: string, folderId: string | null): Promise<DataResult<{ id: string; url: string }>> {
  return runDataAction(async () => {
    const k = kindOf(kind);
    const scope = await access(sub, "edit");
    const { createDoc } = k === "doc" ? await docsCore() : { createDoc: null };
    const id = await asUser(async (tx) =>
      createDoc ? (await createDoc(tx, scope, { title: "Untitled document", folderId })).id : (await createSheet(tx, scope, { title: "Untitled sheet", folderId })).id,
    );
    refresh(sub);
    return { id, url: libraryNativeHref(sub, { kind: k, id }) };
  }, "createLibraryNative");
}

export async function renameNativeAction(sub: string, kind: string, id: string, title: string): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const k = kindOf(kind);
    const scope = await access(sub, "edit");
    if (k === "sheet") {
      await asUser((tx) => renameSheet(tx, scope, id, title));
      refresh(sub);
      return null;
    }
    const { getDoc, saveDoc } = await docsCore();
    await asUser(async (tx) => {
      if (!(await getDoc(tx, sub, id))) throw new UserFacingError("That doc doesn't exist.");
      await saveDoc(tx, scope, id, { title });
    });
    refresh(sub);
    return null;
  }, "renameLibraryNative");
}

export async function moveNativeAction(sub: string, kind: string, id: string, folderId: string | null): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const k = kindOf(kind);
    const scope = await access(sub, "edit");
    const to = { folderId, libraryFolder: null };
    const moveDoc = k === "doc" ? (await docsCore()).moveDoc : null;
    await asUser((tx) => (moveDoc ? moveDoc(tx, scope, id, to) : moveSheet(tx, scope, id, to)));
    refresh(sub);
    return null;
  }, "moveLibraryNative");
}

/** Delete (to the bin, the Library's Archived) or Restore. */
export async function binNativeAction(sub: string, kind: string, id: string, binned: boolean): Promise<DataResult<null>> {
  return runDataAction(async () => {
    const k = kindOf(kind);
    const scope = await access(sub, "delete");
    const setDocBinned = k === "doc" ? (await docsCore()).setDocBinned : null;
    await asUser((tx) => (setDocBinned ? setDocBinned(tx, scope, id, binned) : setSheetBinned(tx, scope, id, binned)));
    refresh(sub);
    return null;
  }, "binLibraryNative");
}

/** Delete forever (binned ones only; a doc's imported file and images go too). */
export async function deleteNativeForeverAction(sub: string, kind: string, id: string): Promise<DataResult<null>> {
  if (kind !== "doc" && kind !== "sheet") return { error: "Choose a document or a sheet." };
  const state =
    kind === "doc"
      ? await (await import("./s/[subAccountId]/docs/actions")).deleteDocForeverAction(sub, id, undefined, new FormData())
      : await deleteSheetForeverAction(sub, id, undefined, new FormData());
  if (state?.error) return { error: state.error };
  refresh(sub);
  return { ok: true, data: null };
}
