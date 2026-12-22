import "server-only";
import { ensureLibraryPath, findLibraryFolder, libraryStorage, listLibraryFolders, syncOnboardingFiles, UserFacingError, type UploadTarget } from "@asr/core";
import { z } from "zod";
import { cancelUpload, finishUpload, startUpload, uploadParts, type UploadScope } from "@/lib/uploads";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const uploadArg = { upload: z.string().max(8000).describe("The upload value start_file_upload gave") };

/**
 * Files that are on the AI app's own computer, of any size (docs/R2.md "Uploading"): the same upload in parts the
 * browser uses (lib/uploads.ts). The connector gives one-time addresses and the file goes straight to storage; the
 * person's rights are checked on every call, and the file is checked before it's recorded as them.
 */
export function uploadTools(tool: ToolFn, ctx: McpCtx) {
  const scoped = async (sub?: string, contact = false) => {
    const a = await ctx.account(sub);
    if (contact) requireModuleAccess(a, "contacts");
    return { a, scope: { ...a.scope, as: ctx.as } satisfies UploadScope };
  };

  tool(
    "start_file_upload",
    "Upload a file you have on your own computer, up to 20 GB, to a client account's Library (folder_path, made if missing) or onto a contact (contact_id), without a public link or base64. Returns upload (keep it for the next calls), partSizeBytes and the first part addresses. Split the file into parts of exactly partSizeBytes (the last one is what's left), PUT each part's raw bytes to its address with no extra headers (each address works for 1 hour; send a part again if it fails), ask get_file_upload_parts for more addresses, then call finish_file_upload. Files with a public link: upload_library_file is simpler.",
    {
      ...subArg,
      name: z.string().min(1).max(200).describe("The file's name with its extension, e.g. \"Module 1.mp4\""),
      size_bytes: z.number().int().positive(),
      folder_path: z.string().max(1000).optional().describe('Library folder by path, e.g. "03 Course/Videos" (made if missing); left out: Unfiled'),
      contact_id: z.uuid().optional().describe("Keep it on this contact instead of in the Library"),
    },
    async ({ sub_account_id, name, size_bytes, folder_path, contact_id }) => {
      if (contact_id && folder_path) throw new UserFacingError("Give either folder_path or contact_id.");
      if (libraryStorage() !== "r2") throw new UserFacingError("Uploads in parts need Cloudflare R2, which isn't set up on this server. Use upload_library_file with a link or base64.");
      const { a, scope } = await scoped(sub_account_id, !!contact_id);
      let target: UploadTarget;
      if (contact_id) target = { kind: "contact", contactId: contact_id };
      else {
        const existing = folder_path?.trim() ? findLibraryFolder(await ctx.as((tx) => listLibraryFolders(tx, a.scope.subAccountId)), folder_path) : null;
        const folder = existing ?? (folder_path?.trim() ? await ctx.as((tx) => ensureLibraryPath(tx, a.scope, folder_path)) : null);
        target = { kind: "library", folderId: folder?.id ?? null, category: null };
      }
      const s = await startUpload(scope, target, { name, mime: "", size: size_bytes });
      if (s.mode !== "parts") throw new UserFacingError("The upload couldn't start. Please try again.");
      return { upload: s.token, partSizeBytes: s.partSize, parts: Math.ceil(size_bytes / s.partSize), addresses: s.urls, type: s.mime };
    },
    { strict: true },
  );

  tool(
    "get_file_upload_parts",
    "For an upload started with start_file_upload: one-time addresses (1 hour) for up to 50 parts, or, with no part_numbers, the parts that have arrived so far, to carry on after an interruption.",
    { ...subArg, ...uploadArg, part_numbers: z.array(z.number().int().min(1).max(10_000)).max(50).default([]) },
    async ({ sub_account_id, upload, part_numbers }) => {
      const { scope } = await scoped(sub_account_id);
      const { urls, done } = await uploadParts(scope, upload, part_numbers);
      if (part_numbers.length) return { addresses: urls };
      if (!done) throw new UserFacingError("That upload has expired. Start it again.");
      return { arrived: done.map((p) => p.partNumber) };
    },
    { readOnly: true },
  );

  tool(
    "finish_file_upload",
    "Finish an upload started with start_file_upload once every part is sent: the parts are joined, the file is checked (programs, installers and macro files are refused) and added to the Library or the contact. cancel: true drops it and removes what was sent.",
    { ...subArg, ...uploadArg, cancel: z.boolean().optional() },
    async ({ sub_account_id, upload, cancel }) => {
      const { a, scope } = await scoped(sub_account_id);
      if (cancel) {
        await cancelUpload(scope, upload);
        return { cancelled: true };
      }
      const done = await finishUpload(scope, upload);
      if (done.kind === "contact") return { contactFile: done.file };
      if (done.kind !== "library") return { added: true };
      const { ticked } = await ctx.as((tx) => syncOnboardingFiles(tx, a.scope.subAccountId));
      const { id, name, mime, sizeBytes, url } = done.file;
      return { file: { id, name, type: mime, sizeBytes, url }, ...(ticked.length ? { onboardingStepsTicked: ticked } : {}) };
    },
    { strict: true },
  );
}
