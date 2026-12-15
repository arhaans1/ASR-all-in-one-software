/**
 * Files on a contact (docs/CONTACTS.md "Files"). They live in the private Storage bucket "contact-files" under
 * "<sub_account_id>/<contact_id>/<random>/<file name>"; contact_files keeps their path, name, size and type.
 *
 * In the app the team uploads straight from the browser to a one-time address made with their own Supabase session
 * (Storage's insert rule: contacts.edit on that contact), then the file is recorded as them (RLS) with the size and
 * type Storage reports, and opened through short-lived signed links made with their session.
 *
 * The MCP connector has no Supabase session, so its tools use the server key, only after the person's own checks:
 * `upload_contact_file` stores a file (images and PDF / Office documents, checked by their bytes) only after
 * canAddContactFile (contacts.edit and the contact in their scope, as them) passed, records it as them and removes it again if that's refused;
 * `get_contact_file` makes a 10-minute link only after their own read of the row passed RLS; `delete_contact_file`
 * removes the file only after their own delete of the row went through.
 */
import { contactFiles, profiles, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { safeFileName } from "./attachments";
import {
  CONTACT_FILE_MAX_BYTES,
  CONTACT_FILE_TYPES,
  CONTACT_FILES_BUCKET,
  contactFileType,
  type ContactFileType,
} from "./contact-file-types";
import { UserFacingError } from "./errors";
import { checkLibraryDocument, sniffLibraryDocument } from "./library";
import { sniffMedia } from "./media-import";

export * from "./contact-file-types";

export type ContactFile = {
  id: string;
  contactId: string;
  path: string;
  name: string;
  sizeBytes: number;
  mimeType: string;
  uploadedBy: string | null;
  uploadedByName: string | null;
  createdAt: Date;
};

/** At most this many files are listed on the card and over MCP (newest first). */
export const CONTACT_FILES_LISTED = 200;

/** A new file's place: the contact's own folder, a random folder, the tidied name. */
export function contactFilePath(subAccountId: string, contactId: string, name: string) {
  return `${subAccountId}/${contactId}/${randomUUID()}/${safeFileName(name)}`;
}

/** Whether a path is a new file's place in this contact's folder (the shape contactFilePath makes). */
export function isContactFilePath(subAccountId: string, contactId: string, path: string) {
  const parts = path.split("/");
  return (
    parts.length === 4 &&
    parts[0] === subAccountId &&
    parts[1] === contactId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(parts[2]!) &&
    parts[3] === safeFileName(parts[3]!) &&
    !path.includes("..")
  );
}

/** A file's shown name: no control characters, at most 200 characters. */
export const cleanFileName = (name: string) => name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 200) || "file";

/** The contact's files, newest first (RLS: the Contacts module and the person's data scope). */
export async function listContactFiles(tx: UserTx, subAccountId: string, contactId: string): Promise<ContactFile[]> {
  return tx
    .select({
      id: contactFiles.id,
      contactId: contactFiles.contactId,
      path: contactFiles.path,
      name: contactFiles.name,
      sizeBytes: contactFiles.sizeBytes,
      mimeType: contactFiles.mimeType,
      uploadedBy: contactFiles.uploadedBy,
      uploadedByName: profiles.fullName,
      createdAt: contactFiles.createdAt,
    })
    .from(contactFiles)
    .leftJoin(profiles, eq(profiles.id, contactFiles.uploadedBy))
    .where(and(eq(contactFiles.subAccountId, subAccountId), eq(contactFiles.contactId, contactId)))
    .orderBy(desc(contactFiles.createdAt), desc(contactFiles.id))
    .limit(CONTACT_FILES_LISTED);
}

/** One file, if the person can see it (RLS). */
export async function getContactFile(tx: UserTx, subAccountId: string, fileId: string) {
  const [row] = await tx
    .select()
    .from(contactFiles)
    .where(and(eq(contactFiles.subAccountId, subAccountId), eq(contactFiles.id, fileId)));
  return row ?? null;
}

/** Whether the person may add files to this contact: contacts.edit and the contact in their data scope. */
export async function canAddContactFile(tx: UserTx, subAccountId: string, contactId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`
    select coalesce(app.has_module(${subAccountId}::uuid, 'contacts') and app.can(${subAccountId}::uuid, 'contacts.edit')
      and exists (select 1 from public.contacts c where c.id = ${contactId}::uuid and c.sub_account_id = ${subAccountId}::uuid)
      and app.contact_in_scope(${subAccountId}::uuid, ${contactId}::uuid), false) as ok`);
  return Boolean(row?.ok);
}

/** Records a stored file on the contact, in the person's name (RLS). */
export async function addContactFile(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: { contactId: string; path: string; name: string; sizeBytes: number; mimeType: string },
): Promise<ContactFile> {
  if (!isContactFilePath(scope.subAccountId, input.contactId, input.path)) throw new UserFacingError("That file doesn't belong to this contact.");
  if (!(CONTACT_FILE_TYPES as readonly string[]).includes(input.mimeType)) throw new UserFacingError("That kind of file can't be added.");
  if (!(input.sizeBytes > 0 && input.sizeBytes <= CONTACT_FILE_MAX_BYTES)) throw new UserFacingError("Files can be up to 25 MB.");
  const [row] = await tx
    .insert(contactFiles)
    .values({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      contactId: input.contactId,
      path: input.path,
      name: cleanFileName(input.name),
      sizeBytes: input.sizeBytes,
      mimeType: input.mimeType,
      uploadedBy: scope.userId,
    })
    .returning();
  const [who] = await tx.select({ name: profiles.fullName }).from(profiles).where(eq(profiles.id, scope.userId));
  return { ...row!, uploadedByName: who?.name ?? null };
}

/** Deletes a file's row (RLS: contacts.edit); returns its Storage path, or null if there was nothing to delete. */
export async function deleteContactFile(tx: UserTx, subAccountId: string, fileId: string): Promise<{ path: string; contactId: string } | null> {
  const [row] = await tx
    .delete(contactFiles)
    .where(and(eq(contactFiles.subAccountId, subAccountId), eq(contactFiles.id, fileId)))
    .returning({ path: contactFiles.path, contactId: contactFiles.contactId });
  return row ?? null;
}

/**
 * What a file sent over MCP is, from its bytes (the name and declared type aren't trusted): a PNG, JPEG, WebP or GIF
 * image, an MP4 video, or a PDF / Word / Excel / PowerPoint document without macros. Throws a clear error otherwise.
 */
export function checkContactFileBytes(data: Buffer, name: string): ContactFileType {
  if (!data.length) throw new UserFacingError("That file is empty.");
  if (data.length > CONTACT_FILE_MAX_BYTES) throw new UserFacingError("Files can be up to 25 MB.");
  const media = sniffMedia(data);
  if (media) {
    if (media.mime === "video/quicktime") throw new UserFacingError("MOV videos can't be added here; use MP4.");
    return media.mime;
  }
  const doc = sniffLibraryDocument(data, name);
  if (doc) {
    const problem = checkLibraryDocument(data, doc, CONTACT_FILE_MAX_BYTES);
    if (problem) throw new UserFacingError(problem);
    return doc;
  }
  throw new UserFacingError("Over the connector, add images (PNG, JPEG, WebP, GIF), MP4 videos or PDF, Word, Excel and PowerPoint files.");
}

/** A tidy name with the right extension for a file whose type came from its bytes. */
export function contactFileNameFor(name: string, type: ContactFileType) {
  const clean = cleanFileName(name);
  return contactFileType({ name: clean, type: "" }) === type ? clean : `${clean.replace(/\.[a-z0-9]{1,5}$/i, "")}.${EXTENSIONS[type]}`;
}

const EXTENSIONS: Record<ContactFileType, string> = {
  "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "image/heic": "heic",
  "application/pdf": "pdf", "text/plain": "txt", "text/csv": "csv",
  "application/msword": "doc", "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.ms-excel": "xls", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.ms-powerpoint": "ppt", "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
  "application/zip": "zip", "audio/mpeg": "mp3", "audio/ogg": "ogg", "video/mp4": "mp4",
};

export type ContactFileStore = {
  put(path: string, data: Buffer, type: string): Promise<void>;
  signedUrl(path: string, seconds: number, download?: string): Promise<string>;
  remove(paths: string[]): Promise<void>;
};

/** Storage with the server key, for the MCP tools only (see the top of this file). */
export function contactFileStore(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): ContactFileStore {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY ?? "";
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  const headers = () => {
    if (!base || !key) throw new UserFacingError("File storage isn't set up for the connector yet.");
    return { apikey: key, authorization: `Bearer ${key}` };
  };
  return {
    async put(path, data, type) {
      const res = await f(`${base}/storage/v1/object/${CONTACT_FILES_BUCKET}/${enc(path)}`, {
        method: "POST",
        headers: { ...headers(), "content-type": type, "x-upsert": "false" },
        body: new Uint8Array(data),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Storage upload failed (${res.status})`);
    },
    async signedUrl(path, seconds, download) {
      const res = await f(`${base}/storage/v1/object/sign/${CONTACT_FILES_BUCKET}/${enc(path)}`, {
        method: "POST",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ expiresIn: seconds }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new UserFacingError("Couldn't make a link to that file. Please try again.");
      const { signedURL } = (await res.json()) as { signedURL?: string };
      if (!signedURL) throw new UserFacingError("Couldn't make a link to that file. Please try again.");
      const url = new URL(`${base}/storage/v1${signedURL}`);
      if (download) url.searchParams.set("download", download);
      return url.toString();
    },
    async remove(paths) {
      if (!paths.length) return;
      const res = await f(`${base}/storage/v1/object/${CONTACT_FILES_BUCKET}`, {
        method: "DELETE",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ prefixes: paths }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Storage remove failed (${res.status})`);
    },
  };
}
