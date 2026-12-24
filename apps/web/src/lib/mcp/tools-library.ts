import "server-only";
import {
  applyLibraryTemplate,
  archiveMedia,
  canAddMedia,
  countUnfiled,
  DELIVERY_STARTERS,
  deleteLibraryFolder,
  ensureLibraryPath,
  findLibraryFolder,
  getAgencyAccess,
  getAgencyDelivery,
  getFilePublicLink,
  getLibraryFile,
  libraryPaths,
  listLibraryFilesPage,
  listLibraryFolders,
  listLibraryNatives,
  pickLibraryMedia,
  searchLibraryFiles,
  libraryNativeHref,
  MEDIA_IMPORT_MAX_FILES,
  fileStore,
  storageStatus,
  importLibraryFile,
  isHeic,
  opensInline,
  previewPath,
  r2Client,
  r2Config,
  type ImportDeps,
  type FileStorage,
  moveLibraryFiles,
  renameLibraryFile,
  replaceLibraryFile,
  setFilePublicLink,
  saveLibraryTemplate,
  startAgencyDelivery,
  templateKey,
  updateLibraryFolder,
  UserFacingError,
  folderCategory,
  type FilePublicLink,
  type LibraryFile,
  type LibraryFolder,
  type LibraryNative,
  type MediaImportStore,
  syncOnboardingFiles,
} from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

type Deps = { store?: (bucket: "media" | "library", storage?: FileStorage) => MediaImportStore; r2?: ImportDeps["r2"]; open?: ImportDeps["open"] };

const pathArg = z.string().max(1000).describe('Folder path from the top tab, folders joined with "/", e.g. "05 Strategy and Copy/Landing page copy" (names compare case-insensitively)');

const fileOut = (f: LibraryFile, paths: Map<string, string>) => ({
  id: f.id,
  name: f.name,
  type: f.mime,
  sizeBytes: f.sizeBytes,
  folder: f.folderId ? (paths.get(f.folderId) ?? null) : null,
  category: f.category,
  url: f.url,
  archived: f.archived,
  createdAt: f.createdAt,
  // Private documents: whether anyone with the link can open it (set_library_file_public_link).
  ...(f.bucket === "library" ? { publicLink: !!f.publicLink } : {}),
  // Published pages show images from their stored WebP copies (made within a minute of upload; docs/FUNNELS.md "Speed").
  ...(f.bucket === "media" && /^image\/(?:png|jpeg|webp)$/.test(f.mime) ? { pageCopies: f.copies == null ? "pending" : f.copies.length ? f.copies.map((w) => `${w}px`) : "none" } : {}),
});

/** A doc or sheet in a folder (docs/SHEETS.md "In the Library"): read and change it with the docs and sheets tools. */
const nativeOut = (n: LibraryNative, paths: Map<string, string>, origin: string, sub: string) => ({
  type: n.kind,
  id: n.id,
  title: n.title,
  folder: n.folderId ? (paths.get(n.folderId) ?? null) : null,
  folderId: n.folderId,
  updatedAt: n.updatedAt,
  updatedBy: n.updatedByName,
  archived: !!n.archivedAt,
  url: `${origin}${libraryNativeHref(sub, n)}`,
});

const folderOut = (f: LibraryFolder, paths: Map<string, string>) => ({ id: f.id, path: paths.get(f.id), name: f.name, fixed: !!f.systemKey, hidden: f.hidden, funnelId: f.funnelId });

/**
 * The Library by path (docs/ONBOARDING-REVAMP.md §4, §8): folders, files and moves in a client account, and the
 * agency's Library folder template (Client delivery, §9). Rows are read and written as the person (RLS:
 * app.library_can; the database guards fixed folders). MCP has no Supabase session, so after canAddMedia passes for
 * the person (the buckets' insert rule) files are stored with the server key (CLAUDE.md exception, as upload_media),
 * checked (a big file by reading parts of it in storage), and removed again if the library row is refused.
 */
/** Files per list_library call. */
const MCP_PAGE = 200;

export function libraryTools(tool: ToolFn, ctx: McpCtx, deps: Deps = {}) {
  // Cloudflare R2 when it's set up, else Supabase Storage (docs/R2.md); reads use the store the file is in.
  const store = deps.store ?? ((bucket, storage) => fileStore(bucket, storage));
  const cfg = r2Config();
  const r2 = deps.r2 !== undefined ? deps.r2 : cfg ? r2Client(cfg) : null;
  const { open } = deps;

  /** The folder a path names (made when `create`), or a clear error. Empty path: no folder (Unfiled). */
  async function folderAt(a: Awaited<ReturnType<McpCtx["account"]>>, path: string | undefined, create: boolean): Promise<LibraryFolder | null> {
    if (!path?.trim()) return null;
    if (create) return ctx.as((tx) => ensureLibraryPath(tx, a.scope, path));
    const folders = await ctx.as((tx) => listLibraryFolders(tx, a.scope.subAccountId));
    const hit = findLibraryFolder(folders, path);
    if (!hit) throw new UserFacingError(`There's no folder "${path}". Call list_library to see the folders.`);
    return hit;
  }

  tool(
    "list_library",
    "A client account's Library (its files, Google Drive style). Without path: every folder as a path (fixed: one of the agency's fixed folders) with its id, how many files, docs and sheets are Unfiled, and the storage used (limitBytes null: no limit). With path: that folder's sub-folders, its docs and sheets (docsAndSheets: open them with get_doc / get_sheet; make one here with create_doc / create_sheet and folder_id; move with update_doc / update_sheet folder_id), and its files, newest first, 200 at a time (nextCursor: pass it as cursor for the next files). archived: true lists deleted (archived) files, docs and sheets instead. search: finds files by name and docs and sheets by title or text, in every folder (live ones, up to 100 files). Images show pageCopies: the widths of the WebP copies published pages load (made automatically within a minute of upload), pending until then, or none.",
    { ...subArg, path: pathArg.optional(), archived: z.boolean().optional(), search: z.string().max(100).optional().describe("Words to look for in every folder (the Library's search box)."), cursor: z.string().max(200).optional().describe("nextCursor from the previous call, for the next files.") },
    async ({ sub_account_id, path, archived, search, cursor }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const folders = await ctx.as((tx) => listLibraryFolders(tx, sub));
      const paths = libraryPaths(folders);
      if (search?.trim()) {
        const q = search.trim();
        const found = await ctx.as(async (tx) => ({ files: await searchLibraryFiles(tx, sub, q), natives: await listLibraryNatives(tx, sub, { query: q }) }));
        return { search: q, docsAndSheets: found.natives.map((n) => nativeOut(n, paths, ctx.origin, sub)), files: found.files.map((f) => fileOut(f, paths)), url: `${ctx.origin}/s/${sub}/media?q=${encodeURIComponent(q)}` };
      }
      if (archived) {
        const page = await ctx.as((tx) => listLibraryFilesPage(tx, sub, { folderId: null, archived: true, before: cursor, limit: MCP_PAGE }));
        const natives = cursor ? [] : await ctx.as((tx) => listLibraryNatives(tx, sub, { folderId: null, archived: true }));
        return { archived: page.files.map((f) => fileOut(f, paths)), docsAndSheets: natives.map((n) => nativeOut(n, paths, ctx.origin, sub)), nextCursor: page.next };
      }
      if (!path?.trim()) {
        const unfiled = await ctx.as((tx) => countUnfiled(tx, sub));
        return { folders: folders.map((f) => folderOut(f, paths)).sort((x, y) => (x.path ?? "").localeCompare(y.path ?? "", undefined, { numeric: true })), unfiledFiles: unfiled, storage: await ctx.as((tx) => storageStatus(tx, sub)), libraryUrl: `${ctx.origin}/s/${sub}/media` };
      }
      const folder = path.trim().toLowerCase() === "unfiled" ? null : findLibraryFolder(folders, path);
      if (!folder && path.trim().toLowerCase() !== "unfiled") throw new UserFacingError(`There's no folder "${path}". Call list_library without path to see the folders.`);
      const page = await ctx.as((tx) => listLibraryFilesPage(tx, sub, { folderId: folder?.id ?? null, before: cursor, limit: MCP_PAGE }));
      const files = page.files;
      const natives = cursor ? [] : await ctx.as((tx) => listLibraryNatives(tx, sub, { folderId: folder?.id ?? null }));
      return {
        folder: folder ? folderOut(folder, paths) : { path: "Unfiled" },
        folders: folders.filter((f) => f.parentId === (folder?.id ?? "-")).map((f) => folderOut(f, paths)),
        docsAndSheets: natives.map((n) => nativeOut(n, paths, ctx.origin, sub)),
        files: files.map((f) => fileOut(f, paths)),
        nextCursor: page.next,
        url: `${ctx.origin}/s/${sub}/media${folder ? `?f=${folder.id}` : "?f=unfiled"}`,
      };
    },
    { readOnly: true },
  );

  tool(
    "pick_library_media",
    "Images and/or videos in a client account's Library to put in a media field (\"Add from Library\" in the app): a course cover, community banner, lesson video or thumbnail, Paid VSL or webinar video, page image or video, pop-up image and so on. Only live files with a public address (they show and play on published pages and in the member portal); never private documents. Put a file's url in the field's link (e.g. update_course cover_image_url, update_community cover_image_url, a lesson's video_url or thumbnail_url, update_paid_vsl_funnel video_url, a page section's imageUrl / videoUrl). kind: image, video or media (either). path: one folder (or Unfiled); search: by name in every folder. Newest first, 60 at a time (nextCursor).",
    {
      ...subArg,
      kind: z.enum(["image", "video", "media"]).default("media"),
      path: pathArg.optional(),
      search: z.string().max(100).optional().describe("Words in the file name, in every folder."),
      cursor: z.string().max(200).optional().describe("nextCursor from the previous call."),
    },
    async ({ sub_account_id, kind, path, search, cursor }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const folders = await ctx.as((tx) => listLibraryFolders(tx, sub));
      const paths = libraryPaths(folders);
      let folderId: string | null | undefined;
      if (path?.trim() && !search?.trim()) {
        const folder = path.trim().toLowerCase() === "unfiled" ? null : findLibraryFolder(folders, path);
        if (!folder && path.trim().toLowerCase() !== "unfiled") throw new UserFacingError(`There's no folder "${path}". Call list_library without path to see the folders.`);
        folderId = folder?.id ?? null;
      }
      const page = await ctx.as((tx) => pickLibraryMedia(tx, sub, { kind, folderId, query: search, before: cursor }));
      return { kind, files: page.files.map((f) => fileOut(f, paths)), nextCursor: page.next };
    },
    { readOnly: true },
  );

  tool(
    "create_library_folder",
    "Make a folder in a client account's Library by path; missing parent folders are made too. A path with one part makes a new top tab. Returns the folder (or the existing one, existing: true).",
    { ...subArg, path: pathArg },
    async ({ sub_account_id, path }) => {
      const a = await ctx.account(sub_account_id);
      const before = await ctx.as((tx) => listLibraryFolders(tx, a.scope.subAccountId));
      const existing = findLibraryFolder(before, path);
      const folder = existing ?? (await folderAt(a, path, true));
      if (!folder) throw new UserFacingError("Give a folder path.");
      const paths = libraryPaths(await ctx.as((tx) => listLibraryFolders(tx, a.scope.subAccountId)));
      return { ...folderOut(folder, paths), existing: !!existing };
    },
  );

  tool(
    "update_library_folder",
    "Rename a Library folder, move it (move_to: another folder's path, or \"\" to make it a top tab), or hide / show it from the client (agency people only). The agency's fixed folders can't be moved; only agency people rename or hide them.",
    { ...subArg, path: pathArg, name: z.string().max(80).optional(), move_to: z.string().max(1000).optional(), hidden: z.boolean().optional() },
    async ({ sub_account_id, path, name, move_to, hidden }) => {
      const a = await ctx.account(sub_account_id);
      const folder = await folderAt(a, path, false);
      const parent = move_to === undefined ? undefined : await folderAt(a, move_to, false);
      await ctx.as((tx) => updateLibraryFolder(tx, a.scope.subAccountId, folder!.id, { name, hidden, ...(move_to !== undefined ? { parentId: parent?.id ?? null } : {}) }));
      const folders = await ctx.as((tx) => listLibraryFolders(tx, a.scope.subAccountId));
      return folderOut(folders.find((f) => f.id === folder!.id)!, libraryPaths(folders));
    },
  );

  tool(
    "delete_library_folder",
    "Delete an empty custom Library folder (move or delete what's inside first). The agency's fixed folders can't be deleted.",
    { ...subArg, path: pathArg },
    async ({ sub_account_id, path }) => {
      const a = await ctx.account(sub_account_id);
      const folder = await folderAt(a, path, false);
      await ctx.as((tx) => deleteLibraryFolder(tx, a.scope.subAccountId, folder!.id));
      return { deleted: true, path };
    },
    { destructive: true },
  );

  tool(
    "upload_library_file",
    `Add files to a client account's Library folder from public links (Google Drive / Dropbox share links work) or base64. For files you made or have yourself, use start_file_upload. Any kind of file: documents, images (HEIC and SVG too), videos, audio, design files, ZIP, code, fonts; up to 20 GB from a link (streamed straight to storage; one that takes over about 4 minutes to copy should go through start_drive_import or start_file_upload); base64 only for files under about 3 MB in all (bigger requests never arrive: use start_file_upload). Programs, installers and macro files are refused. Images and MP4 / MOV / WebM videos get a public url; every other file is private (get_library_file gives a link). folder_path is made if missing (left out: images are filed by the agency's template, other files go to Unfiled). One file (url or base64) or up to ${MEDIA_IMPORT_MAX_FILES} in files. The same file twice is the same item.`,
    {
      ...subArg,
      folder_path: pathArg.optional(),
      url: z.string().max(2000).optional(),
      base64: z.string().max(70_000_000).optional(),
      name: z.string().max(200).optional().describe("File name in the Library (default: the file's own name)"),
      files: z
        .array(z.strictObject({ url: z.string().max(2000).optional(), base64: z.string().max(70_000_000).optional(), name: z.string().max(200).optional() }))
        .max(MEDIA_IMPORT_MAX_FILES)
        .optional(),
    },
    async ({ sub_account_id, folder_path, url, base64, name, files }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const list = [...(url || base64 ? [{ url, base64, name }] : []), ...(files ?? [])];
      if (!list.length) throw new UserFacingError("Pass url or base64, or a list of files.");
      if (!(await ctx.as((tx) => canAddMedia(tx, sub)))) throw new UserFacingError("You can't add files to this client account's Library.");
      const folder = await folderAt(a, folder_path, true);
      const category = await ctx.as((tx) => folderCategory(tx, folder?.id ?? null));
      const results: ({ ok: true; existing: boolean; id: string; url?: string; name: string; type: string; sizeBytes: number; source: string } | { ok: false; source: string; error: string })[] = [];
      for (const item of list) {
        const source = item.url ? item.url.slice(0, 200) : "base64";
        try {
          const f = await importLibraryFile({ as: ctx.as, store, r2, open }, a.scope, item, { category, folderId: folder?.id ?? null });
          results.push({ ok: true, existing: f.existing, id: f.id, ...(f.url ? { url: f.url } : {}), name: f.name, type: f.mime, sizeBytes: f.sizeBytes, source });
        } catch (error) {
          if (!(error instanceof UserFacingError)) console.error("upload_library_file failed", (error as Error)?.message);
          results.push({ ok: false, source, error: error instanceof UserFacingError ? error.message : "Couldn't add this file. Try again." });
        }
      }
      const added = results.filter((r) => r.ok && !r.existing).length;
      // A logo, photo or testimonial filed here ticks its onboarding step (docs/ONBOARDING-REVAMP.md "Files from the Library").
      const onboarding = added ? await ctx.as((tx) => syncOnboardingFiles(tx, sub)) : null;
      return {
        folder: folder ? folder_path : null,
        added,
        existing: results.filter((r) => r.ok && r.existing).length,
        failed: results.filter((r) => !r.ok).length,
        files: results,
        ...(onboarding?.ticked.length ? { onboardingStepsTicked: onboarding.ticked } : {}),
      };
    },
    { strict: true },
  );

  tool(
    "get_library_file",
    "One Library file: its details and a link to open it (images and videos: the public address; other files: a private link that works for 10 minutes and downloads anything a browser shouldn't open in place, such as HTML, SVG, code and ZIP). iPhone (HEIC) photos also give previewLink, a WebP of it, once one was made.",
    { ...subArg, file_id: z.uuid() },
    async ({ sub_account_id, file_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      // Read as the person first (RLS): only then is a signed link made with the server key.
      const file = await ctx.as((tx) => getLibraryFile(tx, sub, file_id));
      if (!file) throw new UserFacingError("That file isn't in this Library.");
      const paths = libraryPaths(await ctx.as((tx) => listLibraryFolders(tx, sub)));
      const link = file.bucket === "library" ? await store("library", file.storage).signedUrl(file.path, 600, opensInline(file.mime) ? undefined : file.name) : file.url;
      const previewLink = isHeic(file.mime) && file.hasPreview ? await store("library", file.storage).signedUrl(previewPath(file.path), 600) : null;
      return { ...fileOut(file, paths), link, ...(previewLink ? { previewLink } : {}) };
    },
    { readOnly: true },
  );

  const linkOut = async (sub: string, link: FilePublicLink) => ({
    id: link.fileId,
    name: link.name,
    publicLink: link.enabled,
    url: link.enabled && link.path ? `${(await ctx.audience(sub)).links ?? ctx.origin}${link.path}` : null,
    ...(link.archived ? { archived: true } : {}),
  });

  tool(
    "get_library_file_public_link",
    "Whether a private Library document's public link is on, and the link (url null while it's off). Anyone with the link can open the file without signing in; it never expires, stays the same when the file is replaced, and is on the client's own working domain when it has one. Images and videos have a public url already (get_library_file).",
    { ...subArg, file_id: z.uuid() },
    async ({ sub_account_id, file_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return linkOut(sub, await ctx.as((tx) => getFilePublicLink(tx, sub, file_id)));
    },
    { readOnly: true },
  );

  tool(
    "set_library_file_public_link",
    "Turn a private Library document's public link on (enabled: true) or off, one file at a time, and get the link. On: anyone with the link can open the file (a PDF opens in the browser) without signing in, so ask the user first. Off: the link stops working at once; turning it on again brings back the same link. For PDFs and other documents to put in emails, WhatsApp messages, automations or page buttons; images and videos have a public url already.",
    { ...subArg, file_id: z.uuid(), enabled: z.boolean() },
    async ({ sub_account_id, file_id, enabled }) => {
      const a = await ctx.account(sub_account_id);
      return linkOut(a.scope.subAccountId, await ctx.as((tx) => setFilePublicLink(tx, a.scope, file_id, enabled)));
    },
  );

  tool(
    "replace_library_file",
    "Replace a private Library document with a newer version, keeping its id, name, folder and links: its public link opens the new version, so links already sent keep working. The new version: url (a public or Drive / Dropbox share link), base64 (under about 3 MB), or new_file_id (a document already in this Library, e.g. from start_file_upload). The older version goes to Archived. Not for images and videos.",
    {
      ...subArg,
      file_id: z.uuid().describe("The file to replace"),
      url: z.string().max(2000).optional(),
      base64: z.string().max(70_000_000).optional(),
      name: z.string().max(200).optional().describe("With base64: the new version's file name, for its type"),
      new_file_id: z.uuid().optional(),
    },
    async ({ sub_account_id, file_id, url, base64, name, new_file_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      if ([url, base64, new_file_id].filter(Boolean).length !== 1) throw new UserFacingError("Pass one of url, base64 or new_file_id.");
      if (!(await ctx.as((tx) => canAddMedia(tx, sub)))) throw new UserFacingError("You can't change files in this client account's Library.");
      const old = await ctx.as((tx) => getLibraryFile(tx, sub, file_id));
      if (!old) throw new UserFacingError("That file isn't in this Library.");
      if (old.bucket !== "library") throw new UserFacingError("Only documents can be replaced. Images and videos have an address of their own on pages.");
      if (old.archived) throw new UserFacingError("This file is archived. Restore it first.");
      let next = new_file_id;
      if (!next) {
        const added = await importLibraryFile({ as: ctx.as, store, r2, open }, a.scope, { url, base64, name: name ?? (base64 ? old.name : undefined) }, { category: old.category, folderId: old.folderId });
        // The same bytes are in the Library already: that file may be in use, so it isn't taken without being named.
        if (added.existing && added.id !== file_id) throw new UserFacingError(`That exact file is already in this Library (${added.name}, ${added.id}${added.archived ? ", archived" : ""}). To use it as the new version, ${added.archived ? "restore it with delete_library_file (restore: true) and " : ""}pass new_file_id.`);
        next = added.id;
      }
      const file = await ctx.as((tx) => replaceLibraryFile(tx, sub, file_id, next!));
      const link = await ctx.as((tx) => getFilePublicLink(tx, sub, file_id));
      return { id: file.id, name: file.name, type: file.mime, sizeBytes: file.sizeBytes, publicLink: link.enabled, url: (await linkOut(sub, link)).url, olderVersion: { id: next, archived: true } };
    },
  );

  tool(
    "move_library_files",
    "Move Library files into a folder (to_path; \"\" or \"Unfiled\" for no folder). Use update_library_folder to move a folder.",
    { ...subArg, file_ids: z.array(z.uuid()).min(1).max(500), to_path: z.string().max(1000) },
    async ({ sub_account_id, file_ids, to_path }) => {
      const a = await ctx.account(sub_account_id);
      const folder = to_path.trim().toLowerCase() === "unfiled" ? null : await folderAt(a, to_path, false);
      await ctx.as((tx) => moveLibraryFiles(tx, a.scope.subAccountId, file_ids, folder?.id ?? null));
      const onboarding = folder ? await ctx.as((tx) => syncOnboardingFiles(tx, a.scope.subAccountId)) : null;
      return { moved: file_ids.length, to: folder ? to_path : "Unfiled", ...(onboarding?.ticked.length ? { onboardingStepsTicked: onboarding.ticked } : {}) };
    },
  );

  tool(
    "rename_library_file",
    "Rename a Library file.",
    { ...subArg, file_id: z.uuid(), name: z.string().min(1).max(200) },
    async ({ sub_account_id, file_id, name }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => renameLibraryFile(tx, a.scope.subAccountId, file_id, name));
      return { id: file_id, name: name.trim() };
    },
  );

  tool(
    "delete_library_file",
    "Delete a Library file (it's archived: list_library with archived: true shows it, and restore: true brings it back).",
    { ...subArg, file_id: z.uuid(), restore: z.boolean().optional() },
    async ({ sub_account_id, file_id, restore }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => archiveMedia(tx, a.scope.subAccountId, file_id, !restore));
      return { id: file_id, archived: !restore };
    },
    { destructive: true },
  );

  if (ctx.fixedSubAccountId) return; // old single-account keys stop here

  // ── The agency's Library folder template (Client delivery) ─────────────────────────────────────────────────
  async function manager(agencyId: string) {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access) throw new UserFacingError("You aren't in that agency.");
    return access;
  }

  const templateFolder = z.strictObject({
    key: z.string().max(40).optional().describe("Stable key (lower-case letters, digits, _). Keep it when renaming so accounts keep the folder; left out, made from the name"),
    name: z.string().max(80),
    files: z.array(z.string()).max(10).optional().describe("File categories filed here automatically: brand, coach_images, testimonials, case_studies, product_boxes, lms_banners, image_ads, emails, social, other"),
  });

  tool(
    "get_client_delivery",
    "An agency's Client delivery setup: the Library folder template every new managed client account gets (tabs, the folders inside them, which file categories each collects, the funnels tab, the onboarding-answers tab).",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await manager(agency_id);
      const d = await ctx.as((tx) => getAgencyDelivery(tx, agency_id));
      return { setUp: d.exists, starter: d.starter, starters: DELIVERY_STARTERS, libraryFolders: d.libraryFolders, settingsUrl: `${ctx.origin}/agency/${agency_id}/client-delivery` };
    },
    { readOnly: true },
  );

  tool(
    "start_client_delivery",
    "Start (or reset) an agency's Client delivery setup from a built-in starter (coaching_funnels: \"Coaching funnels agency\") or blank. Replaces the current folder template; client accounts keep their folders.",
    { agency_id: z.uuid(), starter: z.enum(Object.keys(DELIVERY_STARTERS) as [keyof typeof DELIVERY_STARTERS]).nullable().describe("null starts blank") },
    async ({ agency_id, starter }) => {
      await manager(agency_id);
      await ctx.as((tx) => startAgencyDelivery(tx, agency_id, starter));
      return ctx.as((tx) => getAgencyDelivery(tx, agency_id));
    },
    { destructive: true },
  );

  tool(
    "set_library_template",
    "Replace an agency's Library folder template (agency owners and admins). New managed client accounts get these folders; apply_library_template adds missing ones to existing accounts.",
    {
      agency_id: z.uuid(),
      folders: z
        .array(templateFolder.extend({ funnels: z.boolean().optional().describe("This tab holds a folder per funnel"), responses: z.boolean().optional().describe("This tab shows the onboarding answers"), children: z.array(templateFolder).max(30).optional() }))
        .max(30),
    },
    async ({ agency_id, folders }) => {
      await manager(agency_id);
      // Keys left out are made from the names (kept stable afterwards).
      const taken: string[] = folders.flatMap((t) => [t.key ?? "", ...(t.children ?? []).map((c) => c.key ?? "")]).filter(Boolean);
      const withKeys = folders.map((t) => {
        const key = t.key || templateKey(t.name, taken);
        taken.push(key);
        return {
          ...t,
          key,
          children: (t.children ?? []).map((c) => {
            const ck = c.key || templateKey(c.name, taken);
            taken.push(ck);
            return { ...c, key: ck };
          }),
        };
      });
      const saved = await ctx.as((tx) => saveLibraryTemplate(tx, agency_id, withKeys));
      return { libraryFolders: saved };
    },
  );

  tool(
    "apply_library_template",
    "Add the agency's Library template folders that its client accounts are missing (never removes, renames or moves anything). Returns how many accounts were checked.",
    { agency_id: z.uuid() },
    async ({ agency_id }) => {
      await manager(agency_id);
      return { accounts: await ctx.as((tx) => applyLibraryTemplate(tx, agency_id)) };
    },
  );
}
