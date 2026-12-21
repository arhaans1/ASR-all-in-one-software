import "server-only";
import {
  assertWithinMeter,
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
  makePageImage,
  NO_IMAGE_KEY,
  PAGE_IMAGE_SHAPES,
  pageImageCredential,
  recordAiUsage,
  registerMediaUpload,
  UserFacingError,
  type MediaImportStore,
  type PageImageShape,
  syncOnboardingFiles,
} from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

const fileShape = z.strictObject({
  url: z.string().max(2000).optional().describe("Public https link: a direct file link, or a Google Drive / Dropbox share link (shared as \"Anyone with the link\")"),
  base64: z.string().max(70_000_000).optional().describe("The file as base64 (a data: prefix is fine)"),
  name: z.string().max(200).optional().describe("Name in the library (default: the file's own name)"),
  folder: z.enum(MEDIA_FOLDERS).optional().describe("Category (default: the call's category, else other)"),
});

type Deps = { store?: () => MediaImportStore; download?: typeof downloadPublicFile; image?: typeof makePageImage };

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
  const makeImage = deps.image ?? makePageImage;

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
      const added = results.filter((r) => r.ok && !r.existing).length;
      // A logo, photo or testimonial ticks its onboarding step (docs/ONBOARDING-REVAMP.md "Files from the Library").
      const onboarding = added ? await ctx.as((tx) => syncOnboardingFiles(tx, sub)) : null;
      return {
        added,
        existing: results.filter((r) => r.ok && r.existing).length,
        failed: results.filter((r) => !r.ok).length,
        files: results,
        libraryUrl: `${ctx.origin}/s/${sub}/media`,
        ...(onboarding?.ticked.length ? { onboardingStepsTicked: onboarding.ticked } : {}),
      };
    },
    // An argument it doesn't know (e.g. funnel_id inside files: it goes next to files) is refused, not dropped.
    { strict: true },
  );

  const shapes = Object.keys(PAGE_IMAGE_SHAPES) as [PageImageShape, ...PageImageShape[]];
  /**
   * generate_image: one picture made with the client account's own AI connection (OpenAI or xAI key; billed to
   * whoever owns the key, counted as an AI request), saved to its Library like upload_media: app.library_can for the
   * person first, stored with the server key, the library row added as the person and the file removed if refused.
   */
  tool(
    "generate_image",
    `Make a new picture with AI for a page, email or post, using the client account's own OpenAI or xAI key (Settings → AI; Claude keys can't make images), and save it to the Library as a WebP. Describe the scene, subject, style, lighting and colours. Images never contain text, logos or real or recognisable people, so never present one as the business owner, a customer or a testimonial: use the person's own photos for those. Takes up to a minute. Shapes: ${shapes.map((k) => `${k} (${PAGE_IMAGE_SHAPES[k].w}×${PAGE_IMAGE_SHAPES[k].h}, ${PAGE_IMAGE_SHAPES[k].label})`).join(", ")}. Returns the library id and public URL.`,
    {
      ...subArg,
      prompt: z.string().min(10).max(2000).describe("What the picture shows: subject, setting, style (photo or illustration), mood, light and colours (e.g. the brand colours)"),
      shape: z.enum(shapes).optional().describe("Default wide"),
      name: z.string().max(200).optional().describe("Name in the Library (default: the start of the prompt)"),
      folder_path: z.string().max(1000).optional().describe('Library folder by path, e.g. "Website/Images" (made if missing)'),
      funnel_id: z.uuid().optional().describe("Tag the image with a funnel"),
    },
    async ({ sub_account_id, prompt, shape, name, folder_path, funnel_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      if (!(await ctx.as((tx) => canAddMedia(tx, sub)))) throw new UserFacingError("You can't add files to this client account's Library.");
      const credential = await ctx.as(async (tx) => {
        await assertWithinMeter(tx, a.scope.agencyId, "ai_requests");
        return pageImageCredential(tx, sub);
      });
      if (!credential) throw new UserFacingError(NO_IMAGE_KEY);
      const libraryFolder = folder_path?.trim() ? await ctx.as((tx) => ensureLibraryPath(tx, a.scope, folder_path)) : null;
      // The model call runs outside any transaction (it can take a minute).
      const made = await makeImage(credential, { prompt, shape: shape ?? "wide" });
      await ctx.as((tx) => recordAiUsage(tx, a.scope, { provider: credential.provider, model: credential.model, inputTokens: 0, outputTokens: 0, feature: "page_image" }));
      const s = store();
      const path = mediaImportPath(sub, "other", made.data, "webp");
      const fileName = (name?.trim() || prompt.trim().replace(/\s+/g, " ").slice(0, 60)).slice(0, 200);
      // The same bytes are the same library item (and its file must never be removed below).
      const found = await ctx.as((tx) => findMediaByPath(tx, sub, path));
      if (found) return { id: found.id, url: storedFileUrl(s, { path, storage: found.storage }), name: found.name, width: made.width, height: made.height, provider: credential.provider, model: credential.model, existing: true };
      await s.put(path, made.data, "image/webp");
      let id: string;
      try {
        id = await ctx.as((tx) =>
          registerMediaUpload(tx, a.scope, { path, storage: storeStorage(s), name: fileName, mime: "image/webp", sizeBytes: made.data.length, width: made.width, height: made.height, folder: "other", folderId: libraryFolder?.id ?? null, funnelId: funnel_id ?? null }),
        );
      } catch (error) {
        // Refused by RLS (or anything else): the file must not stay in Storage without its library row.
        await s.remove(path).catch(() => {});
        throw error;
      }
      return { id, url: s.publicUrl(path), name: fileName, width: made.width, height: made.height, provider: credential.provider, model: credential.model, libraryUrl: `${ctx.origin}/s/${sub}/media` };
    },
    { strict: true },
  );
}
