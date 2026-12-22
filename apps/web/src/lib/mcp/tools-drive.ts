import "server-only";
import {
  browseDrive,
  canImportFromDrive,
  cancelDriveImport,
  DRIVE_FOLDER,
  driveConnection,
  driveIdOf,
  driveImportFiles,
  ensureLibraryPath,
  getMyProfile,
  libraryPaths,
  listDriveImports,
  listLibraryFolders,
  openDrive,
  startDriveImport,
  UserFacingError,
  type DriveImport,
} from "@asr/core";
import type { DriveSource } from "@asr/db";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * "Import from Google Drive" (docs/DRIVE-IMPORT.md) for the AI connector: the same imports as the Library's button, with
 * the person's own connected Google account. Connecting itself needs a browser, so it's done in the app.
 */
export function driveTools(tool: ToolFn, ctx: McpCtx) {
  const team = async (subAccountId?: string) => {
    const a = await ctx.account(subAccountId);
    const { ok, connection } = await ctx.as(async (tx) => ({
      ok: await canImportFromDrive(tx, { userId: ctx.userId, agencyId: a.scope.agencyId, agencyTeam: a.agencyTeam, email: (await getMyProfile(tx, ctx.userId))?.email }),
      connection: await driveConnection(tx, ctx.userId),
    }));
    if (!ok) throw new UserFacingError("Google Drive imports are for the agency's own team, once they're set up on the server.");
    return { a, sub: a.scope.subAccountId, connection };
  };
  const drive = async (sub: string, connection: Awaited<ReturnType<typeof driveConnection>>) => {
    if (!connection || connection.error) throw new UserFacingError(`${connection?.error ?? "No Google account is connected."} Open ${ctx.origin}/s/${sub}/media, press "Import from Google Drive" and connect one.`);
    return openDrive(ctx.as, ctx.service, ctx.userId);
  };
  const out = (i: DriveImport, paths?: Map<string, string>) => ({
    id: i.id,
    status: i.status,
    ...(i.waiting ? { note: "No import worker has picked this up yet. Check that the Drive import worker is running." } : {}),
    ...(i.error ? { error: i.error } : {}),
    from: i.sources.map((s) => ({ name: s.name, type: s.folder ? "folder" : "file" })),
    intoFolder: i.folderId ? (paths?.get(i.folderId) ?? i.folderId) : "Top of the Library",
    files: i.files,
    bytes: i.bytes,
    percent: i.status === "done" ? 100 : i.bytes.total ? Math.min(99, Math.floor((i.bytes.done / i.bytes.total) * 100)) : 0,
    ...(i.current.length ? { copyingNow: i.current } : {}),
    startedAt: i.startedAt,
    finishedAt: i.finishedAt,
  });

  tool(
    "browse_google_drive",
    "Look through the Google Drive you connected in the Library, to find what to import: My Drive (where: my_drive), files shared with you (shared_with_me), shared drives (shared_drives), one folder (folder: its link or id), or a search by name. 100 at a time (nextCursor). Items with cantCopy are skipped by an import.",
    {
      ...subArg,
      where: z.enum(["my_drive", "shared_with_me", "shared_drives"]).optional(),
      folder: z.string().max(500).optional().describe("A Drive folder's link or id"),
      search: z.string().max(200).optional(),
      cursor: z.string().max(2000).optional(),
    },
    async ({ sub_account_id, where, folder, search, cursor }) => {
      const { sub, connection } = await team(sub_account_id);
      const api = await drive(sub, connection);
      const f = folder ? driveIdOf(folder) : null;
      if (folder && !f) throw new UserFacingError("That isn't a Google Drive folder link or id.");
      if (f?.resourceKey) await api.get(f.id, f.resourceKey);
      const page = await browseDrive(api, f ? { folderId: f.id } : search?.trim() ? { search } : where === "shared_with_me" ? { view: "shared" } : where === "shared_drives" ? { view: "drives" } : { folderId: "root" }, cursor);
      return {
        account: connection!.email,
        items: page.entries.map((e) => ({ id: e.id, name: e.name, type: e.folder ? "folder" : e.mime, ...(e.sizeBytes !== null ? { sizeBytes: e.sizeBytes } : {}), ...(e.savedAs ? { savedAs: e.savedAs } : {}), ...(e.skip ? { cantCopy: e.skip } : {}), modifiedAt: e.modifiedAt })),
        nextCursor: page.next,
      };
    },
    { readOnly: true },
  );

  tool(
    "start_drive_import",
    "Copy files and whole folders (with every folder inside them) from the Google Drive you connected in the Library into a client account's Library, on the server. sources: Drive links or ids (browse_google_drive finds them). Google Docs, Sheets and Slides become DOCX, XLSX and PPTX. folder_path: the Library folder to put them in (made if missing). Files imported before and not changed since are skipped, so it's safe to run again. Returns the import's id; follow it with get_drive_import.",
    { ...subArg, sources: z.array(z.string().max(500)).min(1).max(200).describe("Google Drive or Docs links, or ids"), folder_path: z.string().max(1000).optional().describe('e.g. "03 Course/Videos"; left out: the top of the Library') },
    async ({ sub_account_id, sources, folder_path }) => {
      const { a, sub, connection } = await team(sub_account_id);
      const api = await drive(sub, connection);
      const picked: DriveSource[] = [];
      for (const s of sources) {
        const ref = driveIdOf(s);
        if (!ref) throw new UserFacingError(`"${s.slice(0, 100)}" isn't a Google Drive link or id.`);
        const f = await api.get(ref.id, ref.resourceKey);
        const target = f.shortcutDetails?.targetId ? { id: f.shortcutDetails.targetId, mime: f.shortcutDetails.targetMimeType } : { id: f.id, mime: f.mimeType };
        const key = f.shortcutDetails?.targetId ? f.shortcutDetails.targetResourceKey : ref.resourceKey;
        picked.push({ id: target.id, name: f.name, folder: target.mime === DRIVE_FOLDER, ...(key ? { key } : {}) });
      }
      const [item] = await ctx.as(async (tx) => {
        const folder = folder_path?.trim() ? await ensureLibraryPath(tx, a.scope, folder_path) : null;
        const id = await startDriveImport(tx, a.scope, { sources: picked, folderId: folder?.id ?? null });
        return listDriveImports(tx, sub, { id });
      });
      return { ...out(item!), intoFolder: folder_path?.trim() || "Top of the Library", libraryUrl: `${ctx.origin}/s/${sub}/media` };
    },
    { strict: true },
  );

  tool(
    "get_drive_import",
    "How a Google Drive import is going, and its results: files copied, skipped and failed, how much is copied, and each file that wasn't copied with why (200 at a time, offset for more; all_files lists the copied ones too). Without import_id: the account's latest imports.",
    { ...subArg, import_id: z.uuid().optional(), all_files: z.boolean().optional(), offset: z.number().int().min(0).optional() },
    async ({ sub_account_id, import_id, all_files, offset }) => {
      const { sub } = await team(sub_account_id);
      return ctx.as(async (tx) => {
        const paths = libraryPaths(await listLibraryFolders(tx, sub));
        const list = await listDriveImports(tx, sub, { id: import_id, limit: 20 });
        if (!import_id) return { imports: list.map((i) => out(i, paths)) };
        if (!list[0]) throw new UserFacingError("There's no import with that id in this client account.");
        const files = await driveImportFiles(tx, sub, import_id, { onlyProblems: !all_files, offset });
        return { ...out(list[0], paths), fileResults: files.map((f) => ({ name: f.name, driveFolder: f.folder || null, status: f.status, ...(f.reason ? { reason: f.reason } : {}), ...(f.fileId ? { libraryFileId: f.fileId } : {}) })) };
      });
    },
    { readOnly: true },
  );

  tool(
    "cancel_drive_import",
    "Stop a Google Drive import that's waiting or running. Files already copied stay in the Library.",
    { ...subArg, import_id: z.uuid() },
    async ({ sub_account_id, import_id }) => {
      const { sub } = await team(sub_account_id);
      return ctx.as(async (tx) => {
        if (!(await listDriveImports(tx, sub, { id: import_id }))[0]) throw new UserFacingError("There's no import with that id in this client account.");
        await cancelDriveImport(tx, import_id);
        return out((await listDriveImports(tx, sub, { id: import_id }))[0]!);
      });
    },
    { destructive: true },
  );
}
