/// <reference path="./heic-decode.d.ts" />
import { clientIntake, contactFiles, mediaAssets, profiles, type UserTx } from "@asr/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { UserFacingError } from "./errors";
import { MULTIPART, type FileStorage } from "./file-storage";
import { bytesLabel, fileTypeOf, MAX_FILE_BYTES, UNKNOWN_MIME, type FileType } from "./file-types";
import type { FileReader } from "./file-inspect";
import { loadSharp } from "./lazy-modules";
import { r2FileHeaders, type R2Client, type R2Kind, type R2Part } from "./r2";

/**
 * Uploads of any size (docs/R2.md "Uploading"): the signed ticket a browser (or the AI connector) keeps while a file goes
 * up in parts, sending a stream to R2 in parts, iPhone photo previews and the account's storage limit.
 */

// ── The ticket ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Where a finished file goes. */
export type UploadTarget =
  | { kind: "library"; folderId: string | null; category: string | null }
  | { kind: "contact"; contactId: string }
  | { kind: "intake"; slot: string }
  | { kind: "question"; section: string; field: string };

/**
 * One upload in progress. The server signs it, so the path, size and type it checked at the start can't be changed on the
 * way; the person's rights are checked again on every call.
 */
export type UploadTicket = {
  sub: string;
  user: string;
  target: UploadTarget;
  path: string;
  /** "media" and "library" are the two Library buckets; a contact's file goes in the private one too (R2), or its own (Supabase). */
  bucket: R2Kind;
  storage: FileStorage;
  /** R2: the upload in parts. */
  uploadId: string | null;
  name: string;
  mime: string;
  ext: string;
  size: number;
  /** Seconds since 1970. R2 drops an unfinished upload after 7 days. */
  exp: number;
};
/** A day less than R2 keeps an unfinished upload. */
export const UPLOAD_TICKET_DAYS = 6;

const ticketKey = () => {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("upload-ticket").digest();
};
const mac = (body: string) => createHmac("sha256", ticketKey()).update(body).digest("base64url");

export function signUploadTicket(t: UploadTicket): string {
  const body = Buffer.from(JSON.stringify(t)).toString("base64url");
  return `${body}.${mac(body)}`;
}

/** The ticket, when it's ours, for this account and person, and not too old. */
export function readUploadTicket(token: unknown, who: { sub: string; user: string }, now = Date.now()): UploadTicket {
  const bad = () => new UserFacingError("That upload isn't valid any more. Please choose the file again.");
  if (typeof token !== "string" || token.length > 8000) throw bad();
  const [body, sig, more] = token.split(".");
  if (!body || !sig || more !== undefined) throw bad();
  const want = Buffer.from(mac(body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) throw bad();
  const t = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as UploadTicket;
  if (t.sub !== who.sub || t.user !== who.user || t.exp * 1000 < now) throw bad();
  return t;
}

/** A new Library file's place: public types by category, everything else under "docs" in the private bucket. */
export const newLibraryPath = (subAccountId: string, type: Pick<FileType, "ext" | "bucket">, category: string) =>
  `${subAccountId}/${type.bucket === "media" ? category : "docs"}/${randomUUID()}.${type.ext}`;

// ── Room ─────────────────────────────────────────────────────────────────────────────────────────────────────────

export type StorageStatus = { usedBytes: number; archivedBytes: number; limitBytes: number | null };

/** What an account stores and its limit (null: none), for people who use its Library or contacts. */
export async function storageStatus(tx: UserTx, subAccountId: string): Promise<StorageStatus> {
  const [r] = await tx.execute<{ used_bytes: string; archived_bytes: string; limit_bytes: string | null }>(sql`select * from app.storage_status(${subAccountId}::uuid)`);
  return { usedBytes: Number(r?.used_bytes ?? 0), archivedBytes: Number(r?.archived_bytes ?? 0), limitBytes: r?.limit_bytes == null ? null : Number(r.limit_bytes) };
}

/** Refuses a file that wouldn't fit before its bytes are sent (the database checks again when it's recorded). */
export async function assertStorageRoom(tx: UserTx, subAccountId: string, bytes: number): Promise<void> {
  const s = await storageStatus(tx, subAccountId);
  if (s.limitBytes === null || s.usedBytes + bytes <= s.limitBytes) return;
  throw new UserFacingError(
    `This file (${bytesLabel(bytes)}) doesn't fit: the account uses ${bytesLabel(s.usedBytes)} of its ${bytesLabel(s.limitBytes)}. Delete files you don't need, or ask your agency for more space.`,
  );
}

export type AgencyStorageRow = {
  subAccountId: string;
  name: string;
  libraryBytes: number;
  contactBytes: number;
  archivedBytes: number;
  files: number;
  ownLimit: number | null;
  planLimit: number | null;
  planName: string | null;
};

/** Every client account's storage, for the agency's own people. */
export async function agencyStorage(tx: UserTx, agencyId: string): Promise<AgencyStorageRow[]> {
  const rows = await tx.execute<{ sub_account_id: string; name: string; library_bytes: string; contact_bytes: string; archived_bytes: string; files: string; own_limit: string | null; plan_limit: string | null; plan_name: string | null }>(
    sql`select * from app.agency_storage(${agencyId}::uuid)`,
  );
  const num = (v: string | null) => (v === null ? null : Number(v));
  return rows.map((r) => ({
    subAccountId: r.sub_account_id,
    name: r.name,
    libraryBytes: Number(r.library_bytes),
    contactBytes: Number(r.contact_bytes),
    archivedBytes: Number(r.archived_bytes),
    files: Number(r.files),
    ownLimit: num(r.own_limit),
    planLimit: num(r.plan_limit),
    planName: r.plan_name,
  }));
}

/** A limit typed in GB ("" : none) as bytes. */
export function storageLimitBytes(gb: number | string | null | undefined): number | null {
  if (gb === null || gb === undefined || String(gb).trim() === "") return null;
  const n = Number(gb);
  if (!Number.isFinite(n) || n < 0.1 || n > 1_000_000) throw new UserFacingError("Give the limit in GB, from 0.1, or leave it empty for no limit.");
  return Math.round(n * 1024 ** 3);
}
export const setClientStorageLimit = (tx: UserTx, subAccountId: string, bytes: number | null) => tx.execute(sql`select app.set_sub_account_storage_limit(${subAccountId}::uuid, ${bytes}::bigint)`);
export const setPlanStorageLimit = (tx: UserTx, planId: string, bytes: number | null) => tx.execute(sql`select app.set_plan_storage_limit(${planId}::uuid, ${bytes}::bigint)`);

// ── Streams ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** A stream as pieces of exactly `size` bytes (the last one smaller; none for an empty stream). */
export async function* pieces(body: AsyncIterable<Uint8Array>, size: number = MULTIPART.partBytes): AsyncGenerator<Uint8Array> {
  let held: Uint8Array[] = [];
  let have = 0;
  for await (const chunk of body) {
    let rest = chunk;
    while (have + rest.length >= size) {
      const take = size - have;
      yield join([...held, rest.subarray(0, take)], size);
      held = [];
      have = 0;
      rest = rest.subarray(take);
    }
    // Copied: a reader may reuse its buffer.
    if (rest.length) held.push(rest.slice());
    have += rest.length;
  }
  if (have) yield join(held, have);
}
function join(list: Uint8Array[], size: number): Uint8Array {
  const out = new Uint8Array(size);
  let at = 0;
  for (const b of list) {
    out.set(b, at);
    at += b.length;
  }
  return out;
}

/**
 * Sends a stream to R2 in parts, three at a time, holding at most a few parts in memory, so the file can be any size.
 * The upload is dropped again if anything goes wrong. Returns the size and content hash.
 */
export async function streamToR2(
  r2: Pick<R2Client, "startMultipart" | "uploadPart" | "completeMultipart" | "abortMultipart">,
  to: { kind: R2Kind; key: string; mime: string },
  parts: AsyncIterable<Uint8Array>,
  opts: { maxBytes?: number; deadline?: number; tooSlow?: string; signal?: AbortSignal } = {},
): Promise<{ size: number; sha256: string }> {
  const uploadId = await r2.startMultipart(to.kind, to.key, r2FileHeaders(to.mime));
  const done: R2Part[] = [];
  const running = new Set<Promise<void>>();
  const hash = createHash("sha256");
  let failure: unknown = null;
  let size = 0;
  try {
    let n = 0;
    for await (const part of parts) {
      if (failure) break;
      size += part.length;
      if (size > (opts.maxBytes ?? MAX_FILE_BYTES)) throw new UserFacingError(`That file is over ${bytesLabel(opts.maxBytes ?? MAX_FILE_BYTES)}.`);
      if (opts.deadline && Date.now() > opts.deadline) throw new UserFacingError(opts.tooSlow ?? "That file takes too long to copy this way.");
      hash.update(part);
      const partNumber = ++n;
      const job: Promise<void> = r2
        .uploadPart(to.kind, to.key, uploadId, partNumber, part, opts.signal)
        .catch(() => r2.uploadPart(to.kind, to.key, uploadId, partNumber, part, opts.signal))
        .then((etag) => void done.push({ partNumber, etag, size: part.length }))
        .catch((e: unknown) => void (failure = e))
        .finally(() => running.delete(job));
      running.add(job);
      if (running.size >= 3) await Promise.race(running);
    }
    await Promise.all(running);
    if (failure) throw failure;
    opts.signal?.throwIfAborted();
    if (!size) throw new UserFacingError("That file is empty.");
    await r2.completeMultipart(to.kind, to.key, uploadId, done.sort((a, b) => a.partNumber - b.partNumber));
    return { size, sha256: hash.digest("hex") };
  } catch (error) {
    await Promise.allSettled(running);
    await r2.abortMultipart(to.kind, to.key, uploadId).catch(() => undefined);
    throw error;
  }
}

/** Reads parts of a file in R2 (file-inspect.ts). */
export const r2Reader = (r2: Pick<R2Client, "getRange">, kind: R2Kind, key: string, size: number): FileReader => ({
  size,
  read: (start, end) => r2.getRange(kind, key, start, end - 1),
});

// ── iPhone photos ────────────────────────────────────────────────────────────────────────────────────────────────

/** Bigger HEIC files aren't previewed (a phone's are 1 to 5 MB); they still download. */
export const HEIC_PREVIEW_MAX_BYTES = 60 * 1024 * 1024;
const HEIC_MAX_PIXELS = 120_000_000;
const PREVIEW_MAX_PX = 2048;
/** Where a photo's preview is kept, next to it. */
export const previewPath = (path: string) => `${path}.preview.webp`;

/** A WebP browsers can show, of an iPhone (HEIC / HEIF) photo; the original stays as it is. Null when it can't be read. */
export async function heicPreview(data: Uint8Array): Promise<Uint8Array | null> {
  try {
    const { default: decode } = await import("heic-decode");
    const images = await decode.all({ buffer: data });
    let picture;
    try {
      const image = images[0];
      if (!image || !(image.width > 0) || image.width * image.height > HEIC_MAX_PIXELS) return null;
      picture = await image.decode();
    } finally {
      images.dispose();
    }
    const { width, height, data: rgba } = picture;
    const sharp = await loadSharp();
    const out = await sharp(Buffer.from(rgba.buffer, rgba.byteOffset, rgba.byteLength), { raw: { width, height, channels: 4 }, limitInputPixels: HEIC_MAX_PIXELS })
      .resize({ width: PREVIEW_MAX_PX, height: PREVIEW_MAX_PX, fit: "inside", withoutEnlargement: true })
      .webp({ quality: 80 })
      .toBuffer();
    return new Uint8Array(out);
  } catch {
    return null;
  }
}

/** Notes that a photo's preview is stored, as the person who opened or added it (RLS). */
export async function markPreview(tx: UserTx, subAccountId: string, fileId: string): Promise<void> {
  await tx
    .update(mediaAssets)
    .set({ previewAt: sql`now()` })
    .where(and(eq(mediaAssets.id, fileId), eq(mediaAssets.subAccountId, subAccountId), isNull(mediaAssets.previewAt)));
}

/**
 * What a file is, from its name, else its declared type, else its first bytes. A picture's bytes win over a wrong name
 * ("photo.pdf" that's a PNG); other kinds share containers (M4A in MP4, AI in PDF), so there the name does.
 */
export function detectFileType(name: string, givenMime: string, sniffed: string | null): FileType {
  const byName = fileTypeOf(name, givenMime);
  if (sniffed && sniffed !== byName.mime && (byName.mime === UNKNOWN_MIME || sniffed.startsWith("image/"))) return fileTypeOf("", sniffed);
  return byName;
}

/** The recorded file at a storage path (a Library file or a contact's), as the person sees it, or null. */
export async function findStoredFile(tx: UserTx, subAccountId: string, path: string) {
  const [asset] = await tx.select().from(mediaAssets).where(and(eq(mediaAssets.subAccountId, subAccountId), eq(mediaAssets.path, path)));
  if (asset) {
    const [intake] = await tx.select({ completion: clientIntake.completion }).from(clientIntake).where(eq(clientIntake.subAccountId, subAccountId));
    return { asset, contact: null, completion: intake?.completion ?? 0 };
  }
  const [contact] = await tx
    .select({ id: contactFiles.id, name: contactFiles.name, sizeBytes: contactFiles.sizeBytes, mimeType: contactFiles.mimeType, uploadedByName: profiles.fullName, createdAt: contactFiles.createdAt })
    .from(contactFiles)
    .leftJoin(profiles, eq(profiles.id, contactFiles.uploadedBy))
    .where(and(eq(contactFiles.subAccountId, subAccountId), eq(contactFiles.path, path)));
  return contact ? { asset: null, contact, completion: 0 } : null;
}
