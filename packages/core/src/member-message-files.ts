import { randomUUID } from "node:crypto";
import { UserFacingError } from "./errors";
import { loadSharp } from "./lazy-modules";
import { checkLibraryDocument, sniffLibraryDocument } from "./library";

/**
 * Files on Messages (docs/COMMUNITY.md "Messages: files"). Portal members have no Supabase session, so the app's server
 * uses the server key (CLAUDE.md exception), only after the signed student session was checked: it makes one-time upload
 * addresses in the member's own folder of the private `member-messages` bucket (`<account>/<contact>/<random>.<ext>`;
 * requests on Vercel stop at 4.5 MB, so the browser sends the file to Storage itself, which holds it to 25 MB and the
 * bucket's types). When the message is sent, the server reads each file back and checks its bytes: photos (10 MB) are
 * re-encoded as WebP (at most 2400 px, metadata such as GPS removed; GIFs are kept as they are), documents (PDF, Word,
 * Excel, PowerPoint without macros) and audio (voice notes and audio files, 25 MB) are kept after their bytes match;
 * anything else is removed and refused. A file is removed again if the message is refused or later deleted, and the
 * jobs tick sweeps any no message lists after a day. Members open them only through the portal: a 5-minute signed link
 * after app.student_message_file found the file in a thread they're in. The team can't read them.
 */

export const MESSAGES_BUCKET = "member-messages";
export const MESSAGE_IMAGE_MAX_BYTES = 10 * 1024 * 1024;
export const MESSAGE_FILE_MAX_BYTES = 25 * 1024 * 1024;
export const MESSAGE_VOICE_MAX_MS = 5 * 60 * 1000;
export const MESSAGE_FILES_MAX = 10;

export type MessageFileKind = "image" | "file" | "voice";
/** A checked file, as a message stores it. */
export type MemberMessageAttachment = { key: string; name: string; mime: string; size: number; kind: MessageFileKind; width?: number | null; height?: number | null; duration_ms?: number | null };

const IMAGE_EXT: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", heic: "image/heic", heif: "image/heif", avif: "image/avif" };
const DOC_EXT: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const AUDIO_EXT: Record<string, string> = { mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", wav: "audio/wav", weba: "audio/webm", webm: "audio/webm" };
const TYPES_HELP = "Send a photo (JPG, PNG, WebP, GIF or HEIC), a PDF, Word, Excel or PowerPoint file, or an audio file.";

/** What a chosen file will be uploaded as: its stored extension, content type and kind; null when it can't be sent. */
export function messageUploadKind(fileName: string, browserType: string, voice = false): { ext: string; contentType: string; kind: MessageFileKind } | null {
  if (voice) {
    // A recording from the browser: webm (Chrome, Firefox) or mp4 (Safari).
    if (/^audio\/mp4|^audio\/aac|^video\/mp4/.test(browserType)) return { ext: "m4a", contentType: "audio/mp4", kind: "voice" };
    if (/^audio\/ogg/.test(browserType)) return { ext: "ogg", contentType: "audio/ogg", kind: "voice" };
    return { ext: "webm", contentType: "audio/webm", kind: "voice" };
  }
  const ext = /\.([a-z0-9]{1,5})$/i.exec(fileName)?.[1]?.toLowerCase() ?? "";
  if (IMAGE_EXT[ext]) return { ext: ext === "jpeg" ? "jpg" : ext, contentType: IMAGE_EXT[ext], kind: "image" };
  if (DOC_EXT[ext]) return { ext, contentType: DOC_EXT[ext], kind: "file" };
  if (AUDIO_EXT[ext]) return { ext: ext === "oga" || ext === "opus" ? "ogg" : ext === "weba" ? "webm" : ext, contentType: AUDIO_EXT[ext], kind: "file" };
  return null;
}

/** The most a file of this kind may be. */
export const messageMaxBytes = (kind: MessageFileKind) => (kind === "image" ? MESSAGE_IMAGE_MAX_BYTES : MESSAGE_FILE_MAX_BYTES);

const UPLOAD_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(jpg|png|webp|gif|heic|heif|avif|pdf|docx|xlsx|pptx|mp3|m4a|aac|ogg|wav|webm)$/;

/** Whether a path is one of this member's upload addresses (the browser only sends back what it was given). */
export function ownMessagePath(path: string, subAccountId: string, contactId: string) {
  const prefix = `${subAccountId}/${contactId}/`;
  return path.startsWith(prefix) && UPLOAD_NAME.test(path.slice(prefix.length));
}

/** Where a new file goes in the bucket. */
export const messageFilePath = (subAccountId: string, contactId: string, ext: string) => `${subAccountId}/${contactId}/${randomUUID()}.${ext}`;

/** A file name safe to show and to download as: no folders or control characters, at most 180 characters. */
export function cleanMessageFileName(fileName: string) {
  // eslint-disable-next-line no-control-regex
  const base = (fileName.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f\u007f<>"]/g, "").trim();
  return (base || "file").slice(0, 180);
}

const withExt = (name: string, ext: string) => `${name.replace(/\.[a-z0-9]{1,5}$/i, "") || "file"}.${ext}`;

/** The audio type its bytes say, or null. */
export function sniffAudio(b: Uint8Array): string | null {
  const s = (from: number, n: number) => String.fromCharCode(...b.subarray(from, from + n));
  if (b.length < 12) return null;
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return "audio/webm";
  if (s(0, 4) === "OggS") return "audio/ogg";
  if (s(4, 4) === "ftyp") return "audio/mp4";
  if (s(0, 4) === "RIFF" && s(8, 4) === "WAVE") return "audio/wav";
  if (s(0, 3) === "ID3" || (b[0] === 0xff && (b[1]! & 0xe0) === 0xe0 && (b[1]! & 0x06) !== 0)) return "audio/mpeg";
  if (b[0] === 0xff && (b[1]! & 0xf6) === 0xf0) return "audio/aac";
  return null;
}

/**
 * Checks one uploaded file by its bytes and returns what to store (photos re-encoded as WebP). Throws UserFacingError
 * with what's wrong.
 */
export async function prepareMessageFile(
  input: Buffer,
  fileName: string,
  kind: MessageFileKind,
): Promise<{ data: Buffer; name: string; mime: string; ext: string; kind: MessageFileKind; width: number | null; height: number | null }> {
  const name = cleanMessageFileName(fileName);
  if (input.length === 0) throw new UserFacingError(`"${name}" is empty.`);
  if (kind === "voice") {
    const mime = sniffAudio(input);
    if (!mime) throw new UserFacingError("That voice message couldn't be read. Please record it again.");
    const ext = mime === "audio/webm" ? "webm" : mime === "audio/ogg" ? "ogg" : mime === "audio/mp4" ? "m4a" : mime === "audio/wav" ? "wav" : mime === "audio/aac" ? "aac" : "mp3";
    return { data: input, name: `Voice message.${ext}`, mime, ext, kind, width: null, height: null };
  }
  const doc = sniffLibraryDocument(input, name);
  if (doc && doc !== "application/vnd.ms-powerpoint") {
    const problem = checkLibraryDocument(input, doc, MESSAGE_FILE_MAX_BYTES);
    if (problem) throw new UserFacingError(problem);
    const ext = Object.entries(DOC_EXT).find(([, m]) => m === doc)![0];
    return { data: input, name: withExt(name, ext), mime: doc, ext, kind: "file", width: null, height: null };
  }
  if (doc) throw new UserFacingError("Old PowerPoint (PPT) files can't be sent. Save it as PPTX or PDF and try again.");
  const audio = sniffAudio(input);
  if (audio) {
    if (input.length > MESSAGE_FILE_MAX_BYTES) throw new UserFacingError(`"${name}" is over 25 MB.`);
    const ext = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1]?.toLowerCase() ?? "mp3";
    return { data: input, name, mime: audio, ext, kind: "file", width: null, height: null };
  }
  if (input.length > MESSAGE_IMAGE_MAX_BYTES) throw new UserFacingError(`"${name}" is over 10 MB. Photos can be up to 10 MB.`);
  const sharp = await loadSharp();
  let meta: { format?: string; width?: number; height?: number; pages?: number };
  try {
    meta = await sharp(input, { limitInputPixels: 50_000_000 }).metadata();
  } catch {
    throw new UserFacingError(`"${name}" isn't a file we can send. ${TYPES_HELP}`);
  }
  if (!meta.format || !["jpeg", "png", "webp", "gif", "heif", "avif"].includes(meta.format)) throw new UserFacingError(`"${name}" isn't a file we can send. ${TYPES_HELP}`);
  // GIFs are kept as they are, so they still move.
  if (meta.format === "gif") return { data: input, name: withExt(name, "gif"), mime: "image/gif", ext: "gif", kind: "image", width: meta.width ?? null, height: meta.height ?? null };
  try {
    const { data, info } = await sharp(input, { limitInputPixels: 50_000_000, failOn: "error" })
      .rotate() // the camera's orientation, before the metadata is dropped
      .resize({ width: 2400, height: 2400, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 82 })
      .toBuffer({ resolveWithObject: true });
    return { data, name: withExt(name, "webp"), mime: "image/webp", ext: "webp", kind: "image", width: info.width, height: info.height };
  } catch {
    throw new UserFacingError(`"${name}" couldn't be read. Try another photo.`);
  }
}

export type MessageFileStore = {
  put(path: string, data: Buffer, type: string): Promise<void>;
  /** The file's bytes, or null when it's missing or over `maxBytes`. */
  get(path: string, maxBytes: number): Promise<Buffer | null>;
  /** A one-time address the browser PUTs one new file to. */
  uploadUrl(path: string): Promise<string>;
  remove(paths: string[]): Promise<void>;
  /** A signed link to the file, valid for `seconds`; with `downloadName` it downloads, else it opens in the browser. */
  signedUrl(path: string, seconds: number, downloadName?: string): Promise<string>;
};

/** Storage with the server key, used only for Messages' files (see the top of this file). */
export function messageFileStore(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): MessageFileStore {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  // E2E_FORM_FILES_KEY: the end-to-end tests' fake Storage only (apps/e2e/servers/env.ts); never set in production.
  const key = env.SUPABASE_SECRET_KEY || env.E2E_FORM_FILES_KEY || "";
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  const headers = () => {
    if (!base || !key) throw new UserFacingError("Sending files isn't set up yet. Send a text message for now.");
    return { apikey: key, authorization: `Bearer ${key}` };
  };
  const object = (p: string) => `${base}/storage/v1/object/${MESSAGES_BUCKET}/${enc(p)}`;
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
      const res = await f(`${base}/storage/v1/object/upload/sign/${MESSAGES_BUCKET}/${enc(path)}`, {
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
      const res = await f(`${base}/storage/v1/object/${MESSAGES_BUCKET}`, {
        method: "DELETE",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ prefixes: paths }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Storage delete failed (${res.status})`);
    },
    async signedUrl(path, seconds, downloadName) {
      const res = await f(`${base}/storage/v1/object/sign/${MESSAGES_BUCKET}/${enc(path)}`, {
        method: "POST",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ expiresIn: seconds }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Storage sign failed (${res.status})`);
      const { signedURL } = (await res.json()) as { signedURL?: string };
      if (!signedURL) throw new Error("Storage sign returned no link");
      return `${base}/storage/v1${signedURL}${downloadName ? `&download=${encodeURIComponent(downloadName)}` : ""}`;
    },
  };
}

/** Removes files (a refused message, a deleted one, a replaced group photo); failures are logged and swept later. */
export async function removeMessageFiles(paths: string[], store: MessageFileStore = messageFileStore()) {
  if (!paths.length) return;
  try {
    await store.remove(paths);
  } catch (error) {
    console.error("message file delete failed", error);
  }
}

/**
 * Reads back a file the browser uploaded to one of this member's addresses and checks it (see the top of this file).
 * Returns the attachment to record, or throws UserFacingError after removing it.
 */
export async function finishMessageUpload(
  store: MessageFileStore,
  subAccountId: string,
  contactId: string,
  upload: { path: string; name: string; kind: MessageFileKind; durationMs?: number | null },
): Promise<MemberMessageAttachment> {
  if (!ownMessagePath(upload.path, subAccountId, contactId)) throw new UserFacingError("That upload didn't work. Please attach the file again.");
  const kind: MessageFileKind = upload.kind === "voice" ? "voice" : upload.kind === "image" ? "image" : "file";
  const data = await store.get(upload.path, MESSAGE_FILE_MAX_BYTES);
  if (!data) {
    await removeMessageFiles([upload.path], store);
    throw new UserFacingError("A file didn't arrive, or it's too big. Please attach it again.");
  }
  let ready: Awaited<ReturnType<typeof prepareMessageFile>>;
  try {
    ready = await prepareMessageFile(data, upload.name, kind);
  } catch (error) {
    await removeMessageFiles([upload.path], store);
    throw error;
  }
  const duration = kind === "voice" ? Math.max(0, Math.min(MESSAGE_VOICE_MAX_MS, Math.round(Number(upload.durationMs) || 0))) || null : null;
  const base = { name: ready.name, mime: ready.mime, kind: ready.kind, width: ready.width, height: ready.height, duration_ms: duration };
  if (ready.mime !== "image/webp") {
    // Kept as uploaded (a document, audio, a voice note or a GIF), when the bytes are what its name said.
    const ext = upload.path.slice(upload.path.lastIndexOf(".") + 1);
    if (ready.kind === "file" && DOC_EXT[ready.ext] && ready.ext !== ext) {
      await removeMessageFiles([upload.path], store);
      throw new UserFacingError(`"${ready.name}" isn't the kind of file its name says. Please attach it again.`);
    }
    return { key: upload.path, size: data.length, ...base };
  }
  // A photo: stored again as the re-encoded WebP, and the upload removed.
  const webp = messageFilePath(subAccountId, contactId, "webp");
  try {
    await store.put(webp, ready.data, "image/webp");
  } finally {
    await removeMessageFiles([upload.path], store);
  }
  return { key: webp, size: ready.data.length, ...base };
}
