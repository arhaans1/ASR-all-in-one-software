import { randomUUID } from "node:crypto";
import {
  ASSIGNMENT_FILE_MAX_BYTES,
  type AssignmentFile,
} from "./course-assignment";
import { UserFacingError } from "./errors";
import { loadSharp } from "./lazy-modules";
import { checkLibraryDocument, sniffLibraryDocument } from "./library";
import { LIBRARY_DOC_MIMES, type LibraryDocMime } from "./library-client";

/**
 * Files students attach to an assignment answer (docs/COURSES.md "Assignments"). Portal students have no Supabase
 * session, so the app's server uses the server key (CLAUDE.md exception), only after the signed student session was
 * checked and their own read of the lesson showed it takes files: it makes one-time upload addresses for new files in
 * the student's own folder of the private `assignment-files` bucket (`<account>/<contact>/<random>.<ext>`; requests
 * on Vercel stop at 4.5 MB, so the browser sends the file to Storage itself, which holds it to 10 MB and the bucket's
 * types). On hand-in the server reads each new file back and checks its bytes: PDF, Word, Excel or PowerPoint (no
 * macros) are kept as they are, photos are re-encoded as WebP (at most 2400 px, metadata such as GPS removed) and the
 * original removed; anything else is removed and refused. Files are removed again if the hand-in is refused or a later
 * answer drops them, and the jobs tick sweeps any no answer lists after a day. The team downloads them with its own
 * session (storage RLS: the courses module); the student only through a 10-minute signed link made after their own
 * read of the lesson (signed session) listed the file.
 */

export const ASSIGNMENT_BUCKET = "assignment-files";

type DocMime = Exclude<LibraryDocMime, "application/vnd.ms-powerpoint">;
const IMAGE_FORMATS = new Set(["jpeg", "png", "webp", "gif", "heif", "avif"]);
const TYPES_HELP =
  "Attach a PDF, Word, Excel or PowerPoint file, or a photo (JPG, PNG, WebP or HEIC).";

const DOC_EXT: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const IMAGE_EXT: Record<string, string> = {
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
};

/** What a chosen file will be uploaded as, from its name: the stored extension and content type, or null. */
export function assignmentUploadKind(
  fileName: string,
): { ext: string; contentType: string } | null {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(fileName)?.[1]?.toLowerCase() ?? "";
  if (DOC_EXT[ext]) return { ext, contentType: DOC_EXT[ext] };
  if (IMAGE_EXT[ext])
    return { ext: ext === "jpeg" ? "jpg" : ext, contentType: IMAGE_EXT[ext] };
  return null;
}

const UPLOAD_PATH =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(pdf|docx|xlsx|pptx|jpg|png|webp|gif|heic|heif|avif)$/;

/** Whether a path is one of this student's upload addresses (the browser only sends back what it was given). */
export function ownAssignmentPath(
  path: string,
  subAccountId: string,
  contactId: string,
) {
  const prefix = `${subAccountId}/${contactId}/`;
  return path.startsWith(prefix) && UPLOAD_PATH.test(path.slice(prefix.length));
}

/** Checks one attached file by its bytes and returns what to store. Throws UserFacingError with what's wrong. */
export async function prepareAssignmentFile(
  input: Buffer,
  fileName: string,
): Promise<{ data: Buffer; name: string; type: string; ext: string }> {
  const name = cleanName(fileName);
  if (input.length === 0) throw new UserFacingError(`"${name}" is empty.`);
  if (input.length > ASSIGNMENT_FILE_MAX_BYTES)
    throw new UserFacingError(
      `"${name}" is over 10 MB. Files can be up to 10 MB each.`,
    );
  const doc = sniffLibraryDocument(input, name);
  if (doc && doc !== "application/vnd.ms-powerpoint") {
    const problem = checkLibraryDocument(input, doc, ASSIGNMENT_FILE_MAX_BYTES);
    if (problem) throw new UserFacingError(problem);
    const ext = LIBRARY_DOC_MIMES[doc as DocMime].ext;
    return { data: input, name: withExt(name, ext), type: doc, ext };
  }
  if (doc)
    throw new UserFacingError(
      "Old PowerPoint (PPT) files can't be attached. Save it as PPTX or PDF and try again.",
    );
  const sharp = await loadSharp();
  let format: string | undefined;
  try {
    format = (await sharp(input, { limitInputPixels: 50_000_000 }).metadata())
      .format;
  } catch {
    throw new UserFacingError(
      `"${name}" isn't a file we can take. ${TYPES_HELP}`,
    );
  }
  if (!format || !IMAGE_FORMATS.has(format))
    throw new UserFacingError(
      `"${name}" isn't a file we can take. ${TYPES_HELP}`,
    );
  try {
    const data = await sharp(input, {
      limitInputPixels: 50_000_000,
      failOn: "error",
    })
      .rotate() // the camera's orientation, before the metadata is dropped
      .resize({
        width: 2400,
        height: 2400,
        fit: "inside",
        withoutEnlargement: true,
      })
      .webp({ quality: 82 })
      .toBuffer();
    return {
      data,
      name: withExt(name, "webp"),
      type: "image/webp",
      ext: "webp",
    };
  } catch {
    throw new UserFacingError(`"${name}" couldn't be read. Try another photo.`);
  }
}

function cleanName(fileName: string) {
  // eslint-disable-next-line no-control-regex
  const base = (fileName.split(/[\\/]/).pop() ?? "")
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim();
  return (base || "file").slice(0, 180);
}

function withExt(name: string, ext: string) {
  const stem = name.replace(/\.[a-z0-9]{1,5}$/i, "") || "file";
  return `${stem}.${ext}`;
}

/** Where an attached file is stored in the bucket. */
export const assignmentFilePath = (
  subAccountId: string,
  contactId: string,
  ext: string,
) => `${subAccountId}/${contactId}/${randomUUID()}.${ext}`;

export type AssignmentFileStore = {
  put(path: string, data: Buffer, type: string): Promise<void>;
  /** The file's bytes, or null when it's missing or over `maxBytes`. */
  get(path: string, maxBytes: number): Promise<Buffer | null>;
  /** A one-time address the browser PUTs one new file to. */
  uploadUrl(path: string): Promise<string>;
  remove(paths: string[]): Promise<void>;
  /** A signed link to download the file, valid for `seconds`. */
  signedUrl(
    path: string,
    seconds: number,
    downloadName: string,
  ): Promise<string>;
};

/** Storage with the server key, used only for portal students' assignment files (see the top of this file). */
export function assignmentFileStore(
  env: Record<string, string | undefined> = process.env,
  f: typeof fetch = fetch,
): AssignmentFileStore {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY ?? "";
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  const headers = () => {
    if (!base || !key)
      throw new UserFacingError(
        "File uploads aren't set up yet. Hand in a written answer for now.",
      );
    return { apikey: key, authorization: `Bearer ${key}` };
  };
  return {
    async put(path, data, type) {
      const res = await f(
        `${base}/storage/v1/object/${ASSIGNMENT_BUCKET}/${enc(path)}`,
        {
          method: "POST",
          headers: { ...headers(), "content-type": type },
          body: new Uint8Array(data),
          signal: AbortSignal.timeout(30_000),
        },
      );
      if (!res.ok) throw new Error(`Storage upload failed (${res.status})`);
    },
    async get(path, maxBytes) {
      const res = await f(
        `${base}/storage/v1/object/${ASSIGNMENT_BUCKET}/${enc(path)}`,
        { headers: headers(), signal: AbortSignal.timeout(30_000) },
      );
      if (res.status === 400 || res.status === 404) return null;
      if (!res.ok) throw new Error(`Storage read failed (${res.status})`);
      if (Number(res.headers.get("content-length") ?? 0) > maxBytes)
        return null;
      const data = Buffer.from(await res.arrayBuffer());
      return data.length > maxBytes ? null : data;
    },
    async uploadUrl(path) {
      const res = await f(
        `${base}/storage/v1/object/upload/sign/${ASSIGNMENT_BUCKET}/${enc(path)}`,
        {
          method: "POST",
          headers: { ...headers(), "content-type": "application/json" },
          body: "{}",
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!res.ok)
        throw new Error(`Storage upload address failed (${res.status})`);
      const { url } = (await res.json()) as { url?: string };
      if (!url) throw new Error("Storage returned no upload address");
      return `${base}/storage/v1${url}`;
    },
    async remove(paths) {
      if (!paths.length) return;
      const res = await f(`${base}/storage/v1/object/${ASSIGNMENT_BUCKET}`, {
        method: "DELETE",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ prefixes: paths }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Storage delete failed (${res.status})`);
    },
    async signedUrl(path, seconds, downloadName) {
      const res = await f(
        `${base}/storage/v1/object/sign/${ASSIGNMENT_BUCKET}/${enc(path)}`,
        {
          method: "POST",
          headers: { ...headers(), "content-type": "application/json" },
          body: JSON.stringify({ expiresIn: seconds }),
          signal: AbortSignal.timeout(15_000),
        },
      );
      if (!res.ok) throw new Error(`Storage sign failed (${res.status})`);
      const { signedURL } = (await res.json()) as { signedURL?: string };
      if (!signedURL) throw new Error("Storage sign returned no link");
      return `${base}/storage/v1${signedURL}&download=${encodeURIComponent(downloadName)}`;
    },
  };
}

/** Removes files after a refused hand-in or a replaced answer; failures are logged (the jobs tick sweeps them later). */
export async function removeAssignmentFiles(
  paths: string[],
  store: AssignmentFileStore = assignmentFileStore(),
) {
  if (!paths.length) return;
  try {
    await store.remove(paths);
  } catch (error) {
    console.error("assignment file delete failed", error);
  }
}

/**
 * Reads back a file the browser uploaded to one of this student's addresses and checks it (see the top of this file).
 * Returns the file to record, or throws UserFacingError after removing it.
 */
export async function finishAssignmentUpload(
  store: AssignmentFileStore,
  subAccountId: string,
  contactId: string,
  path: string,
  fileName: string,
): Promise<AssignmentFile> {
  if (!ownAssignmentPath(path, subAccountId, contactId))
    throw new UserFacingError(
      "That upload didn't work. Please attach the file again.",
    );
  const data = await store.get(path, ASSIGNMENT_FILE_MAX_BYTES);
  if (!data) {
    await removeAssignmentFiles([path], store);
    throw new UserFacingError(
      "A file didn't arrive, or it's over 10 MB. Please attach it again.",
    );
  }
  let ready: Awaited<ReturnType<typeof prepareAssignmentFile>>;
  try {
    ready = await prepareAssignmentFile(data, fileName);
  } catch (error) {
    await removeAssignmentFiles([path], store);
    throw error;
  }
  const ext = path.slice(path.lastIndexOf(".") + 1);
  if (ready.ext === ext && ready.type !== "image/webp")
    return { path, name: ready.name, size: data.length, type: ready.type };
  if (ready.type !== "image/webp" && ready.ext !== ext) {
    await removeAssignmentFiles([path], store);
    throw new UserFacingError(
      `"${ready.name}" isn't the kind of file its name says. Please attach it again.`,
    );
  }
  // A photo: stored again as the re-encoded WebP, and the upload removed.
  const webp = assignmentFilePath(subAccountId, contactId, "webp");
  try {
    await store.put(webp, ready.data, "image/webp");
  } finally {
    await removeAssignmentFiles([path], store);
  }
  return {
    path: webp,
    name: ready.name,
    size: ready.data.length,
    type: "image/webp",
  };
}

/** The stored file in a list by its path (the browser only names files it was shown). */
export const findAssignmentFile = (
  files: AssignmentFile[] | undefined,
  path: string,
) => (files ?? []).find((f) => f.path === path) ?? null;
