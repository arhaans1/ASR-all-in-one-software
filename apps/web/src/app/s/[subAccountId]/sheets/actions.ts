"use server";

import {
  createSheet,
  downloadSheetFile,
  importSheetFile,
  SHEET_FILE_MAX_BYTES,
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
import { asUser, requireModule } from "@/lib/session";

const base = (sub: string) => `/s/${sub}/sheets`;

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
    id = (await asUser((tx) => createSheet(tx, scope, { title: imported.title, data: imported.data, source: imported.source }))).id;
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
    const saved = await asUser((tx) => saveSheet(tx, scope, sheetId, { title, data, baseRevision }));
    return { revision: saved.revision, editedAt: saved.editedAt.toISOString(), title: saved.title };
  });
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

/** The 10-second check for other people's saves. */
export async function sheetRevisionAction(sub: string, sheetId: string): Promise<Result<{ revision: number; title: string; binned: boolean }>> {
  return step("sheetRevision", async () => {
    await access(sub, "view");
    const row = await asUser((tx) => getSheetRevision(tx, sub, sheetId));
    if (!row) throw new UserFacingError("This sheet was deleted.");
    return { revision: row.revision, title: row.title, binned: !!row.archivedAt };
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
  const result = await runAction(async () => {
    const scope = await access(sub, "delete");
    await asUser((tx) => setSheetBinned(tx, scope, sheetId, true));
  }, "binSheet");
  if (result?.error) return result;
  revalidatePath(base(sub));
  redirect(base(sub));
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
