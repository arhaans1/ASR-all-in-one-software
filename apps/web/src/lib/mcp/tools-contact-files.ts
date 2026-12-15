import "server-only";
import {
  addContactFile,
  canAddContactFile,
  checkContactFileBytes,
  contactFileNameFor,
  contactFileOpensInline,
  contactFilePath,
  contactFileStore,
  decodeBase64File,
  deleteContactFile,
  downloadPublicFile,
  getContact,
  getContactFile,
  listContactFiles,
  UserFacingError,
  type ContactFileStore,
} from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

type Deps = { store?: () => ContactFileStore; download?: typeof downloadPublicFile };

/**
 * Files on a contact (docs/CONTACTS.md "Files"), the contact page's Files card. The connector has no Supabase session,
 * so Storage is reached with the server key, and only after the person's own checks (packages/core/src/contact-files.ts):
 * a file is stored only after canAddContactFile passed for them and recorded as them (removed again if refused), a link
 * is made only after their own read of the row passed RLS, and a file is removed only after their own delete of the row.
 */
export function contactFileTools(tool: ToolFn, ctx: McpCtx, deps: Deps = {}) {
  const store = deps.store ?? (() => contactFileStore());
  const download = deps.download ?? downloadPublicFile;

  const out = (sub: string, f: { id: string; contactId: string; name: string; sizeBytes: number; mimeType: string; createdAt: Date; uploadedByName?: string | null }) => ({
    id: f.id,
    contact_id: f.contactId,
    name: f.name,
    size_bytes: f.sizeBytes,
    type: f.mimeType,
    added_at: f.createdAt,
    ...(f.uploadedByName !== undefined ? { added_by: f.uploadedByName } : {}),
    url: `${ctx.origin}/s/${sub}/contacts/${f.contactId}/files/${f.id}`,
  });

  tool(
    "list_contact_files",
    "The files kept on a contact (the contact page's Files card), newest first: name, size, type, who added it and when. get_contact_file gives a link to one.",
    { ...subArg, contact_id: z.uuid() },
    async ({ sub_account_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "contacts");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (!(await getContact(tx, sub, contact_id))) throw new UserFacingError("No contact with that id.");
        const files = await listContactFiles(tx, sub, contact_id);
        return { files: files.map((f) => out(sub, f)) };
      });
    },
    { readOnly: true },
  );

  tool(
    "get_contact_file",
    "One file on a contact: its details and a private link to it that works for 10 minutes (images and PDFs open in the browser, other files download). File ids from list_contact_files.",
    { ...subArg, file_id: z.uuid() },
    async ({ sub_account_id, file_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "contacts");
      const sub = a.scope.subAccountId;
      // Read as the person first (RLS): only then is a link made with the server key.
      const file = await ctx.as((tx) => getContactFile(tx, sub, file_id));
      if (!file) throw new UserFacingError("No file with that id on this client account's contacts.");
      const link = await store().signedUrl(file.path, 600, contactFileOpensInline(file.mimeType) ? undefined : file.name);
      return { ...out(sub, file), link, link_expires_in_seconds: 600 };
    },
    { readOnly: true },
  );

  tool(
    "upload_contact_file",
    "Keep a file on a contact (the contact page's Files card) from a public link (Google Drive / Dropbox share links work) or base64: images (PNG, JPEG, WebP, GIF), MP4 videos and PDF, Word, Excel and PowerPoint files, up to 25 MB. Files are checked by their bytes; macro files are refused. Needs permission to edit contacts.",
    {
      ...subArg,
      contact_id: z.uuid(),
      url: z.string().max(2000).optional(),
      base64: z.string().max(36_000_000).optional(),
      name: z.string().max(200).optional().describe("The file's name on the contact (default: the file's own name)"),
    },
    async ({ sub_account_id, contact_id, url, base64, name }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "contacts");
      const sub = a.scope.subAccountId;
      if (!!url === !!base64) throw new UserFacingError("Give either url or base64.");
      if (!(await ctx.as((tx) => canAddContactFile(tx, sub, contact_id)))) throw new UserFacingError("You can't add files to this contact (no such contact, or you can't edit contacts).");
      const got = url ? await download(url) : { data: decodeBase64File(base64!), name: "" };
      const type = checkContactFileBytes(got.data, name || got.name || "");
      const fileName = contactFileNameFor(name || got.name || "File", type);
      const path = contactFilePath(sub, contact_id, fileName);
      const s = store();
      await s.put(path, got.data, type);
      try {
        const row = await ctx.as((tx) => addContactFile(tx, a.scope, { contactId: contact_id, path, name: fileName, sizeBytes: got.data.length, mimeType: type }));
        return out(sub, row);
      } catch (error) {
        await s.remove([path]).catch(() => {});
        throw error;
      }
    },
    { strict: true },
  );

  tool(
    "delete_contact_file",
    "Remove a file from a contact for good (needs permission to edit contacts). File ids from list_contact_files.",
    { ...subArg, file_id: z.uuid() },
    async ({ sub_account_id, file_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "contacts");
      const sub = a.scope.subAccountId;
      // The person's own delete first (RLS: contacts.edit); only then is the file removed with the server key.
      const gone = await ctx.as((tx) => deleteContactFile(tx, sub, file_id));
      if (!gone) throw new UserFacingError("No file with that id that you can remove.");
      await store()
        .remove([gone.path])
        .catch((e) => console.error("contact file remove failed", (e as Error)?.message));
      return { ok: true };
    },
    { destructive: true },
  );
}
