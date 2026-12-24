/**
 * Public links to private Library documents (docs/ONBOARDING-REVAMP.md §4 "Public links"): /files/<token>, off until
 * someone who may add files to the account's Library turns it on for that one file, as them (row-level security). The
 * token (122 random bits) belongs to the file, so it's the same after turning the link off and on, and after the file
 * is replaced with a newer version. Images and videos are public already (their short link, library-short-links.ts).
 *
 * The public route asks app.library_public_file (signed out) on every visit, so a link that's off, or whose file is
 * archived, stops at once. PDFs and recordings come through the app with nothing cached; anything a browser wouldn't
 * open in place only downloads, from storage (never from the app's address), as do big files.
 */
import { mediaAssets, mediaShortLinks, type UserTx } from "@asr/db";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { UserFacingError } from "./errors";
import { opensInline, storedContentType, withExtension } from "./file-types";
import { mediaFileUrl, type FileStorage } from "./file-storage";
import type { LibraryFile } from "./library-client";
import { libraryShortCode, SHORT_CODE, SHORT_LINK_SIGNED_SECONDS, type ShortLinkFile } from "./library-short-links";
import { canAddMedia, fileStore } from "./media-import";
import { contentDisposition } from "./r2";

/** A public link's token as the route accepts it (the database checks the same). */
export const PUBLIC_FILE_TOKEN = /^[0-9a-f]{32}$/;
export const publicFilePath = (token: string) => `/files/${token}`;

/** `path`: the link's address after the domain (null: never turned on). `enabled`: whether it opens now. */
export type FilePublicLink = { fileId: string; name: string; mime: string; archived: boolean; enabled: boolean; path: string | null };

const NOT_HERE = "That file isn't in this Library.";
const ALREADY_PUBLIC = "Images and videos already have a public address: use Copy link.";

async function document(tx: UserTx, subAccountId: string, fileId: string) {
  const [file] = await tx
    .select({ id: mediaAssets.id, agencyId: mediaAssets.agencyId, name: mediaAssets.name, mime: mediaAssets.mime, bucket: mediaAssets.bucket, deletedAt: mediaAssets.deletedAt })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.id, fileId), eq(mediaAssets.subAccountId, subAccountId)))
    .limit(1);
  if (!file) throw new UserFacingError(NOT_HERE);
  return file;
}

async function linkOf(tx: UserTx, subAccountId: string, fileId: string) {
  const [row] = await tx
    .select({ token: mediaShortLinks.token, enabled: mediaShortLinks.enabled })
    .from(mediaShortLinks)
    .where(and(eq(mediaShortLinks.mediaAssetId, fileId), eq(mediaShortLinks.subAccountId, subAccountId)))
    .limit(1);
  return row ?? null;
}

/** Whether a document's public link is on, and its address. Runs as the person. */
export async function getFilePublicLink(tx: UserTx, subAccountId: string, fileId: string): Promise<FilePublicLink> {
  const file = await document(tx, subAccountId, fileId);
  if (file.bucket !== "library") throw new UserFacingError(ALREADY_PUBLIC);
  const link = await linkOf(tx, subAccountId, fileId);
  const archived = !!file.deletedAt;
  return { fileId, name: file.name, mime: file.mime, archived, enabled: !!link?.enabled && !archived, path: link ? publicFilePath(link.token) : null };
}

/** Turns a document's public link on (made the first time) or off, for people who may add files to this Library. */
export async function setFilePublicLink(tx: UserTx, scope: { subAccountId: string; userId: string }, fileId: string, on: boolean): Promise<FilePublicLink> {
  const { subAccountId, userId } = scope;
  const file = await document(tx, subAccountId, fileId);
  if (file.bucket !== "library") throw new UserFacingError(ALREADY_PUBLIC);
  if (!(await canAddMedia(tx, subAccountId))) throw new UserFacingError("You can't change files in this Library.");
  if (on && file.deletedAt) throw new UserFacingError("This file is archived. Restore it first.");
  if (on) await tx.insert(mediaShortLinks).values({ mediaAssetId: file.id, agencyId: file.agencyId, subAccountId, createdBy: userId }).onConflictDoNothing();
  await tx
    .update(mediaShortLinks)
    .set({ enabled: on })
    .where(and(eq(mediaShortLinks.mediaAssetId, fileId), eq(mediaShortLinks.subAccountId, subAccountId), eq(mediaShortLinks.enabled, !on)));
  const now = await getFilePublicLink(tx, subAccountId, fileId);
  if (now.enabled !== on) throw new UserFacingError("Couldn't change this file's public link. Please try again.");
  return now;
}

/**
 * A link anyone can open for a file picked in a message, email, automation or page: a document's public link, turned on
 * if it was off (`turnedOn`), or an image's or video's short link. Runs as the person.
 */
export async function shareableFileLink(tx: UserTx, scope: { subAccountId: string; userId: string }, fileId: string): Promise<{ path: string; name: string; turnedOn: boolean }> {
  const file = await document(tx, scope.subAccountId, fileId);
  if (file.deletedAt) throw new UserFacingError("This file is archived. Restore it first.");
  if (file.bucket !== "library") {
    const code = await libraryShortCode(tx, scope.subAccountId, fileId, scope.userId);
    if (!code) throw new UserFacingError(NOT_HERE);
    return { path: `/f/${code}`, name: file.name, turnedOn: false };
  }
  const before = await getFilePublicLink(tx, scope.subAccountId, fileId);
  const link = before.enabled ? before : await setFilePublicLink(tx, scope, fileId, true);
  return { path: link.path!, name: file.name, turnedOn: !before.enabled };
}

/** Marks the documents among `files` whose public link is on (`publicLink`). */
export async function withPublicLinks(tx: UserTx, subAccountId: string, files: LibraryFile[]): Promise<LibraryFile[]> {
  const ids = files.filter((f) => f.bucket === "library" && !f.archived).map((f) => f.id);
  if (!ids.length) return files;
  const rows = await tx
    .select({ id: mediaShortLinks.mediaAssetId })
    .from(mediaShortLinks)
    .innerJoin(mediaAssets, eq(mediaAssets.id, mediaShortLinks.mediaAssetId))
    .where(and(eq(mediaShortLinks.subAccountId, subAccountId), inArray(mediaShortLinks.mediaAssetId, ids), eq(mediaShortLinks.enabled, true), isNull(mediaAssets.deletedAt)));
  const on = new Set(rows.map((r) => r.id));
  return on.size ? files.map((f) => (on.has(f.id) ? { ...f, publicLink: true } : f)) : files;
}

// ── Opening a link (signed out) ──────────────────────────────────────────────────────────────────────────────────

export type PublicLibraryFile = ShortLinkFile & { sizeBytes: number };

/** The live file behind a public link's token or a short link's code, only while that link is on; else null. */
export async function findPublicFile(tx: UserTx, key: string): Promise<PublicLibraryFile | null> {
  if (!PUBLIC_FILE_TOKEN.test(key) && !SHORT_CODE.test(key)) return null;
  const rows = await tx.execute<{ bucket: string; storage: string; path: string; mime: string; name: string; size_bytes: string | number }>(sql`select * from app.library_public_file(${key})`);
  const row = rows[0];
  if (!row) return null;
  return { bucket: row.bucket === "library" ? "library" : "media", storage: row.storage === "r2" ? "r2" : "supabase", path: row.path, mime: row.mime, name: row.name, sizeBytes: Number(row.size_bytes) };
}

/** Nothing is cached, the address isn't passed on as a referrer, and search engines leave the file alone. */
export const PUBLIC_FILE_HEADERS = {
  "cache-control": "private, no-store",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-robots-tag": "noindex, nofollow, noarchive",
} as const;

/** Bigger files go from storage straight to the visitor (a fresh 10-minute link) instead of through the app. */
export const PUBLIC_FILE_STREAM_MAX_BYTES = 25 * 1024 * 1024;

type SignStore = (kind: "library", storage: FileStorage) => { signedUrl(path: string, seconds: number, download?: string): Promise<string> };

/**
 * The answer to a visit for a file findPublicFile found: a PDF or recording itself, opening in the browser (whole, or the
 * part a player asks for with Range); a fresh signed link for types that only download and for big files; an image's or
 * video's public address. Null when storage has no such file. Throws when storage can't be reached.
 */
export async function publicFileResponse(file: PublicLibraryFile, request: Pick<Request, "method" | "headers" | "signal">, deps: { store?: SignStore; f?: typeof fetch } = {}): Promise<Response | null> {
  const redirect = (location: string) => new Response(null, { status: 302, headers: { ...PUBLIC_FILE_HEADERS, location } });
  if (file.bucket === "media") return redirect(mediaFileUrl({ path: file.path, storage: file.storage }));
  const store = (deps.store ?? fileStore)("library", file.storage);
  const name = withExtension(file.name, file.mime);
  const inline = opensInline(file.mime);
  if (!inline || file.sizeBytes > PUBLIC_FILE_STREAM_MAX_BYTES) return redirect(await store.signedUrl(file.path, SHORT_LINK_SIGNED_SECONDS, inline ? undefined : name));

  const headers = new Headers({
    ...PUBLIC_FILE_HEADERS,
    "content-type": storedContentType(file.mime),
    "content-disposition": contentDisposition(name).replace(/^attachment/, "inline"),
    "accept-ranges": "bytes",
  });
  if (request.method === "HEAD") {
    headers.set("content-length", String(file.sizeBytes));
    return new Response(null, { status: 200, headers });
  }
  const ask: Record<string, string> = { "accept-encoding": "identity" };
  for (const h of ["range", "if-range"]) {
    const v = request.headers.get(h);
    if (v) ask[h] = v;
  }
  const upstream = await (deps.f ?? fetch)(await store.signedUrl(file.path, 60), { headers: ask, signal: request.signal, ...({ cache: "no-store" } as object) });
  if (upstream.status !== 200 && upstream.status !== 206 && upstream.status !== 416) {
    await upstream.body?.cancel();
    // Supabase answers a missing file with a 400.
    if (upstream.status === 404 || upstream.status === 400) return null;
    throw new Error(`Storage answered ${upstream.status}`);
  }
  for (const h of ["content-range", "etag", ...(upstream.headers.has("content-encoding") ? [] : ["content-length"])]) {
    const v = upstream.headers.get(h);
    if (v) headers.set(h, v);
  }
  if (upstream.status === 416) {
    await upstream.body?.cancel();
    headers.delete("content-length");
    return new Response(null, { status: 416, headers });
  }
  return new Response(upstream.body, { status: upstream.status, headers });
}
