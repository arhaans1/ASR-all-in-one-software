import "server-only";
import { blockedFileReason, ensureLibraryPath, findLibraryFolder, libraryStorage, listLibraryFolders, syncOnboardingFiles, UserFacingError, type UploadTarget } from "@asr/core";
import { z } from "zod";
import { cancelUpload, finishUpload, startUpload, uploadParts, type UploadScope } from "@/lib/uploads";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const MAX_FILES = 20;
const fileShape = z.strictObject({
  name: z.string().min(1).max(200).describe("The file's name with its extension, e.g. \"Module 1.mp4\""),
  size_bytes: z.number().int().positive().describe("Its exact size in bytes"),
});

/** One after the other, in order; a file that's refused doesn't stop the others. */
async function each<T, R extends object>(list: readonly T[], label: (item: T) => string | undefined, run: (item: T) => Promise<R>) {
  const out: (({ ok: true } & R) | { ok: false; name?: string; error: string })[] = [];
  for (const item of list) {
    try {
      out.push({ ok: true, ...(await run(item)) });
    } catch (error) {
      if (!(error instanceof UserFacingError)) console.error("file upload failed", error instanceof Error ? error.message : "error");
      const name = label(item);
      out.push({ ok: false, ...(name ? { name } : {}), error: error instanceof UserFacingError ? error.message : "That didn't work. Try this file again." });
    }
  }
  return out;
}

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
    `Upload files you made or have on your own computer (images, documents, videos, anything up to 20 GB each) straight into a client account's Library folder: folder_path, made if missing, sub-folders too. No public link, base64 or browser needed. One file (name, size_bytes) or up to ${MAX_FILES} in files; contact_id keeps them on a contact instead. Three steps: 1) call this with each file's exact size; 2) send the file's bytes straight to storage: a file with a command is one PUT, so run the command with the file's real path; a bigger one has partSizeBytes and addresses: split it into parts of exactly that size (the last is what's left) and PUT each to its address with no extra headers (addresses work for 1 hour; get_file_upload_parts gives more); 3) call finish_file_upload with every upload value. Nothing is in the Library before step 3. If your computer isn't allowed to reach host, tell the user to allow it in their AI app's network settings. For files with a public link use upload_library_file.`,
    {
      ...subArg,
      name: fileShape.shape.name.optional(),
      size_bytes: fileShape.shape.size_bytes.optional(),
      files: z.array(fileShape).min(1).max(MAX_FILES).optional().describe("Several files for the same folder"),
      folder_path: z.string().max(1000).optional().describe('Library folder by path, e.g. "03 Course/Videos" (made if missing); left out: Unfiled'),
      contact_id: z.uuid().optional().describe("Keep them on this contact instead of in the Library"),
    },
    async ({ sub_account_id, name, size_bytes, files, folder_path, contact_id }) => {
      if (contact_id && folder_path) throw new UserFacingError("Give either folder_path or contact_id.");
      if (files ? name !== undefined || size_bytes !== undefined : name === undefined || size_bytes === undefined) throw new UserFacingError("Give name and size_bytes for one file, or a list of files.");
      if (libraryStorage() !== "r2") throw new UserFacingError("Direct uploads need Cloudflare R2, which isn't set up on this server. Use upload_library_file with a link.");
      const { a, scope } = await scoped(sub_account_id, !!contact_id);
      const list = files ?? [{ name: name!, size_bytes: size_bytes! }];
      // Refused before a folder is made for them.
      const only = list.length === 1 ? blockedFileReason(list[0]!.name) : null;
      if (only) throw new UserFacingError(only);
      let target: UploadTarget;
      if (contact_id) target = { kind: "contact", contactId: contact_id };
      else {
        const existing = folder_path?.trim() ? findLibraryFolder(await ctx.as((tx) => listLibraryFolders(tx, a.scope.subAccountId)), folder_path) : null;
        const folder = existing ?? (folder_path?.trim() ? await ctx.as((tx) => ensureLibraryPath(tx, a.scope, folder_path)) : null);
        target = { kind: "library", folderId: folder?.id ?? null, category: null };
      }
      const start = async (file: { name: string; size_bytes: number }) => {
        const s = await startUpload(scope, target, { name: file.name, mime: "", size: file.size_bytes });
        if (s.mode !== "parts") throw new UserFacingError("The upload couldn't start. Please try again.");
        const parts = Math.ceil(file.size_bytes / s.partSize);
        const host = new URL(s.urls[1]!).host;
        // The address is percent-encoded, so it holds no quote that could end the shell's.
        const how = parts === 1 ? { command: `curl -fsS -T "PATH_TO_FILE" '${s.urls[1]!.replaceAll("'", "%27")}'` } : { partSizeBytes: s.partSize, parts, addresses: s.urls };
        return { upload: s.token, name: s.name, type: s.mime, host, ...how };
      };
      if (!files) return start(list[0]!);
      return { files: await each(list, (f) => f.name, start), next: "Send the files, then finish_file_upload with uploads: every upload value." };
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
    `Finish uploads started with start_file_upload once their bytes are sent: each file is checked (programs, installers and macro files are refused) and added to its Library folder or contact. One upload, or up to ${MAX_FILES} in uploads. Safe to call again. cancel: true drops them and removes what was sent.`,
    { ...subArg, upload: uploadArg.upload.optional(), uploads: z.array(uploadArg.upload).min(1).max(MAX_FILES).optional(), cancel: z.boolean().optional() },
    async ({ sub_account_id, upload, uploads, cancel }) => {
      if (!!upload === !!uploads) throw new UserFacingError("Give upload, or a list of uploads.");
      const { a, scope } = await scoped(sub_account_id);
      let library = false;
      const finish = async (token: string) => {
        if (cancel) {
          await cancelUpload(scope, token);
          return { cancelled: true };
        }
        const done = await finishUpload(scope, token);
        if (done.kind === "contact") return { contactFile: done.file };
        if (done.kind !== "library") return { added: true };
        library = true;
        const { id, name, mime, sizeBytes, url } = done.file;
        return { file: { id, name, type: mime, sizeBytes, url } };
      };
      const result = upload ? await finish(upload) : { files: await each(uploads!, () => undefined, finish) };
      const ticked = library ? (await ctx.as((tx) => syncOnboardingFiles(tx, a.scope.subAccountId))).ticked : [];
      return { ...result, ...(ticked.length ? { onboardingStepsTicked: ticked } : {}) };
    },
    { strict: true },
  );
}
