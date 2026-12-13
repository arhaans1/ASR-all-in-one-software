import "server-only";
import {
  canAddMedia,
  checkMediaFile,
  decodeBase64File,
  downloadPublicFile,
  ensureLibraryPath,
  findMediaByPath,
  MEDIA_FOLDERS,
  MEDIA_IMPORT_MAX_FILES,
  mediaImportPath,
  fileStore,
  storedFileUrl,
  storeStorage,
  registerMediaUpload,
  UserFacingError,
  type MediaImportStore,
} from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

const fileShape = z.strictObject({
  url: z.string().max(2000).optional().describe("Public https link: a direct file link, or a Google Drive / Dropbox share link (shared as \"Anyone with the link\")"),
  base64: z.string().max(70_000_000).optional().describe("The file as base64 (a data: prefix is fine)"),
  name: z.string().max(200).optional().describe("Name in the library (default: the file's own name)"),
  folder: z.enum(MEDIA_FOLDERS).optional().describe("Category (default: the call's category, else other)"),
});

type Deps = { store?: () => MediaImportStore; download?: typeof downloadPublicFile };

/**
 * upload_media: adds images and videos to a client account's media library from links or base64, and returns
 * their public addresses for pages, emails, courses and products. MCP requests have no Supabase session, so
 * after app.media_can passes for the person (the media bucket's own insert rule) the file is stored with the
 * server key (CLAUDE.md exception; packages/core/src/media-import.ts) and the library row is added as the
 * person (RLS, audit trigger). The same file added again is the same library item.
 */
export function mediaTools(tool: ToolFn, ctx: McpCtx, deps: Deps = {}) {
  const store = deps.store ?? (() => fileStore("media"));
  const download = deps.download ?? downloadPublicFile;

  tool(
    "upload_media",
    `Add images (PNG, JPEG, WebP, GIF, up to 15 MB) or videos (MP4, MOV, up to 50 MB) to a client account's Library from public links (Google Drive and Dropbox share links work) or base64. One file (url or base64) or up to ${MEDIA_IMPORT_MAX_FILES} in files. Returns each file's library id and public URL, to use in pages, emails, lessons, course covers and products. The same file added twice returns the same item (existing: true).`,
    {
      ...subArg,
      url: fileShape.shape.url,
      base64: fileShape.shape.base64,
      name: fileShape.shape.name,
      folder: z.enum(MEDIA_FOLDERS).optional().describe("Category for these files, which pickers and generators use (brand, coach_images, testimonials, case_studies, product_boxes, lms_banners, image_ads, emails, social, other)"),
      folder_path: z.string().max(1000).optional().describe('Library folder by path, e.g. "01 Ads/Image Ads" (made if missing). Left out, files are filed by the agency\'s folder template'),
      funnel_id: z.uuid().optional().describe("Tag the files with a funnel"),
      files: z.array(fileShape).max(MEDIA_IMPORT_MAX_FILES).optional(),
    },
    async ({ sub_account_id, url, base64, name, folder, folder_path, funnel_id, files }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const list = [...(url || base64 ? [{ url, base64, name, folder }] : []), ...(files ?? [])];
      if (!list.length) throw new UserFacingError("Pass url or base64, or a list of files.");
      if (list.length > MEDIA_IMPORT_MAX_FILES) throw new UserFacingError(`Up to ${MEDIA_IMPORT_MAX_FILES} files per call.`);
      // The same check Storage makes for a signed-in upload (media bucket insert policy), before anything is stored.
      if (!(await ctx.as((tx) => canAddMedia(tx, sub)))) throw new UserFacingError("You can't add files to this client account's Library.");
      const libraryFolder = folder_path?.trim() ? await ctx.as((tx) => ensureLibraryPath(tx, a.scope, folder_path)) : null;
      const s = store();
      const results = [];
      for (const item of list) {
        const source = item.url ? item.url.slice(0, 200) : "base64";
        try {
          if (!!item.url === !!item.base64) throw new UserFacingError("Give each file either url or base64.");
          const got = item.url ? await download(item.url) : { data: decodeBase64File(item.base64!), name: "" };
          const kind = await checkMediaFile(got.data);
          const fileFolder = item.folder ?? folder ?? "other";
          const path = mediaImportPath(sub, fileFolder, got.data, kind.ext);
          const fileName = (item.name || got.name || `${kind.video ? "Video" : "Image"}.${kind.ext}`).slice(0, 200);
          const found = await ctx.as((tx) => findMediaByPath(tx, sub, path));
          if (found) {
            results.push({ ok: true, existing: true, id: found.id, url: storedFileUrl(s, { path, storage: found.storage }), name: found.name, archived: !!found.deletedAt, source });
            continue;
          }
          await s.put(path, got.data, kind.mime);
          let id: string;
          try {
            id = await ctx.as((tx) =>
              registerMediaUpload(tx, a.scope, { path, storage: storeStorage(s), name: fileName, mime: kind.mime, sizeBytes: got.data.length, width: kind.width, height: kind.height, folder: fileFolder, folderId: libraryFolder?.id ?? null, funnelId: funnel_id ?? null }),
            );
          } catch (error) {
            // Refused by RLS (or anything else): the file must not stay in Storage without its library row.
            await s.remove(path).catch(() => {});
            throw error;
          }
          results.push({ ok: true, existing: false, id, url: s.publicUrl(path), name: fileName, mime: kind.mime, sizeBytes: got.data.length, width: kind.width, height: kind.height, folder: fileFolder, source });
        } catch (error) {
          if (!(error instanceof UserFacingError)) console.error("upload_media failed", (error as Error)?.message);
          results.push({ ok: false, source, error: error instanceof UserFacingError ? error.message : "Couldn't add this file. Try again." });
        }
      }
      return { added: results.filter((r) => r.ok && !r.existing).length, existing: results.filter((r) => r.ok && r.existing).length, failed: results.filter((r) => !r.ok).length, files: results, libraryUrl: `${ctx.origin}/s/${sub}/media` };
    },
    // An argument it doesn't know (e.g. funnel_id inside files: it goes next to files) is refused, not dropped.
    { strict: true },
  );
}
