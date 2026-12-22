import { mediaAssets, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { dimensions, MEDIA_BUCKET, mediaPublicUrl } from "./ai-gen/images";
import { UserFacingError } from "./errors";
import { MEDIA_MAX_BYTES, MEDIA_VIDEO_MAX_BYTES } from "./media";
import { MEDIA_FOLDERS } from "./media-client";
import { checkWebhookUrl, type Lookup } from "./webhook-out";
import { libraryStorage, mediaFileUrl, type FileStorage } from "./file-storage";
import { r2Client, r2Config, r2PublicUrl, type R2Kind } from "./r2";

/**
 * Adding files to a client account's media library from a link or a base64 file, for the MCP endpoint
 * (docs/MCP-TOOLS.md "Media"). MCP requests have no Supabase session, so the app's server stores the file
 * with the server key (CLAUDE.md exception) only after `app.media_can` (the media bucket's insert policy)
 * passed for the person: images (PNG, JPEG, WebP, GIF, up to 15 MB) and videos (MP4, MOV, up to 50 MB),
 * checked by their bytes, under `media/<account>/<folder>/`. The library row is then added as the person
 * (RLS), and the file is removed again if that is refused. Links must be public https addresses (redirects
 * are followed and checked again; private and internal addresses are refused).
 */

export const MEDIA_IMPORT_MAX_FILES = 20;
const MAX_REDIRECTS = 5;

type Kind = { mime: "image/png" | "image/jpeg" | "image/webp" | "image/gif" | "video/mp4" | "video/quicktime"; ext: string; video: boolean };

/** What the file is, from its first bytes (the name and the server's content type aren't trusted). */
export function sniffMedia(data: Buffer): Kind | null {
  if (data.length < 12) return null;
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png", video: false };
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { mime: "image/jpeg", ext: "jpg", video: false };
  if (data.subarray(0, 6).toString("latin1") === "GIF87a" || data.subarray(0, 6).toString("latin1") === "GIF89a") return { mime: "image/gif", ext: "gif", video: false };
  if (data.subarray(0, 4).toString("latin1") === "RIFF" && data.subarray(8, 12).toString("latin1") === "WEBP") return { mime: "image/webp", ext: "webp", video: false };
  if (data.subarray(4, 8).toString("latin1") === "ftyp") {
    const brand = data.subarray(8, 12).toString("latin1");
    // iPhone photos and other pictures use the same container as MP4.
    if (/^(hei[cxms]|hev[cxms]|mif1|msf1|avif|avis|crx )$/.test(brand)) return null;
    return brand === "qt  " ? { mime: "video/quicktime", ext: "mov", video: true } : { mime: "video/mp4", ext: "mp4", video: true };
  }
  return null;
}

/** Google Drive and Dropbox share links → their direct download address; anything else unchanged. */
export function directDownloadUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    throw new UserFacingError("That isn't a valid link.");
  }
  const host = url.hostname.toLowerCase();
  if (host === "drive.google.com" || host === "docs.google.com") {
    // A Google Docs document: its Word export (docs import; for media it's then refused as not an image).
    const doc = host === "docs.google.com" ? /^\/document\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(url.pathname)?.[1] : undefined;
    if (doc) return `https://docs.google.com/document/d/${doc}/export?format=docx`;
    const id = /\/file\/d\/([\w-]{10,})/.exec(url.pathname)?.[1] ?? url.searchParams.get("id");
    if (!id || !/^[\w-]{10,}$/.test(id)) throw new UserFacingError("Use a Google Drive file link (Share → Copy link), not a folder.");
    return `https://drive.usercontent.google.com/download?id=${id}&export=download&confirm=t`;
  }
  if (host === "www.dropbox.com" || host === "dropbox.com") {
    url.searchParams.set("dl", "1");
    return url.toString();
  }
  return url.toString();
}

const fileNameFrom = (res: Response, url: URL) => {
  const cd = res.headers.get("content-disposition") ?? "";
  const named = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1] ?? /filename="?([^";]+)"?/i.exec(cd)?.[1];
  const raw = named ? decodeURIComponent(named) : decodeURIComponent(url.pathname.split("/").pop() ?? "");
  return raw.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 200);
};

export type PublicFile = { name: string; mime: string; size: number | null; body: AsyncIterable<Uint8Array>; cancel: () => void };

/** Opens a public file to read as it comes, whatever its size, following and re-checking redirects. */
export async function openPublicFile(raw: string, deps: { fetch?: typeof fetch; lookup?: Lookup } = {}): Promise<PublicFile> {
  const f = deps.fetch ?? fetch;
  let url = directDownloadUrl(raw);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const problem = await checkWebhookUrl(url, deps.lookup);
    if (problem) throw new UserFacingError(`${problem}: ${new URL(url).hostname}`);
    let res: Response;
    // The minute is for the answer to start; a big file may take longer to arrive.
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), 60_000);
    try {
      res = await f(url, { redirect: "manual", signal: stop.signal, headers: { accept: "image/*,video/*,*/*;q=0.5" } });
    } catch {
      throw new UserFacingError(`Couldn't download from ${new URL(url).hostname}.`);
    } finally {
      clearTimeout(timer);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location")!, url).toString();
      continue;
    }
    if (!res.ok) throw new UserFacingError(`${new URL(url).hostname} answered ${res.status}. Is the file shared publicly?`);
    if (/text\/html/i.test(res.headers.get("content-type") ?? "") && !/^attachment/i.test(res.headers.get("content-disposition") ?? "")) {
      stop.abort();
      throw new UserFacingError(/google/.test(url) ? "Google Drive returned a page, not the file: share it as \"Anyone with the link\"." : "That link opens a web page, not a file.");
    }
    const declared = Number(res.headers.get("content-length") ?? 0);
    return {
      name: fileNameFrom(res, new URL(url)),
      mime: res.headers.get("content-type") ?? "",
      // A compressed answer's length isn't the file's.
      size: declared > 0 && !res.headers.get("content-encoding") ? declared : null,
      body: readBody(res),
      cancel: () => stop.abort(),
    };
  }
  throw new UserFacingError("That link redirects too many times.");
}

async function* readBody(res: Response): AsyncGenerator<Uint8Array> {
  const reader = res.body?.getReader();
  if (!reader) return;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
}

/** Downloads a public file into memory (at most 50 MB); openPublicFile reads bigger ones as they come. */
export async function downloadPublicFile(raw: string, deps: { fetch?: typeof fetch; lookup?: Lookup } = {}): Promise<{ data: Buffer; name: string }> {
  const file = await openPublicFile(raw, deps);
  const tooBig = () => new UserFacingError("That file is over 50 MB.");
  if ((file.size ?? 0) > MEDIA_VIDEO_MAX_BYTES) {
    file.cancel();
    throw tooBig();
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const part of file.body) {
    size += part.length;
    if (size > MEDIA_VIDEO_MAX_BYTES) throw tooBig();
    chunks.push(Buffer.from(part));
  }
  return { data: Buffer.concat(chunks), name: file.name };
}

/** A base64 file, with or without a data: prefix. */
export function decodeBase64File(input: string): Buffer {
  const b64 = input.trim().replace(/^data:[^;,]*;base64,/, "").replace(/\s+/g, "");
  if (!b64 || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(b64)) throw new UserFacingError("That isn't valid base64.");
  if ((b64.length * 3) / 4 > MEDIA_VIDEO_MAX_BYTES + 3) throw new UserFacingError("That file is over 50 MB.");
  return Buffer.from(b64, "base64");
}

/** Checks the bytes are an image or video the library takes; returns its type, size and dimensions. */
export async function checkMediaFile(data: Buffer) {
  const kind = sniffMedia(data);
  if (!kind) throw new UserFacingError("Only PNG, JPEG, WebP and GIF images and MP4 or MOV videos can be added.");
  if (!kind.video && data.length > MEDIA_MAX_BYTES) throw new UserFacingError("Images can be up to 15 MB.");
  if (kind.video && data.length > MEDIA_VIDEO_MAX_BYTES) throw new UserFacingError("Videos can be up to 50 MB.");
  const size = kind.video ? null : await dimensions(data).catch(() => null);
  if (!kind.video && !size?.width) throw new UserFacingError("That file isn't a readable image.");
  return { ...kind, width: size?.width ?? null, height: size?.height ?? null };
}

/** The file's place in the library: by its content, so the same file added twice is one file. */
export function mediaImportPath(subAccountId: string, folder: string, data: Buffer, ext: string) {
  const safe = (MEDIA_FOLDERS as readonly string[]).includes(folder) ? folder : "other";
  return `${subAccountId}/${safe}/${createHash("sha256").update(data).digest("hex").slice(0, 40)}.${ext}`;
}

/** The person may add files to this account's Library (the media and library buckets' insert policies); runs as them. */
export async function canAddMedia(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.library_can(${subAccountId}::uuid) as ok`);
  return row?.ok === true;
}

export async function findMediaByPath(tx: UserTx, subAccountId: string, path: string) {
  const [row] = await tx.select({ id: mediaAssets.id, name: mediaAssets.name, storage: mediaAssets.storage, deletedAt: mediaAssets.deletedAt }).from(mediaAssets).where(and(eq(mediaAssets.subAccountId, subAccountId), eq(mediaAssets.path, path)));
  return row ?? null;
}

export type MediaImportStore = {
  put(path: string, data: Buffer, mime: string): Promise<void>;
  remove(path: string): Promise<void>;
  publicUrl(path: string): string;
  /** A short-lived link (private "library" bucket); made only after the person's own read of the row passed RLS. */
  signedUrl(path: string, seconds: number, download?: string): Promise<string>;
};

/**
 * Storage with the server key, used only for MCP imports after canAddMedia (see the top of this file). `bucket`:
 * "media" (public images and videos) or "library" (private documents).
 */
export function mediaImportStore(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch, bucket: string = MEDIA_BUCKET): MediaImportStore {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY ?? "";
  const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
  const headers = () => {
    if (!base || !key) throw new UserFacingError("Uploads through MCP aren't set up on this server yet.");
    return { apikey: key, authorization: `Bearer ${key}` };
  };
  return {
    async put(path, data, mime) {
      const res = await f(`${base}/storage/v1/object/${bucket}/${enc(path)}`, {
        method: "POST",
        // Same path = same bytes (named by content), so writing it again is harmless.
        headers: { ...headers(), "content-type": mime, "cache-control": "max-age=31536000", "x-upsert": "true" },
        body: new Uint8Array(data),
        signal: AbortSignal.timeout(120_000),
      });
      if (!res.ok) throw new Error(`Storage upload failed (${res.status})`);
    },
    async remove(path) {
      await f(`${base}/storage/v1/object/${bucket}`, { method: "DELETE", headers: { ...headers(), "content-type": "application/json" }, body: JSON.stringify({ prefixes: [path] }), signal: AbortSignal.timeout(30_000) });
    },
    publicUrl: (path) => mediaPublicUrl(path, base),
    async signedUrl(path, seconds, download) {
      const res = await f(`${base}/storage/v1/object/sign/${bucket}/${enc(path)}`, {
        method: "POST",
        headers: { ...headers(), "content-type": "application/json" },
        body: JSON.stringify({ expiresIn: seconds }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`Storage sign failed (${res.status})`);
      const { signedURL } = (await res.json()) as { signedURL: string };
      return `${base}/storage/v1${signedURL}${download ? `&download=${encodeURIComponent(download)}` : ""}`;
    },
  };
}

/**
 * The server's store for one bucket ("media": public images and videos; "library": private documents), in Supabase
 * Storage (the server key) or R2. Used only after the person's own checks (MCP imports, signed links after an RLS read).
 */
export function fileStore(kind: R2Kind, storage: FileStorage = libraryStorage(), env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): MediaImportStore & { storage: FileStorage } {
  const cfg = storage === "r2" ? r2Config(env) : null;
  if (!cfg) return { ...mediaImportStore(env, f, kind === "library" ? "library" : "media"), storage: "supabase" };
  const r2 = r2Client(cfg, f);
  return {
    storage: "r2",
    put: (path, data, mime) => r2.put(kind, path, new Uint8Array(data), mime),
    remove: (path) => r2.remove(kind, [path]),
    publicUrl: (path) => r2PublicUrl(cfg.publicUrl, path),
    signedUrl: (path, seconds, download) => r2.presignGet(kind, path, seconds, download),
  };
}

/** Where a store keeps files ("supabase" for stores without the mark, such as tests' fakes). */
export const storeStorage = (s: MediaImportStore): FileStorage => ((s as { storage?: FileStorage }).storage === "r2" ? "r2" : "supabase");

/** A file's public address when it may be in another store than `s` (a file added before R2 was set up). */
export function storedFileUrl(s: MediaImportStore, file: { path: string; storage?: string | null }): string {
  return (file.storage === "r2" ? "r2" : "supabase") === storeStorage(s) ? s.publicUrl(file.path) : mediaFileUrl(file);
}
