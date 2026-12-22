/**
 * The Drive import worker's job (docs/DRIVE-IMPORT.md "How it copies"; services/drive-worker runs it): walks what was
 * picked in Drive, makes the same folders in the Library, and copies each file from Google straight to R2 in parts. All it
 * knows is in the database, so a worker that stops, or a second one, carries on from the parts that arrived.
 */
import type { DriveSource, UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomUUID } from "node:crypto";
import { decryptSecret } from "./ai";
import { driveAccessToken, driveApi, DriveError, driveVersion, DRIVE_FOLDER, DRIVE_RECONNECT, DRIVE_SHORTCUT, type DriveApi, type DriveFile } from "./drive-api";
import { MULTIPART } from "./file-storage";
import { inspectFile } from "./file-inspect";
import { blockedFileReason, bytesLabel, fileExtension, fileTypeOf, isJunkFile, MAX_FILE_BYTES, withExtension, type FileType } from "./file-types";
import { sniffLibraryDocument } from "./library";
import { sniffMedia } from "./media-import";
import { r2FileHeaders, type R2Client, type R2Part } from "./r2";
import { detectFileType, newLibraryPath, pieces, r2Reader, streamToR2 } from "./uploads";

type Fetch = typeof fetch;
const GOOGLE = "application/vnd.google-apps.";
/** Google's own files, and what they become. */
export const DRIVE_EXPORTS: Readonly<Record<string, { mime: string; ext: string }>> = {
  [`${GOOGLE}document`]: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ext: "docx" },
  [`${GOOGLE}spreadsheet`]: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ext: "xlsx" },
  [`${GOOGLE}presentation`]: { mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation", ext: "pptx" },
  [`${GOOGLE}drawing`]: { mime: "image/png", ext: "png" },
};
const NO_FILE: Record<string, string> = { form: "Google Forms", site: "Google Sites", map: "Google My Maps", script: "Google Apps Script projects", jam: "Google Jamboards", vid: "Google Vids", fusiontable: "Fusion Tables" };

/** Why a file found in Drive won't be copied, or null. */
export function driveSkipReason(f: Pick<DriveFile, "name" | "mimeType" | "size" | "capabilities">): string | null {
  if (f.mimeType.startsWith(GOOGLE) && !DRIVE_EXPORTS[f.mimeType]) {
    const kind = f.mimeType.slice(GOOGLE.length);
    return `${NO_FILE[kind] ?? "This kind of Google file"} can't be saved as a file`;
  }
  if (isJunkFile(f.name)) return "A hidden system file";
  const blocked = DRIVE_EXPORTS[f.mimeType] ? null : blockedFileReason(f.name);
  if (blocked) return blocked;
  if (f.capabilities?.canDownload === false) return "Its owner turned off downloading";
  if (f.size !== undefined && Number(f.size) === 0) return "The file is empty";
  if (Number(f.size ?? 0) > MAX_FILE_BYTES) return `It's ${bytesLabel(Number(f.size))}; files can be up to ${bytesLabel(MAX_FILE_BYTES)}`;
  return null;
}

/** A Drive file's name in the Library: no slashes, an ending, at most 200 characters (the ending kept). */
export function driveFileName(name: string, type: Pick<FileType, "mime">, exportExt?: string): string {
  // eslint-disable-next-line no-control-regex -- control characters never belong in a file's name
  let n = name.replace(/[/\\\u0000-\u001f\u007f]+/g, "-").trim() || "File";
  n = exportExt ? (fileExtension(n) === exportExt ? n : `${n}.${exportExt}`) : withExtension(n, type.mime);
  if (n.length <= 200) return n;
  const ext = fileExtension(n);
  return ext && ext.length <= 12 ? `${n.slice(0, 199 - ext.length)}.${ext}` : n.slice(0, 200);
}

export type DriveJob = { id: string; agencyId: string; subAccountId: string; createdBy: string; folderId: string | null; sources: DriveSource[]; status: string };
type Item = { id: string; drive_file_id: string; name: string; drive_mime: string; version: string; size_bytes: string | null; attempts: number; path: string | null; upload_id: string | null };
type NewItem = { id: string; name: string; folder_path: string; folder_id: string | null; mime: string; version: string; size: number | null; skip: string | null };

export type DriveCopyDeps = {
  /** Database work as app_service (withService). */
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
  r2: R2Client;
  worker: string;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Files at a time, and parts of one big file at a time. */
  files?: number;
  parts?: number;
  partBytes?: number;
  heartbeatMs?: number;
  /** The worker is shutting down: stops soon, leaving the job for the next worker. */
  signal?: AbortSignal;
  log?: (message: string) => void;
};

/** The job was stopped by someone, or another worker has it: nothing more to do here. */
class JobGone extends Error {}
const pgCode = (e: unknown) => (e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code;
const pgMessage = (e: unknown) => ((e as { cause?: { message?: string } })?.cause?.message ?? (e as Error)?.message ?? "").slice(0, 300);

/** Takes the next import waiting (or left by a worker that stopped) and works on it to the end. False: nothing to do. */
export async function runDriveImport(deps: DriveCopyDeps): Promise<boolean> {
  const { run, worker, log = () => undefined } = deps;
  const [row] = await run((tx) => tx.execute<{ id: string; agency_id: string; sub_account_id: string; created_by: string; folder_id: string | null; sources: DriveSource[]; status: string }>(sql`select * from app.drive_claim_job(${worker})`));
  if (!row) return false;
  const job: DriveJob = { id: row.id, agencyId: row.agency_id, subAccountId: row.sub_account_id, createdBy: row.created_by, folderId: row.folder_id, sources: row.sources, status: row.status };
  log(`import ${job.id}: ${job.status}`);

  const gone = new AbortController();
  const signal = deps.signal ? AbortSignal.any([gone.signal, deps.signal]) : gone.signal;
  // Two minutes' hold, renewed every 30 seconds; a "no" means the import was stopped or taken over.
  const beat = setInterval(() => {
    void run((tx) => tx.execute<{ ok: boolean }>(sql`select app.drive_heartbeat(${job.id}::uuid, ${worker}) as ok`))
      .then(([r]) => r?.ok === false && gone.abort(new JobGone()))
      .catch(() => undefined);
  }, deps.heartbeatMs ?? 30_000);

  try {
    const api = await connect(deps, job);
    if (job.status === "scanning") {
      await scan(deps, job, api, signal);
      await run((tx) => tx.execute(sql`select app.drive_scan_done(${job.id}::uuid, ${worker})`));
    }
    let failure: unknown = null;
    const lane = async () => {
      while (!failure && !signal.aborted) {
        const [item] = await run((tx) => tx.execute<Item>(sql`select * from app.drive_next_item(${job.id}::uuid, ${worker})`));
        if (!item) return;
        await copyItem(deps, job, api, item, signal);
      }
    };
    await Promise.all(Array.from({ length: deps.files ?? 3 }, () => lane().catch((e: unknown) => void (failure ??= e))));
    if (failure) throw failure;
    signal.throwIfAborted();
    await run((tx) => tx.execute(sql`select app.drive_finish_job(${job.id}::uuid, ${worker})`));
    log(`import ${job.id}: finished`);
  } catch (error) {
    if (signal.aborted || error instanceof JobGone || pgCode(error) === "55000") {
      log(`import ${job.id}: let go`);
      return true;
    }
    const lost = error instanceof DriveError && error.code === "token";
    if (lost) await run((tx) => tx.execute(sql`select app.drive_connection_error(${job.createdBy}::uuid, ${DRIVE_RECONNECT})`));
    if (error instanceof DriveError || pgCode(error) === "42501") {
      // What was copied stays, and is skipped when the import is run again.
      const reason = lost ? `${DRIVE_RECONNECT} Then run the import again: files already copied are skipped.` : error instanceof DriveError ? error.message : "The person who started this import can no longer add files to this Library";
      await run((tx) => tx.execute(sql`select app.drive_finish_job(${job.id}::uuid, ${worker}, ${reason})`)).catch(() => undefined);
      log(`import ${job.id}: ended early (${reason})`);
      return true;
    }
    // The database or R2 couldn't be reached: the hold runs out and the import carries on by itself.
    throw error;
  } finally {
    clearInterval(beat);
  }
  return true;
}

async function connect(deps: DriveCopyDeps, job: DriveJob): Promise<DriveApi> {
  const [c] = await deps.run((tx) => tx.execute<{ refresh_token_encrypted: string }>(sql`select * from app.drive_token(${job.createdBy}::uuid)`));
  if (!c) throw new DriveError(DRIVE_RECONNECT, "token");
  const refresh = decryptSecret(c.refresh_token_encrypted);
  let held: Promise<{ token: string; expiresAt: number }> | null = null;
  const getToken = async (fresh: boolean) => {
    if (held && !fresh) {
      const h = await held.catch(() => null);
      if (h && h.expiresAt - Date.now() > 60_000) return h.token;
    }
    held = driveAccessToken(refresh, { fetch: deps.fetch });
    return (await held).token;
  };
  return driveApi(getToken, { fetch: deps.fetch, sleep: deps.sleep });
}

/** Lists everything picked, folder by folder, making the Library folders on the way. Running it again adds nothing twice. */
async function scan(deps: DriveCopyDeps, job: DriveJob, api: DriveApi, signal: AbortSignal) {
  const { run, worker } = deps;
  const add = async (items: NewItem[]) => {
    if (items.length) await run((tx) => tx.execute(sql`select app.drive_add_items(${job.id}::uuid, ${worker}, ${JSON.stringify(items)}::jsonb)`));
  };
  const entry = (f: Pick<DriveFile, "id" | "name" | "mimeType" | "size" | "md5Checksum" | "modifiedTime" | "capabilities">, path: string[], folderId: string | null, skip = driveSkipReason(f)): NewItem => ({
    id: f.id,
    name: f.name,
    folder_path: path.join("/"),
    folder_id: folderId,
    mime: f.mimeType,
    version: driveVersion(f),
    size: f.size === undefined ? null : Number(f.size),
    skip,
  });
  /** What a shortcut points at, under the shortcut's name. */
  const follow = async (f: DriveFile): Promise<DriveFile | string> => {
    if (f.mimeType !== DRIVE_SHORTCUT) return f;
    if (!f.shortcutDetails?.targetId) return "The shortcut points to nothing";
    try {
      const t = await api.get(f.shortcutDetails.targetId);
      return t.trashed ? "The shortcut points to a deleted file" : { ...t, name: t.mimeType === DRIVE_FOLDER ? f.name : t.name };
    } catch (error) {
      if (error instanceof DriveError && (error.code === "missing" || error.code === "blocked")) return "The shortcut points to a file this Google account can't open";
      throw error;
    }
  };

  const queue: { id: string; path: string[] }[] = [];
  const seen = new Set<string>();
  const take = async (f: DriveFile, path: string[], folderId: string | null): Promise<NewItem | null> => {
    const real = await follow(f);
    if (typeof real === "string") return entry(f, path, folderId, real);
    if (real.mimeType !== DRIVE_FOLDER) return entry(real, path, folderId);
    // A shortcut can lead back to a folder above it, or to one also reached another way.
    if (seen.has(real.id)) return entry(real, path, folderId, "This folder is already in the import, in another place");
    seen.add(real.id);
    queue.push({ id: real.id, path: [...path, real.name] });
    return null;
  };

  const top: NewItem[] = [];
  for (const s of job.sources) {
    signal.throwIfAborted();
    try {
      const item = await take(await api.get(s.id, s.key), [], job.folderId);
      if (item) top.push(item);
    } catch (error) {
      if (!(error instanceof DriveError) || (error.code !== "missing" && error.code !== "blocked")) throw error;
      top.push(entry({ id: s.id, name: s.name, mimeType: s.folder ? DRIVE_FOLDER : "" }, [], job.folderId, error.message));
    }
  }
  await add(top);
  for (let next = queue.shift(); next; next = queue.shift()) {
    const { id, path } = next;
    const [made] = await run((tx) => tx.execute<{ id: string }>(sql`select app.drive_ensure_folder(${job.id}::uuid, ${worker}, array(select jsonb_array_elements_text(${JSON.stringify(path)}::jsonb))) as id`));
    let pageToken: string | undefined;
    do {
      signal.throwIfAborted();
      const page = await api.children(id, { pageToken });
      const items: NewItem[] = [];
      for (const f of page.files) {
        const item = await take(f, path, made!.id);
        if (item) items.push(item);
      }
      await add(items);
      pageToken = page.next ?? undefined;
    } while (pageToken);
  }
}

/** A file that can't be copied, and won't be by trying again. */
class Skip extends Error {}

async function copyItem(deps: DriveCopyDeps, job: DriveJob, api: DriveApi, item: Item, signal: AbortSignal) {
  const { run, worker, r2, log = () => undefined } = deps;
  const upload = { path: item.path, id: item.upload_id };
  const stop = (status: "skipped" | "failed", reason: string, retry = false, keep = false) =>
    run((tx) => tx.execute(sql`select app.drive_item_stop(${item.id}::uuid, ${worker}, ${status}, ${reason}, ${retry}, ${keep})`));
  const drop = async () => {
    if (!upload.path) return;
    const bucket = bucketOf(upload.path);
    if (upload.id) await r2.abortMultipart(bucket, upload.path, upload.id).catch(() => undefined);
    await r2.remove(bucket, [upload.path]).catch(() => undefined);
  };
  try {
    // It keeps bringing the worker down (or every try ended with it): not again.
    if (item.attempts > 5) throw new Skip("It couldn't be copied after several tries");
    const got = DRIVE_EXPORTS[item.drive_mime] ? await copyExport(deps, job, api, item, upload, signal) : await copyBinary(deps, job, api, item, upload, signal);
    const look = await inspectFile(r2Reader(r2, got.type.bucket, got.path, got.size), got.type);
    if (look.problem !== null) throw new Skip(look.problem);
    await run((tx) =>
      tx.execute(sql`select app.drive_item_copied(${item.id}::uuid, ${worker}, ${got.path}, ${got.name}, ${got.type.mime}, ${got.type.bucket}, ${got.size}::bigint, ${look.width}::int, ${look.height}::int)`),
    );
  } catch (error) {
    // Stopped or taken over: the parts stay for whoever carries on (R2 drops them after a week).
    if (signal.aborted || pgCode(error) === "55000") throw new JobGone();
    if (error instanceof DriveError && error.code === "token") throw error;
    if (error instanceof Skip || (error instanceof DriveError && (error.code === "missing" || error.code === "blocked"))) {
      await drop();
      await stop("skipped", error.message);
    } else if (pgCode(error) === "22023") {
      // The storage limit, reached while this one was on its way.
      await drop();
      await stop("skipped", pgMessage(error));
    } else if (pgCode(error) === "42501") {
      await drop();
      throw error;
    } else {
      log(`file ${item.id}: ${error instanceof Error ? error.message.slice(0, 200) : "error"}`);
      await stop("failed", error instanceof DriveError ? error.message : "The copy was interrupted. Run the import again to copy it", true, true);
    }
  }
}

/** The bucket of a path this module made: pictures and videos are under "other", the rest under "docs" (newLibraryPath). */
const bucketOf = (path: string) => (path.split("/")[1] === "docs" ? "library" : "media") as FileType["bucket"];

type Copied = { path: string; name: string; type: FileType; size: number };

async function roomFor(deps: DriveCopyDeps, job: DriveJob, bytes: number) {
  const [r] = await deps.run((tx) => tx.execute<{ why: string | null }>(sql`select app.drive_room(${job.id}::uuid, ${bytes}::bigint) as why`));
  if (r?.why) throw new Skip(r.why);
}
const saveProgress = (deps: DriveCopyDeps, item: Item, path: string, uploadId: string | null, bytes: number, size: number | null = null) =>
  deps.run((tx) => tx.execute(sql`select app.drive_item_progress(${item.id}::uuid, ${deps.worker}, ${path}, ${uploadId}, ${bytes}::bigint, ${size}::bigint)`));

/** Exports can't be asked for in parts, so one that's cut off starts again. */
async function copyExport(deps: DriveCopyDeps, job: DriveJob, api: DriveApi, item: Item, upload: { path: string | null; id: string | null }, signal: AbortSignal): Promise<Copied> {
  const to = DRIVE_EXPORTS[item.drive_mime]!;
  await roomFor(deps, job, 0);
  const type = fileTypeOf(`f.${to.ext}`);
  const path = newLibraryPath(job.subAccountId, type, "other");
  upload.path = path;
  upload.id = null;
  const body = await api.export(item.drive_file_id, to.mime, signal);
  let sent = 0;
  const counted = async function* () {
    for await (const part of pieces(body, deps.partBytes ?? MULTIPART.partBytes)) {
      yield part;
      sent += part.length;
      await saveProgress(deps, item, path, null, sent);
    }
  };
  const { size } = await streamToR2(deps.r2, { kind: type.bucket, key: path, mime: type.mime }, counted());
  return { path, name: driveFileName(item.name, type, to.ext), type, size };
}

/** Any other file, in parts, several at a time; parts that arrived before are kept. */
async function copyBinary(deps: DriveCopyDeps, job: DriveJob, api: DriveApi, item: Item, upload: { path: string | null; id: string | null }, signal: AbortSignal): Promise<Copied> {
  const { r2 } = deps;
  const id = item.drive_file_id;
  const meta = await api.get(id);
  const changed = () => new Skip("It changed in Drive during the import. Run the import again to copy it");
  if (meta.trashed) throw new Skip("It was deleted in Drive");
  if (driveVersion(meta) !== item.version) throw changed();
  const size = Number(meta.size ?? 0);
  if (!size) throw new Skip("The file is empty");
  await roomFor(deps, job, size);

  const partBytes = deps.partBytes ?? MULTIPART.partBytes;
  const count = Math.ceil(size / partBytes);
  const lengthOf = (n: number) => Math.min(partBytes, size - (n - 1) * partBytes);
  const read = (n: number) => api.range(id, (n - 1) * partBytes, (n - 1) * partBytes + lengthOf(n), signal);

  let type: FileType | null = null;
  const done = new Map<number, R2Part>();
  let first: Uint8Array | null = null;
  if (upload.path && upload.id) {
    const bucket = bucketOf(upload.path);
    const parts = await r2.listParts(bucket, upload.path, upload.id);
    // Its type was settled, from its first bytes, when the upload began: the path's ending says which.
    const settled = fileTypeOf(upload.path);
    if (parts) {
      type = settled;
      for (const p of parts) if (p.partNumber <= count && p.size === lengthOf(p.partNumber)) done.set(p.partNumber, p);
    } else if ((await r2.head(bucket, upload.path))?.size === size) return { path: upload.path, name: driveFileName(item.name, settled), type: settled, size };
  }
  if (!type) {
    first = await read(1);
    const head = Buffer.from(first.buffer, first.byteOffset, first.byteLength);
    type = detectFileType(item.name, item.drive_mime, sniffMedia(head)?.mime ?? sniffLibraryDocument(first, item.name));
    upload.path = newLibraryPath(job.subAccountId, type, "other");
    upload.id = await r2.startMultipart(type.bucket, upload.path, r2FileHeaders(type.mime));
  }
  const { bucket } = type;
  const path = upload.path!;
  const uploadId = upload.id!;
  let sent = [...done.values()].reduce((a, p) => a + p.size, 0);
  await saveProgress(deps, item, path, uploadId, sent, size);

  let next = 1;
  let failure: unknown = null;
  let savedAt = Date.now();
  const lane = async () => {
    while (!failure) {
      signal.throwIfAborted();
      while (done.has(next)) next++;
      if (next > count) return;
      const n = next++;
      const bytes = n === 1 && first ? first : await read(n);
      if (n === 1) first = null;
      const etag = await r2.uploadPart(bucket, path, uploadId, n, bytes).catch(() => r2.uploadPart(bucket, path, uploadId, n, bytes));
      done.set(n, { partNumber: n, etag, size: bytes.length });
      sent += bytes.length;
      if (Date.now() - savedAt > 2000) {
        savedAt = Date.now();
        await saveProgress(deps, item, path, uploadId, sent, size);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(deps.parts ?? 3, count) }, () => lane().catch((e: unknown) => void (failure ??= e))));
  if (failure) throw failure;
  // Parts read minutes (or a restart) apart must be of the same file.
  if (count > 1 && driveVersion(await api.get(id)) !== item.version) throw changed();
  await r2.completeMultipart(bucket, path, uploadId, [...done.values()].sort((a, b) => a.partNumber - b.partNumber));
  return { path, name: driveFileName(item.name, type), type, size };
}

/** A name for this worker in the database. */
export const driveWorkerName = (host = "drive-worker") => `${host.slice(0, 60)}:${randomUUID().slice(0, 8)}`;
