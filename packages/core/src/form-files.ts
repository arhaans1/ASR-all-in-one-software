import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { UserFacingError } from "./errors";
import {
  FORM_FILE_MAX_BYTES,
  FORM_FILE_TYPES_HELP,
  FORM_UPLOAD_PREFIX,
  formFileMaxBytes,
  formFileMaxMb,
  formFileTypeOfMime,
  formFileTypeOfName,
  formFileTypes,
  formFileTypesText,
  isFormUploadToken,
  type FormFileAnswer,
  type FormFileType,
} from "./form-file";
import { loadSharp } from "./lazy-modules";
import { checkLibraryDocument, sniffLibraryDocument } from "./library";
import { LIBRARY_DOC_MIMES, type LibraryDocMime } from "./library-client";
import type { FormField } from "./form-schema";

/**
 * Files visitors attach to a form's "File upload" question (docs/FORMS.md "File upload"). Visitors have no Supabase
 * session, so the app's server uses the server key (CLAUDE.md exception), only for a published (active) form whose
 * question takes a file: it makes a one-time upload address in the form's own folder of the private `form-files`
 * bucket (`<account>/<form>/<random>.<ext>`; requests on Vercel stop at 4.5 MB, so the browser sends the file to
 * Storage itself, which holds it to 25 MB and the bucket's types; the question's own limit, 10 MB unless it sets one,
 * is checked when the address is made and again on submit) and a signed upload token (2 hours) the browser keeps
 * as the question's value. When the form is sent and its other answers passed, the server reads each file back and
 * checks its bytes: PDF, Word, Excel or PowerPoint (no macros) are kept as they are, photos are stored again as WebP
 * (at most 2400 px, metadata such as GPS removed) and the original removed; anything else is removed and refused.
 * The jobs tick removes files no response lists after a day (unsent forms, deleted responses). The team downloads
 * them with its own session (storage RLS: the forms module); the MCP endpoint's `get_form_file` gives a 10-minute
 * signed link only after the person's own read of the response (RLS) listed the file.
 */

export const FORM_FILES_BUCKET = "form-files";
const UPLOAD_HOURS = 2;

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const UPLOAD_NAME = new RegExp(`^${UUID}\\.(pdf|docx|xlsx|pptx|jpg|png|webp|gif|heic|heif)$`);
const STORED_NAME = new RegExp(`^${UUID}\\.(pdf|docx|xlsx|pptx|webp)$`);

/** What a file question takes, by extension: documents kept as they are, photos stored again as WebP. Nothing else. */
const DOC_EXT: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const IMAGE_EXT: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", heif: "image/heif" };
const IMAGE_FORMATS = new Set(["jpeg", "png", "webp", "gif", "heif"]);

/** The stored extension and content type of a picked file, from its name; null for anything not on the list. */
export function formUploadKind(fileName: string): { ext: string; contentType: string } | null {
  const ext = /\.([a-z0-9]{1,5})$/i.exec(fileName)?.[1]?.toLowerCase() ?? "";
  if (DOC_EXT[ext]) return { ext, contentType: DOC_EXT[ext] };
  if (IMAGE_EXT[ext]) return { ext: ext === "jpeg" ? "jpg" : ext, contentType: IMAGE_EXT[ext] };
  return null;
}

/**
 * Checks one uploaded file by its bytes and returns what to store: PDF, Word, Excel or PowerPoint (no macros) as they
 * are, photos re-encoded as WebP (at most 2400 px, metadata removed). Throws UserFacingError with what's wrong.
 */
export async function prepareFormFile(input: Buffer, fileName: string, maxBytes: number): Promise<{ data: Buffer; name: string; type: string; ext: string }> {
  const name = cleanName(fileName);
  const mb = Math.round(maxBytes / (1024 * 1024));
  if (input.length === 0) throw new UserFacingError(`"${name}" is empty.`);
  if (input.length > maxBytes) throw new UserFacingError(`"${name}" is over ${mb} MB. Files can be up to ${mb} MB.`);
  const doc = sniffLibraryDocument(input, name);
  if (doc && doc !== "application/vnd.ms-powerpoint") {
    const problem = checkLibraryDocument(input, doc, maxBytes);
    if (problem) throw new UserFacingError(problem);
    const ext = LIBRARY_DOC_MIMES[doc as Exclude<LibraryDocMime, "application/vnd.ms-powerpoint">].ext;
    return { data: input, name: withExt(name, ext), type: doc, ext };
  }
  if (doc) throw new UserFacingError("Old PowerPoint (PPT) files can't be attached. Save it as PPTX or PDF and try again.");
  const sharp = await loadSharp();
  let format: string | undefined;
  try {
    format = (await sharp(input, { limitInputPixels: 50_000_000 }).metadata()).format;
  } catch {
    throw new UserFacingError(`"${name}" isn't a file we can take. ${FORM_FILE_TYPES_HELP}`);
  }
  if (!format || !IMAGE_FORMATS.has(format)) throw new UserFacingError(`"${name}" isn't a file we can take. ${FORM_FILE_TYPES_HELP}`);
  try {
    const data = await sharp(input, { limitInputPixels: 50_000_000, failOn: "error" })
      .rotate() // the camera's orientation, before the metadata is dropped
      .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer();
    return { data, name: withExt(name, "webp"), type: "image/webp", ext: "webp" };
  } catch {
    throw new UserFacingError(`"${name}" couldn't be read. Try another photo.`);
  }
}

function withExt(name: string, ext: string) {
  return `${name.replace(/\.[a-z0-9]{1,5}$/i, "") || "file"}.${ext}`;
}

function tokenKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("form-file-upload").digest();
}
const sign = (body: string) => createHmac("sha256", tokenKey()).update(body).digest("base64url").slice(0, 32);

type UploadClaim = { p: string; q: string; n: string; e: number };

/** The signed token for one upload: its path, the question it's for, the file's name and when it stops working. */
export function formUploadToken(path: string, fieldId: string, name: string, now = Date.now()) {
  const claim: UploadClaim = { p: path, q: fieldId, n: name, e: Math.floor(now / 1000) + UPLOAD_HOURS * 3600 };
  const body = Buffer.from(JSON.stringify(claim)).toString("base64url");
  return `${FORM_UPLOAD_PREFIX}${body}.${sign(body)}`;
}

/** What an upload token says, if it's ours, unexpired and for this form's question; else null. */
export function verifyFormUploadToken(token: unknown, subAccountId: string, formId: string, fieldId: string, now = Date.now()): { path: string; name: string } | null {
  if (!isFormUploadToken(token)) return null;
  const [body, sig, ...rest] = token.slice(FORM_UPLOAD_PREFIX.length).split(".");
  if (!body || !sig || rest.length) return null;
  const expected = sign(body);
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  let claim: UploadClaim;
  try {
    claim = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as UploadClaim;
  } catch {
    return null;
  }
  if (typeof claim.p !== "string" || typeof claim.n !== "string" || claim.q !== fieldId || typeof claim.e !== "number" || claim.e * 1000 < now) return null;
  return ownFormUploadPath(claim.p, subAccountId, formId) ? { path: claim.p, name: claim.n } : null;
}

/** Whether a path is an upload address in this form's folder. */
export function ownFormUploadPath(path: string, subAccountId: string, formId: string) {
  const prefix = `${subAccountId}/${formId}/`;
  return path.startsWith(prefix) && UPLOAD_NAME.test(path.slice(prefix.length));
}

/** Whether a response's file is one stored in its own form's folder (what downloads and signed links accept). */
export function storedFormFilePath(path: string, subAccountId: string, formId: string) {
  const prefix = `${subAccountId}/${formId}/`;
  return path.startsWith(prefix) && STORED_NAME.test(path.slice(prefix.length));
}

export type FormFileStore = {
  put(path: string, data: Buffer, type: string): Promise<void>;
  /** The file's bytes, or null when it's missing or over `maxBytes`. */
  get(path: string, maxBytes: number): Promise<Buffer | null>;
  /** A one-time address the browser PUTs one new file to. */
  uploadUrl(path: string): Promise<string>;
  remove(paths: string[]): Promise<void>;
  /** A signed link to download the file, valid for `seconds`. */
  signedUrl(path: string, seconds: number, downloadName: string): Promise<string>;
};

/** Storage with the server key, used only for form files (see the top of this file). */
export function formFileStore(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): FormFileStore {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  // E2E_FORM_FILES_KEY: the end-to-end tests' fake Storage only (apps/e2e/servers/env.ts); never set in production.
  const key = env.SUPABASE_SECRET_KEY || env.E2E_FORM_FILES_KEY || "";
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  const object = (p: string) => `${base}/storage/v1/object/${FORM_FILES_BUCKET}/${enc(p)}`;
  const headers = () => {
    if (!base || !key) throw new UserFacingError("File uploads aren't set up yet.");
    return { apikey: key, authorization: `Bearer ${key}` };
  };
  return {
    async put(path, data, type) {
      const res = await f(object(path), { method: "POST", headers: { ...headers(), "content-type": type }, body: new Uint8Array(data), signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`Storage upload failed (${res.status})`);
    },
    async get(path, maxBytes) {
      const res = await f(object(path), { headers: headers(), signal: AbortSignal.timeout(30_000) });
      if (res.status === 400 || res.status === 404) return null;
      if (!res.ok) throw new Error(`Storage read failed (${res.status})`);
      if (Number(res.headers.get("content-length") ?? 0) > maxBytes) return null;
      const data = Buffer.from(await res.arrayBuffer());
      return data.length > maxBytes ? null : data;
    },
    async uploadUrl(path) {
      const res = await f(`${base}/storage/v1/object/upload/sign/${FORM_FILES_BUCKET}/${enc(path)}`, {
        method: "POST",
        headers: { ...headers(), "content-type": "application/json" },
        body: "{}",
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Storage upload address failed (${res.status})`);
      const { url } = (await res.json()) as { url?: string };
      if (!url) throw new Error("Storage returned no upload address");
      return `${base}/storage/v1${url}`;
    },
    async remove(paths) {
      if (!paths.length) return;
      const res = await f(`${base}/storage/v1/object/${FORM_FILES_BUCKET}`, {
        method: "DELETE",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ prefixes: paths }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Storage delete failed (${res.status})`);
    },
    async signedUrl(path, seconds, downloadName) {
      const res = await f(`${base}/storage/v1/object/sign/${FORM_FILES_BUCKET}/${enc(path)}`, {
        method: "POST",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ expiresIn: seconds }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Storage sign failed (${res.status})`);
      const { signedURL } = (await res.json()) as { signedURL?: string };
      if (!signedURL) throw new Error("Storage sign returned no link");
      return `${base}/storage/v1${signedURL}&download=${encodeURIComponent(downloadName)}`;
    },
  };
}

/** Removes files; failures are logged (the jobs tick sweeps them later). */
export async function removeFormFiles(paths: string[], store: FormFileStore) {
  if (!paths.length) return;
  try {
    await store.remove(paths);
  } catch (error) {
    console.error("form file delete failed", error);
  }
}

type UploadForm = { id: string; subAccountId: string; status: string; fields: FormField[] };

/**
 * A one-time upload address for a file a visitor picked for a form's "File upload" question (withAnon read of the
 * published form first). Returns the address, the content type to send and the token the browser keeps as the value.
 */
export async function startFormUpload(
  form: UploadForm | null,
  fieldId: string,
  fileName: string,
  size: number,
  store: FormFileStore,
  now = Date.now(),
): Promise<{ url: string; contentType: string; token: string }> {
  if (!form || form.status !== "active") throw new UserFacingError("This form isn't accepting responses right now.");
  const field = form.fields.find((f) => f.id === fieldId && f.kind === "file");
  if (!field) throw new UserFacingError("This question doesn't take files.");
  const name = cleanName(fileName);
  const kind = formUploadKind(name);
  if (!kind) throw new UserFacingError(`"${name}" can't be attached. ${FORM_FILE_TYPES_HELP}`);
  const type = formFileTypeOfName(name);
  if (!type || !formFileTypes(field).includes(type)) throw new UserFacingError(`"${name}" can't be attached here. This question takes ${formFileTypesText(field)}.`);
  if (!Number.isFinite(size) || size <= 0) throw new UserFacingError(`"${name}" is empty.`);
  const mb = formFileMaxMb(field);
  if (size > Math.min(formFileMaxBytes(field), FORM_FILE_MAX_BYTES)) throw new UserFacingError(`"${name}" is over ${mb} MB. Files can be up to ${mb} MB.`);
  const path = `${form.subAccountId}/${form.id}/${randomUUID()}.${kind.ext}`;
  const url = await store.uploadUrl(path);
  return { url, contentType: kind.contentType, token: formUploadToken(path, fieldId, name, now) };
}

/** One uploaded file named by a submitted token, with its question's limits. */
export type FormUpload = { fieldId: string; path: string; name: string; maxBytes: number; types: FormFileType[] };

/**
 * On submit, after the other answers passed: reads back each file the visitor uploaded and checks its bytes (see the
 * top of this file). All files are checked before anything is stored again, so a refused file never loses another
 * one's upload. Returns the stored file for each upload's path, or field errors ({ [fieldId]: message }) when a file
 * is missing or refused (refused files are removed).
 */
export async function finishFormUploads(
  uploads: FormUpload[],
  subAccountId: string,
  formId: string,
  store: FormFileStore,
): Promise<{ files: Map<string, FormFileAnswer>; errors: Record<string, string> }> {
  const errors: Record<string, string> = {};
  const ready: { path: string; size: number; prepared: Awaited<ReturnType<typeof prepareFormFile>> }[] = [];
  for (const u of uploads) {
    const fieldId = u.fieldId;
    if (!ownFormUploadPath(u.path, subAccountId, formId)) {
      errors[fieldId] = "That upload didn't work. Please attach the file again.";
      continue;
    }
    const max = Math.min(u.maxBytes, FORM_FILE_MAX_BYTES);
    const data = await store.get(u.path, max);
    if (!data) {
      errors[fieldId] = `The file didn't arrive, or it's over ${Math.round(max / (1024 * 1024))} MB. Please attach it again.`;
      await removeFormFiles([u.path], store);
      continue;
    }
    try {
      const prepared = await prepareFormFile(data, u.name, max);
      const ext = u.path.slice(u.path.lastIndexOf(".") + 1);
      if (prepared.type !== "image/webp" && prepared.ext !== ext) throw new UserFacingError(`"${prepared.name}" isn't the kind of file its name says. Please attach it again.`);
      const type = formFileTypeOfMime(prepared.type);
      if (!type || !u.types.includes(type)) throw new UserFacingError(`"${prepared.name}" can't be attached here. Please attach another file.`);
      ready.push({ path: u.path, size: data.length, prepared });
    } catch (error) {
      if (!(error instanceof UserFacingError)) throw error;
      errors[fieldId] = error.message;
      await removeFormFiles([u.path], store);
    }
  }
  if (Object.keys(errors).length) return { files: new Map(), errors };
  const files = new Map<string, FormFileAnswer>();
  for (const r of ready) {
    if (r.prepared.type !== "image/webp") {
      files.set(r.path, { path: r.path, name: r.prepared.name, size: r.size, type: r.prepared.type });
      continue;
    }
    // A photo: stored again as the re-encoded WebP, and the upload removed.
    const webp = `${subAccountId}/${formId}/${randomUUID()}.webp`;
    await store.put(webp, r.prepared.data, "image/webp");
    await removeFormFiles([r.path], store);
    files.set(r.path, { path: webp, name: r.prepared.name, size: r.prepared.data.length, type: "image/webp" });
  }
  return { files, errors };
}

function cleanName(fileName: string) {
  // eslint-disable-next-line no-control-regex
  const base = (fileName.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f]/g, "").trim();
  return (base || "file").slice(0, 180);
}
