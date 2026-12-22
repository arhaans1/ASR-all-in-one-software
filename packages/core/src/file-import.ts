import type { UserTx } from "@asr/db";
import { createHash, randomUUID } from "node:crypto";
import { UserFacingError } from "./errors";
import { UPLOAD_LIMITS, MULTIPART } from "./file-storage";
import { blockedFileReason, bytesLabel, MAX_FILE_BYTES, type FileType } from "./file-types";
import { bytesReader, inspectFile } from "./file-inspect";
import { registerStoredFile, sniffLibraryDocument } from "./library";
import { decodeBase64File, findMediaByPath, openPublicFile, sniffMedia, storedFileUrl, storeStorage, type MediaImportStore, type PublicFile } from "./media-import";
import { r2FileHeaders, type R2Client } from "./r2";
import { assertStorageRoom, detectFileType, pieces, r2Reader, streamToR2 } from "./uploads";

/**
 * Files the AI connector adds from a link or base64 (docs/R2.md "Imports from a link"). A small file (up to 16 MB) is
 * read into memory, checked and stored; a bigger one streams straight from its link to R2 in parts, never whole in
 * memory, then is checked in place by reading parts of it. Links must be public https addresses (openPublicFile).
 */

/** How long a link may take: the server stops a request after 5 minutes, and the file is still checked and recorded after. */
const COPY_MS = 230_000;
const TOO_SLOW = "That link is too slow or too big to copy in one go. Import it from Google Drive in the Library, upload it there, or send it in parts with start_file_upload.";

export type ImportDeps = {
  store: (bucket: "media" | "library") => MediaImportStore;
  /** R2, when it's set up: files over 50 MB need it. */
  r2: Pick<R2Client, "startMultipart" | "uploadPart" | "completeMultipart" | "abortMultipart" | "getRange" | "copyBig" | "remove"> | null;
  open?: (url: string) => Promise<PublicFile>;
  /** Refuses a file that doesn't fit the account's storage limit, once its size is known. */
  room?: (bytes: number) => Promise<void>;
};
export type ImportSource = { url?: string; base64?: string; name?: string };

/** A checked file, not yet in its place. */
export type Imported = {
  name: string;
  type: FileType;
  size: number;
  width: number | null;
  height: number | null;
  sha256: string;
  storage: "supabase" | "r2";
  /** Puts it at its path (in the bucket its type goes in, or the one given). */
  place: (path: string, bucket?: "media" | "library") => Promise<void>;
  /** Removes what isn't placed. Safe to call always. */
  done: () => Promise<void>;
};

export async function importFile(deps: ImportDeps, source: ImportSource, holding: string): Promise<Imported> {
  if (!!source.url === !!source.base64) throw new UserFacingError("Give each file either url or base64.");
  if (source.base64) return small(deps, decodeBase64File(source.base64), source.name || "", "");

  const opened = await (deps.open ?? openPublicFile)(source.url!);
  const name = (source.name || opened.name || "").slice(0, 200);
  const iterator = pieces(opened.body, MULTIPART.partBytes)[Symbol.asyncIterator]();
  try {
    const blocked = blockedFileReason(name) ?? blockedFileReason(opened.name);
    if (blocked) throw new UserFacingError(blocked);
    if ((opened.size ?? 0) > MAX_FILE_BYTES) throw new UserFacingError(`Files can be up to ${bytesLabel(MAX_FILE_BYTES)}.`);
    if (opened.size) await deps.room?.(opened.size);
    const first = await iterator.next();
    if (first.done) throw new UserFacingError("That file is empty.");
    // A short first piece is the whole file.
    const second = first.value.length < MULTIPART.partBytes ? { done: true as const, value: undefined } : await iterator.next();
    if (second.done) return await small(deps, Buffer.from(first.value), name, opened.mime);

    const rest = async function* () {
      yield first.value;
      yield second.value;
      for (;;) {
        const n = await iterator.next();
        if (n.done) return;
        yield n.value;
      }
    };
    const { r2 } = deps;
    if (!r2) {
      const all: Uint8Array[] = [];
      let size = 0;
      for await (const p of rest()) {
        size += p.length;
        if (size > UPLOAD_LIMITS.supabase) throw new UserFacingError(`That file is over ${bytesLabel(UPLOAD_LIMITS.supabase)}. Bigger files need Cloudflare R2, which isn't set up on this server.`);
        all.push(p);
      }
      return await small(deps, Buffer.concat(all), name, opened.mime);
    }

    const type = detectFileType(name, opened.mime, sniff(first.value, name));
    // Its final name is its content's hash, known once it's all through: it waits in the private bucket until then.
    const temp = `${holding}/${randomUUID()}.${type.ext}`;
    const { size, sha256 } = await streamToR2(r2, { kind: "library", key: temp, mime: type.mime }, rest(), { deadline: Date.now() + COPY_MS, tooSlow: TOO_SLOW });
    let left = true;
    const done = async () => {
      if (left) await r2.remove("library", [temp]).then(() => void (left = false)).catch((e: unknown) => console.error("import cleanup failed", e instanceof Error ? e.message : "error"));
    };
    try {
      if (!opened.size) await deps.room?.(size);
      const look = await inspectFile(r2Reader(r2, "library", temp, size), type);
      if (look.problem !== null) throw new UserFacingError(look.problem);
      return { name: name || "File", type, size, sha256, width: look.width, height: look.height, storage: "r2", done, place: (path, bucket = type.bucket) => r2.copyBig("library", temp, bucket, path, size, r2FileHeaders(type.mime)) };
    } catch (error) {
      await done();
      throw error;
    }
  } finally {
    opened.cancel();
    await iterator.return?.(undefined).catch(() => undefined);
  }
}

const sniff = (bytes: Uint8Array, name: string) => sniffMedia(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength))?.mime ?? sniffLibraryDocument(bytes, name);

async function small(deps: ImportDeps, data: Buffer, name: string, mime: string): Promise<Imported> {
  if (!data.length) throw new UserFacingError("That file is empty.");
  const blocked = blockedFileReason(name);
  if (blocked) throw new UserFacingError(blocked);
  await deps.room?.(data.length);
  const type = detectFileType(name, mime, sniff(data, name));
  const look = await inspectFile(bytesReader(data), type);
  if (look.problem !== null) throw new UserFacingError(look.problem);
  return {
    name: name || (type.kind === "video" ? "Video" : type.kind === "image" ? "Image" : "File") + (type.ext === "bin" ? "" : `.${type.ext}`),
    type,
    size: data.length,
    sha256: createHash("sha256").update(data).digest("hex"),
    width: look.width,
    height: look.height,
    storage: storeStorage(deps.store(type.bucket)),
    place: (path, bucket = type.bucket) => deps.store(bucket).put(path, data, type.mime),
    done: async () => undefined,
  };
}

export type ImportedLibraryFile = { existing: boolean; id: string; name: string; url: string | null; mime: string; sizeBytes: number; width: number | null; height: number | null; archived: boolean };

/**
 * Adds a file from a link or base64 to the Library, after canAddMedia passed for the person: stored under its content's
 * hash, so the same file added twice is the same item, then recorded as the person (RLS) and removed if that's refused.
 */
export async function importLibraryFile(
  deps: ImportDeps & { as: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T> },
  scope: { agencyId: string; subAccountId: string; userId: string },
  source: ImportSource,
  to: { category: string; folderId: string | null; funnelId?: string | null; only?: "media" },
): Promise<ImportedLibraryFile> {
  const sub = scope.subAccountId;
  const got = await importFile({ ...deps, room: (bytes) => deps.as((tx) => assertStorageRoom(tx, sub, bytes)) }, source, `${sub}/imports`);
  try {
    if (to.only === "media" && got.type.kind !== "image" && got.type.kind !== "video") throw new UserFacingError("That isn't an image or a video. Add it with upload_library_file.");
    const path = `${sub}/${got.type.bucket === "media" ? to.category : "docs"}/${got.sha256.slice(0, 40)}.${got.type.ext}`;
    const store = deps.store(got.type.bucket);
    const details = { mime: got.type.mime, sizeBytes: got.size, width: got.width, height: got.height };
    const found = await deps.as((tx) => findMediaByPath(tx, sub, path));
    if (found) return { existing: true, id: found.id, name: found.name, archived: !!found.deletedAt, url: got.type.bucket === "media" ? storedFileUrl(store, { path, storage: found.storage }) : null, ...details };
    await got.place(path);
    try {
      const row = await deps.as((tx) => registerStoredFile(tx, scope, { path, storage: got.storage, name: got.name, ...details, folderId: to.folderId, category: to.category, funnelId: to.funnelId ?? null }));
      return { existing: false, id: row.id, name: row.name, archived: false, url: got.type.bucket === "media" ? store.publicUrl(path) : null, ...details };
    } catch (error) {
      // Refused by RLS (or anything else): the file must not stay in storage without its library row.
      await store.remove(path).catch(() => {});
      throw error;
    }
  } finally {
    await got.done();
  }
}
