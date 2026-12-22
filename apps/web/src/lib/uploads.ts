import "server-only";
import {
  addContactFile,
  assertStorageRoom,
  blockedFileReason,
  bytesReader,
  canAddContactFile,
  canAddMedia,
  checkIntakeQuestionUpload,
  checkIntakeUpload,
  CONTACT_FILE_LIMITS,
  CONTACT_FILES_BUCKET,
  contactFilePath,
  contactFileProblem,
  fileTypeOf,
  findStoredFile,
  folderCategory,
  heicPreview,
  HEIC_PREVIEW_MAX_BYTES,
  inspectFile,
  isHeic,
  libraryStorage,
  limitLabel,
  markPreview,
  MEDIA_FOLDERS,
  MULTIPART,
  newLibraryPath,
  partsProblem,
  previewPath,
  r2Client,
  r2Config,
  r2FileHeaders,
  r2Reader,
  readUploadTicket,
  registerIntakeQuestionFile,
  registerIntakeUpload,
  registerStoredFile,
  signUploadTicket,
  storedContentType,
  toLibraryFile,
  UPLOAD_LIMITS,
  UPLOAD_TICKET_DAYS,
  UserFacingError,
  type FileReader,
  type FileStorage,
  type IntakeQuestionFile,
  type IntakeUpload,
  type LibraryFile,
  type UploadTarget,
  type UploadTicket,
} from "@asr/core";
import type { UserTx } from "@asr/db";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Uploading one file, of any size and to any place (docs/R2.md "Uploading"): the Library, a contact, or the onboarding
 * form. The app's upload tray (app/api/uploads) and the AI connector's tools both come through here.
 *
 * With R2 the file goes up in 16 MB parts straight from the browser (or the connector's own computer), each to its own
 * one-time address; the server keeps nothing between calls, the signed ticket does. The person's rights are checked, as
 * them, before anything is started, on every batch of addresses and again when the file is recorded (RLS). Without R2,
 * files up to 50 MB (contacts: 25 MB) go to Supabase Storage with the person's own session.
 */

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
export type UploadScope = { agencyId: string; subAccountId: string; userId: string; as: Runner };

export type UploadStarted = { token: string; name: string; mime: string } & ({ mode: "parts"; partSize: number; urls: Record<number, string> } | { mode: "put"; url: string; headers: Record<string, string> });

/** What a finished upload is, by where it went. */
export type UploadFinished =
  | { kind: "library"; file: LibraryFile }
  | { kind: "contact"; file: { id: string; name: string; sizeBytes: number; mimeType: string; uploadedByName: string | null; createdAt: string } }
  | { kind: "intake"; upload: IntakeUpload; ticked: string[] }
  | { kind: "question"; file: IntakeQuestionFile; ticked: string[]; completion: number };

const r2 = () => {
  const cfg = r2Config();
  return cfg ? r2Client(cfg) : null;
};
const needR2 = () => {
  const client = r2();
  if (!client) throw new UserFacingError("File storage changed while this was uploading. Please upload it again.");
  return client;
};
const supabaseBucket = (t: Pick<UploadTicket, "target" | "bucket">) => (t.target.kind === "contact" ? CONTACT_FILES_BUCKET : t.bucket);

/** The person may add files here: the same rule the database applies when the file is recorded. */
async function mayAdd(tx: UserTx, sub: string, target: UploadTarget) {
  if (target.kind === "contact") {
    if (!(await canAddContactFile(tx, sub, target.contactId))) throw new UserFacingError("You can't add files to this contact.");
  } else if (!(await canAddMedia(tx, sub))) throw new UserFacingError("You can't add files to this Library.");
}

export async function startUpload(s: UploadScope, target: UploadTarget, file: { name: string; mime: string; size: number }): Promise<UploadStarted> {
  const sub = s.subAccountId;
  const storage = libraryStorage();
  // eslint-disable-next-line no-control-regex -- control characters never belong in a file's name
  const name = file.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(-200) || "File";
  const type = fileTypeOf(name, file.mime);
  const blocked = blockedFileReason(name);
  if (blocked) throw new UserFacingError(blocked);
  if (!Number.isSafeInteger(file.size) || file.size <= 0) throw new UserFacingError("That file is empty.");
  const max = target.kind === "contact" ? CONTACT_FILE_LIMITS[storage] : UPLOAD_LIMITS[storage];
  if (file.size > max) throw new UserFacingError(`Files can be up to ${limitLabel(max)}.`);

  const path = await s.as(async (tx) => {
    await mayAdd(tx, sub, target);
    await assertStorageRoom(tx, sub, file.size);
    if (target.kind === "contact") {
      const problem = contactFileProblem({ name, size: file.size }, max);
      if (problem) throw new UserFacingError(problem);
      return contactFilePath(sub, target.contactId, name);
    }
    if (target.kind === "intake") return newLibraryPath(sub, type, checkIntakeUpload(target.slot, { name, mime: type.mime, sizeBytes: file.size }, storage).folder);
    if (target.kind === "question") {
      await checkIntakeQuestionUpload(tx, sub, { section: target.section, field: target.field, name, mime: type.mime, sizeBytes: file.size, storage });
      return newLibraryPath(sub, type, "other");
    }
    const asked = target.category && (MEDIA_FOLDERS as readonly string[]).includes(target.category) ? target.category : null;
    return newLibraryPath(sub, type, asked ?? (await folderCategory(tx, target.folderId)));
  });

  const ticket: UploadTicket = {
    sub,
    user: s.userId,
    target,
    path,
    bucket: target.kind === "contact" ? "library" : type.bucket,
    storage,
    uploadId: null,
    name,
    mime: type.mime,
    ext: type.ext,
    size: file.size,
    exp: Math.floor(Date.now() / 1000) + UPLOAD_TICKET_DAYS * 86_400,
  };
  const client = r2();
  if (client) {
    ticket.uploadId = await client.startMultipart(ticket.bucket, path, r2FileHeaders(type.mime));
    // The first addresses come along, so a small file needs no second question.
    const urls: Record<number, string> = {};
    for (let n = 1; n <= Math.min(FIRST_URLS, Math.ceil(file.size / MULTIPART.partBytes)); n++) urls[n] = await client.presignPart(ticket.bucket, path, ticket.uploadId, n);
    return { token: signUploadTicket(ticket), name, mime: type.mime, mode: "parts", partSize: MULTIPART.partBytes, urls };
  }
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.storage.from(supabaseBucket(ticket)).createSignedUploadUrl(path);
  if (error || !data) {
    console.error("upload url failed", error?.message);
    throw new UserFacingError("The upload couldn't start. Please try again.");
  }
  return { token: signUploadTicket(ticket), name, mime: type.mime, mode: "put", url: data.signedUrl, headers: { "content-type": storedContentType(type.mime), "x-upsert": "false" } };
}

const MAX_PART_URLS = 50;
const FIRST_URLS = 6;

/**
 * One-time addresses (1 hour) for some parts, or, asking for none, the parts that arrived so far (to carry on after a
 * dropped connection or a reload). `done` is null when the upload is gone: finished, or dropped after a week.
 */
export async function uploadParts(s: UploadScope, token: string, partNumbers: number[]): Promise<{ urls: Record<number, string>; done: { partNumber: number; size: number; etag: string }[] | null }> {
  const t = readUploadTicket(token, { sub: s.subAccountId, user: s.userId });
  if (!t.uploadId) throw new UserFacingError("That upload isn't valid any more. Please choose the file again.");
  await s.as((tx) => mayAdd(tx, s.subAccountId, t.target));
  const client = needR2();
  const count = Math.ceil(t.size / MULTIPART.partBytes);
  const wanted = [...new Set(partNumbers)].filter((n) => Number.isInteger(n) && n >= 1 && n <= count).slice(0, MAX_PART_URLS);
  const urls: Record<number, string> = {};
  for (const n of wanted) urls[n] = await client.presignPart(t.bucket, t.path, t.uploadId, n);
  if (wanted.length) return { urls, done: [] };
  const done = await client.listParts(t.bucket, t.path, t.uploadId);
  // The parts were joined but recording the file failed (or its answer got lost): nothing to send, finishing carries on.
  if (!done && (await client.head(t.bucket, t.path))?.size === t.size) return { urls, done: Array.from({ length: count }, (_, i) => ({ partNumber: i + 1, etag: "", size: Math.min(MULTIPART.partBytes, t.size - i * MULTIPART.partBytes) })) };
  return { urls, done };
}

/**
 * Joins and checks a file that arrived, then records it as the person (RLS). Safe to call again: a file already recorded
 * is returned as it is. A file that's refused is removed; after a passing error (the database or storage couldn't be
 * reached) it stays, so finishing can be tried again without sending it again.
 */
export async function finishUpload(s: UploadScope, token: string): Promise<UploadFinished> {
  const t = readUploadTicket(token, { sub: s.subAccountId, user: s.userId });
  await s.as((tx) => mayAdd(tx, s.subAccountId, t.target));
  const before = await recorded(s, t);
  if (before) return before;

  const reader = await arrived(t);
  try {
    const look = await inspectFile(reader, t);
    if (look.problem !== null) throw new UserFacingError(look.problem);
    return await record(s, t, { width: look.width, height: look.height });
  } catch (error) {
    // Two tabs (or a retry) finishing the same upload: the first one recorded it.
    const other = await recorded(s, t).catch(() => null);
    if (other) return other;
    if (error instanceof UserFacingError) await removeUpload(t);
    throw error;
  }
}

/** Drops an upload the person cancelled: nothing it sent is kept. */
export async function cancelUpload(s: UploadScope, token: string): Promise<void> {
  const t = readUploadTicket(token, { sub: s.subAccountId, user: s.userId });
  if (await recorded(s, t)) return;
  if (t.uploadId) await needR2().abortMultipart(t.bucket, t.path, t.uploadId).catch(() => undefined);
  await removeUpload(t);
}

/** The parts joined and the whole file there, ready to look at. */
async function arrived(t: UploadTicket): Promise<FileReader> {
  if (t.storage === "r2") {
    const client = needR2();
    const parts = t.uploadId ? await client.listParts(t.bucket, t.path, t.uploadId) : null;
    if (parts) {
      const problem = partsProblem(parts, t.size);
      // Not removed: the parts that are there stay, and the upload carries on.
      if (problem) throw new UserFacingError(`${problem}. Try again to send the rest.`);
      await client.completeMultipart(t.bucket, t.path, t.uploadId!, parts);
    }
    const head = await client.head(t.bucket, t.path);
    if (!head) throw new UserFacingError("That upload has expired. Please upload the file again.");
    if (head.size !== t.size || head.type !== storedContentType(t.mime)) {
      await removeUpload(t);
      throw new UserFacingError("The file changed on the way. Please upload it again.");
    }
    return r2Reader(client, t.bucket, t.path, t.size);
  }
  const { data, error } = await (await createSupabaseServerClient()).storage.from(supabaseBucket(t)).download(t.path);
  if (error || !data) throw new UserFacingError("The file didn't arrive. Please upload it again.");
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes.length !== t.size) {
    await removeUpload(t);
    throw new UserFacingError("The file didn't arrive whole. Please upload it again.");
  }
  return bytesReader(bytes);
}

async function removeUpload(t: UploadTicket) {
  try {
    if (t.storage === "r2") await needR2().remove(t.bucket, [t.path]);
    else await (await createSupabaseServerClient()).storage.from(supabaseBucket(t)).remove([t.path]);
  } catch (error) {
    console.error("upload remove failed", error instanceof Error ? error.message : "error");
  }
}

type ContactRow = { id: string; name: string; sizeBytes: number; mimeType: string; uploadedByName: string | null; createdAt: Date };
const contactOut = (f: ContactRow): UploadFinished => ({ kind: "contact", file: { id: f.id, name: f.name, sizeBytes: f.sizeBytes, mimeType: f.mimeType, uploadedByName: f.uploadedByName, createdAt: f.createdAt.toISOString() } });

/** The file, when this upload was recorded before. */
async function recorded(s: UploadScope, t: UploadTicket): Promise<UploadFinished | null> {
  const found = await s.as((tx) => findStoredFile(tx, s.subAccountId, t.path));
  if (!found) return null;
  if (found.contact) return contactOut(found.contact);
  const f = toLibraryFile(found.asset!);
  const common = { id: f.id, name: f.name, url: f.url, mime: f.mime, sizeBytes: f.sizeBytes, createdAt: f.createdAt };
  if (t.target.kind === "intake") return { kind: "intake", upload: { ...common, kind: t.target.slot as IntakeUpload["kind"], source: "form" }, ticked: [] };
  if (t.target.kind === "question") return { kind: "question", file: { ...common, section: t.target.section, field: t.target.field }, ticked: [], completion: found.completion };
  return { kind: "library", file: f };
}

async function record(s: UploadScope, t: UploadTicket, size: { width: number | null; height: number | null }): Promise<UploadFinished> {
  const scope = { agencyId: s.agencyId, subAccountId: s.subAccountId, userId: s.userId };
  const file = { path: t.path, storage: t.storage, name: t.name, mime: t.mime, sizeBytes: t.size, ...size };
  const target = t.target;
  switch (target.kind) {
    case "contact":
      return contactOut(await s.as((tx) => addContactFile(tx, scope, { contactId: target.contactId, path: t.path, name: t.name, sizeBytes: t.size, mimeType: t.mime, storage: t.storage })));
    case "intake":
      return { kind: "intake", ...(await s.as((tx) => registerIntakeUpload(tx, scope, { kind: target.slot, ...file }))) };
    case "question":
      return { kind: "question", ...(await s.as((tx) => registerIntakeQuestionFile(tx, scope, { section: target.section, field: target.field, ...file }))) };
    default:
      return {
        kind: "library",
        // The folder may have been deleted while a big file was going up: it's then filed as Unfiled rather than lost.
        file: await s.as((tx) => registerStoredFile(tx, scope, { ...file, folderId: target.folderId, category: target.category })).catch((error) => {
          if (target.folderId && error instanceof UserFacingError && /folder/i.test(error.message)) return s.as((tx) => registerStoredFile(tx, scope, { ...file, folderId: null, category: target.category }));
          throw error;
        }),
      };
  }
}

// ── iPhone photo previews ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Makes sure an iPhone photo has its WebP preview next to it (made once, in the private bucket). Only for a file the
 * person's own read returned. Returns whether there is one.
 */
export async function ensureHeicPreview(as: Runner, file: Pick<LibraryFile, "id" | "mime" | "path" | "storage" | "sizeBytes" | "hasPreview"> & { subAccountId: string }): Promise<boolean> {
  if (file.hasPreview) return true;
  if (!isHeic(file.mime) || file.sizeBytes > HEIC_PREVIEW_MAX_BYTES) return false;
  const bytes = await readStored(file.storage, file.path, HEIC_PREVIEW_MAX_BYTES);
  const webp = bytes ? await heicPreview(bytes) : null;
  if (!webp) return false;
  if (file.storage === "r2") await needR2().put("library", previewPath(file.path), webp, "image/webp");
  else {
    const { error } = await (await createSupabaseServerClient()).storage.from("library").upload(previewPath(file.path), webp as Uint8Array<ArrayBuffer>, { contentType: "image/webp", upsert: true });
    if (error) throw new Error(`preview upload failed: ${error.message}`);
  }
  await as((tx) => markPreview(tx, file.subAccountId, file.id));
  return true;
}

async function readStored(storage: FileStorage, path: string, max: number): Promise<Uint8Array | null> {
  if (storage === "r2") return needR2().get("library", path, max);
  const { data } = await (await createSupabaseServerClient()).storage.from("library").download(path);
  return data && data.size <= max ? new Uint8Array(await data.arrayBuffer()) : null;
}
