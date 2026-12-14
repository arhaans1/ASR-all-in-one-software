"use server";

import {
  addSheetComment,
  createSheet,
  deleteSheetComment,
  editSheetComment,
  listSheetComments,
  moveSheetComments,
  setSheetCommentResolved,
  sheetCommentsStamp,
  sheetCommentViews,
  type SheetCommentThreadView,
  deleteSheetForever,
  duplicateSheet,
  getSheet,
  getSheetRevision,
  nameCurrentSheetVersion,
  restoreSheetVersion,
  saveSheet,
  SheetConflictError,
  SHEET_LIMITS,
  setSheetBinned,
  UserFacingError,
} from "@asr/core";
import * as Sentry from "@sentry/nextjs";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { gunzipSync, gzipSync } from "node:zlib";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { docAccess } from "@/lib/docs";
import { asUser, canUseLibrary, requireModule } from "@/lib/session";

const base = (sub: string) => `/s/${sub}/sheets`;

/** The Library folder a form names (import from a folder's "New file" menu); the database checks it's this account's. */
const formFolder = (form: FormData) => {
  const id = formText(form, "folderId");
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? id : null;
};

/** Sheets use the docs keys (docs/SHEETS.md "Access"); the database checks every write again. */
async function access(sub: string, need: "view" | "edit" | "delete") {
  const ctx = await requireModule(sub, "docs");
  const can = docAccess(ctx);
  if (!can.view) throw new UserFacingError("You can't open sheets here.");
  if (need === "edit" && !can.edit) throw new UserFacingError("You can view sheets here but not edit them.");
  if (need === "delete" && !can.delete) throw new UserFacingError("Only people who can delete docs and sheets can do that.");
  return { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId };
}

type Result<T = object> = ({ ok: true } & T) | { ok: false; error: string; conflictRevision?: number };

async function step<T extends object>(name: string, fn: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, ...(await fn()) };
  } catch (error) {
    if (error instanceof SheetConflictError) return { ok: false, error: error.message, conflictRevision: error.revision };
    if (error instanceof UserFacingError) return { ok: false, error: error.message };
    console.error(error);
    Sentry.captureException(error, { tags: { kind: "server_action", action: name } });
    return { ok: false, error: name === "saveSheet" ? "Couldn't save. Check your connection; we'll keep trying." : "Something went wrong. Try again." };
  }
}

/** "New sheet": a blank sheet, then its editor. */
export async function createSheetAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    const scope = await access(sub, "edit");
    id = (await asUser((tx) => createSheet(tx, scope, { title: formText(form, "title") || null }))).id;
  }, "createSheet");
  if (result?.error || !id) return result;
  revalidatePath(base(sub));
  redirect(`${base(sub)}/${id}`);
}

/**
 * "Import": an Excel (.xlsx) or CSV file, a Google Sheets link (shared as "Anyone with the link"), or a Google Sheet
 * picked from Drive (sent as its Excel export) becomes a new sheet, then its editor.
 */
export async function importSheetAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  let id = "";
  let warnings: string[] = [];
  const result = await runAction(async () => {
    const scope = await access(sub, "edit");
    // Loaded here, not at the top: it brings the Excel reader (exceljs, ~1 MB), and this file's actions are part of
    // every page that shows the Library's Import button, which then loaded it on each cold start.
    const { downloadSheetFile, importSheetFile, SHEET_FILE_MAX_BYTES } = await import("@asr/core/sheet-xlsx");
    const file = form.get("file");
    const link = formText(form, "link");
    let got: { data: Buffer; name: string };
    if (file instanceof File && file.size > 0) {
      if (file.size > SHEET_FILE_MAX_BYTES) throw new UserFacingError("Spreadsheet files can be up to 10 MB.");
      got = { data: Buffer.from(await file.arrayBuffer()), name: file.name || "Spreadsheet.xlsx" };
    } else if (link) got = await downloadSheetFile(link);
    else throw new UserFacingError("Choose an Excel or CSV file, or paste a Google Sheets link.");
    const imported = await importSheetFile(got.data, got.name);
    warnings = imported.warnings;
    id = (await asUser((tx) => createSheet(tx, scope, { title: imported.title, data: imported.data, source: imported.source, folderId: formFolder(form) }))).id;
  }, "importSheet");
  if (result?.error || !id) return result;
  revalidatePath(base(sub));
  redirect(`${base(sub)}/${id}${warnings.length ? `?imported=${encodeURIComponent(warnings.join(" "))}` : ""}`);
}

export type SaveSheetResult = Result<{ revision: number; editedAt: string; title: string }>;

/**
 * The editor's autosave: `data` is the workbook as gzipped JSON (a Blob), `title` the title, `baseRevision` the revision
 * the change was made on. A save on an older revision is refused; the editor merges and saves again.
 */
export async function saveSheetAction(sub: string, sheetId: string, form: FormData): Promise<SaveSheetResult> {
  return step("saveSheet", async () => {
    const scope = await access(sub, "edit");
    const baseRevision = Number(form.get("baseRevision"));
    if (!Number.isInteger(baseRevision) || baseRevision < 1) throw new UserFacingError("Reload the sheet and try again.");
    const file = form.get("data");
    let data: unknown;
    if (file instanceof Blob && file.size > 0) {
      let json: string;
      try {
        json = gunzipSync(Buffer.from(await file.arrayBuffer()), { maxOutputLength: SHEET_LIMITS.totalBytes + 1024 * 1024 }).toString("utf8");
      } catch {
        throw new UserFacingError("This spreadsheet is too big to save (over 10 MB). Split it into smaller sheets.");
      }
      data = JSON.parse(json);
    }
    const title = form.has("title") ? formText(form, "title") : undefined;
    const places = parsePlaces(form.get("commentPlaces"));
    const saved = await asUser(async (tx) => {
      const out = await saveSheet(tx, scope, sheetId, { title, data, baseRevision });
      // Comments the editor moved with their cells (rows or columns inserted or deleted).
      if (places) await moveSheetComments(tx, sub, sheetId, places);
      return out;
    });
    return { revision: saved.revision, editedAt: saved.editedAt.toISOString(), title: saved.title };
  });
}

/** `{ threadId: { tabId, cell } }` from the editor, checked. */
function parsePlaces(raw: FormDataEntryValue | null): Record<string, { tabId: string; cell: string }> | null {
  if (typeof raw !== "string" || !raw || raw.length > 200_000) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const out: Record<string, { tabId: string; cell: string }> = {};
    for (const [id, p] of Object.entries(parsed as Record<string, { tabId?: unknown; cell?: unknown }>).slice(0, 5000)) {
      if (/^[0-9a-f-]{36}$/.test(id) && typeof p?.tabId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(p.tabId) && typeof p.cell === "string" && /^[A-Z]{1,3}[1-9][0-9]{0,5}$/.test(p.cell))
        out[id] = { tabId: p.tabId, cell: p.cell };
    }
    return out;
  } catch {
    return null;
  }
}

/** The sheet as saved now (gzipped, base64): the editor merges it into unsaved changes, or shows it as is. */
export async function loadSheetAction(sub: string, sheetId: string): Promise<Result<{ data: string; title: string; revision: number; editedAt: string; updatedByName: string | null }>> {
  return step("loadSheet", async () => {
    await access(sub, "view");
    const sheet = await asUser((tx) => getSheet(tx, sub, sheetId));
    if (!sheet) throw new UserFacingError("This sheet was deleted.");
    return {
      data: gzipSync(JSON.stringify(sheet.data)).toString("base64"),
      title: sheet.title,
      revision: sheet.revision,
      editedAt: sheet.editedAt.toISOString(),
      updatedByName: sheet.updatedByName,
    };
  });
}

/** The 10-second check for other people's saves (and comments). */
export async function sheetRevisionAction(sub: string, sheetId: string): Promise<Result<{ revision: number; title: string; binned: boolean; comments: string }>> {
  return step("sheetRevision", async () => {
    await access(sub, "view");
    const [row, comments] = await asUser((tx) => Promise.all([getSheetRevision(tx, sub, sheetId), sheetCommentsStamp(tx, sub, sheetId)]));
    if (!row) throw new UserFacingError("This sheet was deleted.");
    return { revision: row.revision, title: row.title, binned: !!row.archivedAt, comments };
  });
}

// ── Comments (docs/SHEETS.md "Comments"): from Univer's comment panel; anyone who can open the sheet comments. ──────

/** The sheet's comment threads as the editor's panel shows them, and the stamp that changes with them. */
export async function sheetCommentsAction(sub: string, sheetId: string): Promise<Result<{ threads: SheetCommentThreadView[]; stamp: string }>> {
  return step("sheetComments", async () => {
    await access(sub, "view");
    return asUser(async (tx) => ({ threads: sheetCommentViews(await listSheetComments(tx, sub, sheetId)), stamp: await sheetCommentsStamp(tx, sub, sheetId) }));
  });
}

export async function addSheetCommentAction(
  sub: string,
  sheetId: string,
  input: { body: string; parentId?: string | null; tabId?: string | null; cell?: string | null },
): Promise<Result<{ id: string; threadId: string }>> {
  return step("addSheetComment", async () => {
    const scope = await access(sub, "view");
    const tab = typeof input.tabId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(input.tabId) ? input.tabId : null;
    const made = await asUser((tx) =>
      addSheetComment(tx, scope, sheetId, { body: String(input.body ?? "").slice(0, 20_000), parentId: input.parentId || null, tab, cell: typeof input.cell === "string" ? input.cell.slice(0, 20) : null }),
    );
    return { id: made.id, threadId: made.threadId };
  });
}

export async function editSheetCommentAction(sub: string, commentId: string, body: string): Promise<Result> {
  return step("editSheetComment", async () => {
    const scope = await access(sub, "view");
    await asUser((tx) => editSheetComment(tx, scope, commentId, String(body ?? "").slice(0, 20_000)));
    return {};
  });
}

export async function resolveSheetCommentAction(sub: string, commentId: string, resolved: boolean): Promise<Result> {
  return step("resolveSheetComment", async () => {
    await access(sub, "view");
    await asUser((tx) => setSheetCommentResolved(tx, sub, commentId, !!resolved));
    return {};
  });
}

export async function deleteSheetCommentAction(sub: string, commentId: string): Promise<Result> {
  return step("deleteSheetComment", async () => {
    await access(sub, "view");
    await asUser((tx) => deleteSheetComment(tx, sub, commentId));
    return {};
  });
}

export async function duplicateSheetAction(sub: string, sheetId: string, _: ActionState, __: FormData): Promise<ActionState> {
  let id = "";
  const result = await runAction(async () => {
    const scope = await access(sub, "edit");
    id = (await asUser((tx) => duplicateSheet(tx, scope, sheetId))).id;
  }, "duplicateSheet");
  if (result?.error || !id) return result;
  revalidatePath(base(sub));
  redirect(`${base(sub)}/${id}`);
}

export async function binSheetAction(sub: string, sheetId: string, _: ActionState, __: FormData): Promise<ActionState> {
  let folderId: string | null = null;
  const result = await runAction(async () => {
    const scope = await access(sub, "delete");
    folderId = (await asUser((tx) => setSheetBinned(tx, scope, sheetId, true))).folderId;
  }, "binSheet");
  if (result?.error) return result;
  revalidatePath(base(sub));
  revalidatePath(`/s/${sub}/media`);
  // Back to the folder it was in (it now shows under Archived there); people without the Library get the old list.
  redirect(canUseLibrary(await requireModule(sub, "docs")) ? `/s/${sub}/media?f=${folderId ?? "unfiled"}` : base(sub));
}

export async function restoreSheetAction(sub: string, sheetId: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    const scope = await access(sub, "delete");
    await asUser((tx) => setSheetBinned(tx, scope, sheetId, false));
    revalidatePath(base(sub), "layout");
  }, "restoreSheet");
}

export async function deleteSheetForeverAction(sub: string, sheetId: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    await access(sub, "delete");
    await asUser((tx) => deleteSheetForever(tx, sub, sheetId));
    revalidatePath(base(sub), "layout");
  }, "deleteSheetForever");
}

export async function nameSheetVersionAction(sub: string, sheetId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const scope = await access(sub, "edit");
    await asUser((tx) => nameCurrentSheetVersion(tx, scope, sheetId, formText(form, "label")));
    revalidatePath(`${base(sub)}/${sheetId}`, "layout");
  }, "nameSheetVersion");
}

export async function restoreSheetVersionAction(sub: string, sheetId: string, versionId: string, _: ActionState, __: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const scope = await access(sub, "edit");
    await asUser((tx) => restoreSheetVersion(tx, scope, sheetId, versionId));
  }, "restoreSheetVersion");
  if (result?.error) return result;
  revalidatePath(`${base(sub)}/${sheetId}`, "layout");
  redirect(`${base(sub)}/${sheetId}`);
}
