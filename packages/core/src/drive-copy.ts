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
import { DB_TIMEOUT, isDbHiccup, pgCode, Slots, StallClock, Stalled, untilAborted } from "./drive-guard";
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

export type DriveJob = { id: string; agencyId: string; subAccountId: string; createdBy: string; folderId: string | null; sources: DriveSource[]; status: string; /** Who holds it, in the database. */ worker: string };
type Item = { id: string; drive_file_id: string; name: string; drive_mime: string; version: string; size_bytes: string | null; attempts: number; path: string | null; upload_id: string | null };
type NewItem = { id: string; name: string; folder_path: string; folder_id: string | null; mime: string; version: string; size: number | null; skip: string | null };

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
export type DriveCopyDeps = {
  /** Database work as app_service (withService). It must end by itself (services/drive-worker/src/db.ts). */
  run: Run;
  /** The same on a connection of its own, for the hold's renewal: busy file steps never keep it waiting. */
  beat?: Run;
  r2: R2Client;
  worker: string;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Files at a time, and parts of one big file at a time. */
  files?: number;
  parts?: number;
  partBytes?: number;
  heartbeatMs?: number;
  /** Shared by every import of this worker. Files: each import's first one needs no slot, so none is shut out. */
  extraFiles?: Slots;
  /** One slot: one part held in memory. */
  buffers?: Slots;
  /** A file no data moves for this long is stopped and tried again. */
  stallMs?: number;
  /** After this long, an import lets another client account that is waiting go first (0: never). */
  turnMs?: number;
  /** Something moved: a step was recorded, or bytes arrived. */
  onProgress?: () => void;
  /** The worker is shutting down: stops soon, leaving the job for the next worker. */
  signal?: AbortSignal;
  log?: (message: string) => void;
};

/** The job was stopped by someone, or another worker has it: nothing more to do here. */
class JobGone extends Error {}
const pgMessage = (e: unknown) => ((e as { cause?: { message?: string } })?.cause?.message ?? (e as Error)?.message ?? "").slice(0, 300);

/**
 * A database step that may be sent again (the function answers the same the second time), tried up to `tries` times when
 * the database is too slow, restarting or unreachable.
 */
async function steady<T>(deps: DriveCopyDeps, fn: (tx: UserTx) => Promise<T>, tries = 3): Promise<T> {
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let n = 1; ; n++) {
    try {
      const out = await deps.run(fn);
      deps.onProgress?.();
      return out;
    } catch (error) {
      if (n >= tries || !isDbHiccup(error) || deps.signal?.aborted) throw error;
      await sleep(1000 * 3 ** (n - 1));
    }
  }
}

/** Takes the next import waiting (or left by a worker that stopped), or null. */
export async function claimDriveJob(deps: Pick<DriveCopyDeps, "run" | "worker">): Promise<DriveJob | null> {
  // A name of its own for each hold: an import this worker lost and took again isn't mistaken for the first time.
  const worker = `${deps.worker.slice(0, 80)}/${randomUUID().slice(0, 8)}`;
  const [row] = await deps.run((tx) => tx.execute<{ id: string; agency_id: string; sub_account_id: string; created_by: string; folder_id: string | null; sources: DriveSource[]; status: string }>(sql`select * from app.drive_claim_job(${worker})`));
  return row ? { id: row.id, agencyId: row.agency_id, subAccountId: row.sub_account_id, createdBy: row.created_by, folderId: row.folder_id, sources: row.sources, status: row.status, worker } : null;
}

/** Takes the next import and works on it. False: nothing to do. */
export async function runDriveImport(deps: DriveCopyDeps): Promise<boolean> {
  const job = await claimDriveJob(deps);
  if (job) await workDriveJob(deps, job);
  return !!job;
}

/** Works on an import this worker took, to its end or until its turn is over. */
export async function workDriveJob(given: DriveCopyDeps, job: DriveJob): Promise<void> {
  const deps: DriveCopyDeps = { ...given, worker: job.worker };
  const { run, worker, log = () => undefined } = deps;
  log(`import ${job.id}: ${job.status}`);

  const gone = new AbortController();
  const signal = deps.signal ? AbortSignal.any([gone.signal, deps.signal]) : gone.signal;
  // Two minutes' hold, renewed every 30 seconds; a "no" means the import was stopped or taken over. One at a time: on a
  // slow database, renewals would otherwise pile up and take every connection.
  let beating = false;
  const beat = setInterval(() => {
    if (beating) return;
    beating = true;
    void (deps.beat ?? run)((tx) => tx.execute<{ ok: boolean }>(sql`select app.drive_heartbeat(${job.id}::uuid, ${worker}) as ok`))
      .then(([r]) => r?.ok === false && gone.abort(new JobGone()))
      .catch((e: unknown) => log(`import ${job.id}: couldn't renew the hold (${pgCode(e) ?? "error"})`))
      .finally(() => (beating = false));
  }, deps.heartbeatMs ?? 30_000);
  /** Gives the import back now instead of when its hold runs out. Nothing happens when it isn't ours any more. */
  const release = (waitSeconds: number) => {
    clearInterval(beat);
    return steady(deps, (tx) => tx.execute(sql`select app.drive_release_job(${job.id}::uuid, ${worker}, ${waitSeconds}::int)`), 2).catch(() => undefined);
  };

  try {
    const api = await connect(deps, job);
    if (job.status === "scanning") {
      await scan(deps, job, api, signal);
      await steady(deps, (tx) => tx.execute(sql`select app.drive_scan_done(${job.id}::uuid, ${worker})`));
    }
    let failure: unknown = null;
    let turnOver = false;
    const began = Date.now();
    let askedAt = began;
    const checkTurn = async () => {
      if (!deps.turnMs || turnOver || Date.now() - began < deps.turnMs || Date.now() - askedAt < Math.min(30_000, deps.turnMs)) return;
      askedAt = Date.now();
      const [r] = await steady(deps, (tx) => tx.execute<{ yes: boolean }>(sql`select app.drive_others_waiting(${job.id}::uuid) as yes`));
      turnOver ||= !!r?.yes;
    };
    const none = new AbortController();
    const lane = async (first: boolean) => {
      while (!failure && !signal.aborted) {
        await checkTurn();
        if (turnOver) return;
        // Waiting for a slot ends when there's nothing left to start.
        const back = first ? undefined : await deps.extraFiles?.take(1, AbortSignal.any([signal, none.signal])).catch(() => null);
        if (back === null) return;
        try {
          if (failure || turnOver) return;
          // Not sent twice: if the answer is lost, the file goes back in line when the import is let go.
          const [item] = await run((tx) => tx.execute<Item>(sql`select * from app.drive_next_item(${job.id}::uuid, ${worker})`));
          deps.onProgress?.();
          if (!item) return none.abort();
          await copyItem(deps, job, api, item, signal);
        } finally {
          back?.();
        }
      }
    };
    await Promise.all(Array.from({ length: deps.files ?? 3 }, (_, n) => lane(n === 0).catch((e: unknown) => void (failure ??= e))));
    if (failure) throw failure;
    signal.throwIfAborted();
    // A file that failed just as the other lanes ran out went back in line.
    if (!turnOver) await lane(true);
    signal.throwIfAborted();
    if (turnOver) {
      await release(0);
      return log(`import ${job.id}: lets other clients' imports go first`);
    }
    await steady(deps, (tx) => tx.execute(sql`select app.drive_finish_job(${job.id}::uuid, ${worker})`));
    log(`import ${job.id}: finished`);
  } catch (error) {
    if (signal.aborted || error instanceof JobGone || pgCode(error) === "55000") {
      if (!deps.signal?.aborted) await release(0);
      return log(`import ${job.id}: let go`);
    }
    const lost = error instanceof DriveError && error.code === "token";
    try {
      if (lost) await steady(deps, (tx) => tx.execute(sql`select app.drive_connection_error(${job.createdBy}::uuid, ${DRIVE_RECONNECT})`));
      if (error instanceof DriveError || pgCode(error) === "42501") {
        // What was copied stays, and is skipped when the import is run again.
        const reason = lost ? `${DRIVE_RECONNECT} Then run the import again: files already copied are skipped.` : error instanceof DriveError ? error.message : "The person who started this import can no longer add files to this Library";
        await steady(deps, (tx) => tx.execute(sql`select app.drive_finish_job(${job.id}::uuid, ${worker}, ${reason})`));
        return log(`import ${job.id}: ended early (${reason})`);
      }
    } catch (e) {
      if (pgCode(e) === "55000") return log(`import ${job.id}: let go`);
      await release(30);
      throw e;
    }
    // The database or R2 couldn't be reached: given back, it carries on by itself in half a minute. If that can't be
    // recorded either, its hold runs out.
    await release(30);
    throw error;
  } finally {
    clearInterval(beat);
  }
}

async function connect(deps: DriveCopyDeps, job: DriveJob): Promise<DriveApi> {
  const [c] = await steady(deps, (tx) => tx.execute<{ refresh_token_encrypted: string }>(sql`select * from app.drive_token(${job.createdBy}::uuid)`));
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
  const { worker } = deps;
  const add = async (items: NewItem[]) => {
    deps.onProgress?.();
    if (items.length) await steady(deps, (tx) => tx.execute(sql`select app.drive_add_items(${job.id}::uuid, ${worker}, ${JSON.stringify(items)}::jsonb)`));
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
    const [made] = await steady(deps, (tx) => tx.execute<{ id: string }>(sql`select app.drive_ensure_folder(${job.id}::uuid, ${worker}, array(select jsonb_array_elements_text(${JSON.stringify(path)}::jsonb))) as id`));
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

/** Why a file couldn't be copied this time, for the person who looks at the import. */
function failReason(error: unknown): string {
  if (error instanceof DriveError) return error.message;
  if (error instanceof Stalled) return `${error.message}, so its copy was stopped. Run the import again to copy it`;
  if (pgCode(error) === DB_TIMEOUT || isDbHiccup(error)) return "The CRM's database was too busy to record it. Run the import again to copy it";
  return "The copy was interrupted. Run the import again to copy it";
}

type Upload = { path: string | null; id: string | null };
/** One file on its way: its clock, and the signal that ends it (the import's or the clock's). */
type Going = { clock: StallClock; signal: AbortSignal };

async function copyItem(deps: DriveCopyDeps, job: DriveJob, api: DriveApi, item: Item, jobSignal: AbortSignal) {
  const { worker, r2, log = () => undefined } = deps;
  const upload: Upload = { path: item.path, id: item.upload_id };
  const drop = async () => {
    if (!upload.path) return;
    const bucket = bucketOf(upload.path);
    if (upload.id) await r2.abortMultipart(bucket, upload.path, upload.id).catch(() => undefined);
    await r2.remove(bucket, [upload.path]).catch(() => undefined);
  };
  /** Only once the database says it's over for this file are its bytes removed: until then a Library row may list them. */
  const stop = async (status: "skipped" | "failed", reason: string, retry = false) => {
    const [r] = await steady(deps, (tx) => tx.execute<{ now: string | null }>(sql`select app.drive_item_stop(${item.id}::uuid, ${worker}, ${status}, ${reason}, ${retry}, ${retry}) as now`));
    if (r?.now === "skipped" || r?.now === "failed") await drop();
  };
  const clock = new StallClock(deps.stallMs ?? 150_000, deps.onProgress);
  const going: Going = { clock, signal: AbortSignal.any([jobSignal, clock.signal]) };
  try {
    // It keeps bringing the worker down (or every try ended with it): not again.
    if (item.attempts > 5) return await stop("failed", "It couldn't be copied after several tries");
    const copy = async () => {
      const got = DRIVE_EXPORTS[item.drive_mime] ? await copyExport(deps, job, api, item, upload, going) : await copyBinary(deps, job, api, item, upload, going);
      // A picture may be read whole to find its size.
      const memory = got.type.mime.startsWith("image/") ? Math.min(3, Math.ceil(got.size / MULTIPART.partBytes)) : 1;
      const look = await clock.holding(deps.buffers, memory, going.signal, () => inspectFile(r2Reader(r2, got.type.bucket, got.path, got.size), got.type));
      return { ...got, look };
    };
    const { look, ...got } = await untilAborted(copy(), going.signal);
    if (look.problem !== null) throw new Skip(look.problem);
    // Each try has its own time limit. Sent again after a lost answer, it gives the row that is there.
    clock.end();
    await steady(deps, (tx) =>
      tx.execute(sql`select app.drive_item_copied(${item.id}::uuid, ${worker}, ${got.path}, ${got.name}, ${got.type.mime}, ${got.type.bucket}, ${got.size}::bigint, ${look.width}::int, ${look.height}::int)`),
    );
  } catch (error) {
    // Stopped or taken over: the parts stay for whoever carries on (R2 drops them after a week).
    if (jobSignal.aborted || pgCode(error) === "55000") throw new JobGone();
    if (error instanceof DriveError && error.code === "token") throw error;
    if (error instanceof Skip || (error instanceof DriveError && (error.code === "missing" || error.code === "blocked"))) {
      await stop("skipped", error.message);
    } else if (pgCode(error) === "22023") {
      // The storage limit, reached while this one was on its way.
      await stop("skipped", pgMessage(error));
    } else if (pgCode(error) === "42501") {
      await drop();
      throw error;
    } else {
      log(`file ${item.id}, try ${item.attempts}: ${error instanceof Error ? error.message.slice(0, 200) : "error"}`);
      await stop("failed", failReason(error), true);
    }
  } finally {
    clock.end();
  }
}

/** The bucket of a path this module made: pictures and videos are under "other", the rest under "docs" (newLibraryPath). */
const bucketOf = (path: string) => (path.split("/")[1] === "docs" ? "library" : "media") as FileType["bucket"];

type Copied = { path: string; name: string; type: FileType; size: number };

async function roomFor(deps: DriveCopyDeps, job: DriveJob, bytes: number) {
  const [r] = await steady(deps, (tx) => tx.execute<{ why: string | null }>(sql`select app.drive_room(${job.id}::uuid, ${bytes}::bigint) as why`));
  if (r?.why) throw new Skip(r.why);
}
const saveProgress = (deps: DriveCopyDeps, item: Item, path: string, uploadId: string | null, bytes: number, size: number | null = null) =>
  steady(deps, (tx) => tx.execute(sql`select app.drive_item_progress(${item.id}::uuid, ${deps.worker}, ${path}, ${uploadId}, ${bytes}::bigint, ${size}::bigint)`));

/** How often a file's progress is written down: often enough to watch, seldom enough not to be felt in the CRM. */
const SAVE_EVERY = 5000;
/** The most parts streamToR2 has in memory: three on their way and the next one filling. */
const STREAM_PARTS = 4;

/** Exports can't be asked for in parts, so one that's cut off starts again. */
async function copyExport(deps: DriveCopyDeps, job: DriveJob, api: DriveApi, item: Item, upload: Upload, { clock, signal }: Going): Promise<Copied> {
  const to = DRIVE_EXPORTS[item.drive_mime]!;
  await roomFor(deps, job, 0);
  const type = fileTypeOf(`f.${to.ext}`);
  const path = newLibraryPath(job.subAccountId, type, "other");
  // The new place is written down first, so a late answer about the last try's file can't count; then that one goes.
  await saveProgress(deps, item, path, null, 0);
  const before = upload.path;
  upload.path = path;
  upload.id = null;
  if (before) await deps.r2.remove(bucketOf(before), [before]).catch(() => undefined);
  const { size } = await clock.holding(deps.buffers, STREAM_PARTS, signal, async () => {
    const body = await api.export(item.drive_file_id, to.mime, signal);
    const heard = async function* () {
      for await (const chunk of body) {
        clock.moved(chunk.length);
        yield chunk;
      }
    };
    let sent = 0;
    const counted = async function* () {
      let savedAt = Date.now();
      for await (const part of pieces(heard(), deps.partBytes ?? MULTIPART.partBytes)) {
        yield part;
        clock.touch();
        sent += part.length;
        if (Date.now() - savedAt < SAVE_EVERY) continue;
        savedAt = Date.now();
        await saveProgress(deps, item, path, null, sent);
      }
    };
    return streamToR2(deps.r2, { kind: type.bucket, key: path, mime: type.mime }, counted(), { signal });
  });
  return { path, name: driveFileName(item.name, type, to.ext), type, size };
}

/** Any other file, in parts, several at a time; parts that arrived before are kept. */
async function copyBinary(deps: DriveCopyDeps, job: DriveJob, api: DriveApi, item: Item, upload: Upload, { clock, signal }: Going): Promise<Copied> {
  const { r2 } = deps;
  const id = item.drive_file_id;
  const meta = await api.get(id, undefined, signal);
  const changed = () => new Skip("It changed in Drive during the import. Run the import again to copy it");
  if (meta.trashed) throw new Skip("It was deleted in Drive");
  if (driveVersion(meta) !== item.version) throw changed();
  const size = Number(meta.size ?? 0);
  if (!size) throw new Skip("The file is empty");
  await roomFor(deps, job, size);

  const partBytes = deps.partBytes ?? MULTIPART.partBytes;
  const count = Math.ceil(size / partBytes);
  const lengthOf = (n: number) => Math.min(partBytes, size - (n - 1) * partBytes);
  const read = (n: number) => api.range(id, (n - 1) * partBytes, (n - 1) * partBytes + lengthOf(n), signal, clock.moved);
  /** Runs with room for one part in memory. */
  const withPart = <T>(fn: () => Promise<T>) => clock.holding(deps.buffers, 1, signal, fn);

  let type: FileType | null = null;
  const done = new Map<number, R2Part>();
  const send = async (bucket: FileType["bucket"], n: number, bytes: Uint8Array): Promise<R2Part> => {
    const put = () => r2.uploadPart(bucket, upload.path!, upload.id!, n, bytes, signal);
    const etag = await put().catch((e: unknown) => {
      if (signal.aborted) throw e;
      return put();
    });
    clock.touch();
    return { partNumber: n, etag, size: bytes.length };
  };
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
    // The first part says what the file is, and goes up at once, so it isn't kept while others wait for room.
    type = await withPart(async () => {
      const first = await read(1);
      const head = Buffer.from(first.buffer, first.byteOffset, first.byteLength);
      const t = detectFileType(item.name, item.drive_mime, sniffMedia(head)?.mime ?? sniffLibraryDocument(first, item.name));
      signal.throwIfAborted();
      upload.path = newLibraryPath(job.subAccountId, t, "other");
      upload.id = await r2.startMultipart(t.bucket, upload.path, r2FileHeaders(t.mime));
      await saveProgress(deps, item, upload.path, upload.id, 0, size);
      done.set(1, await send(t.bucket, 1, first));
      return t;
    });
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
      const part = await withPart(async () => send(bucket, n, await read(n)));
      done.set(n, part);
      sent += part.size;
      if (Date.now() - savedAt > SAVE_EVERY) {
        savedAt = Date.now();
        await saveProgress(deps, item, path, uploadId, sent, size);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(deps.parts ?? 3, count) }, () => lane().catch((e: unknown) => void (failure ??= e))));
  if (failure) throw failure;
  // Parts read minutes (or a restart) apart must be of the same file.
  if (count > 1 && driveVersion(await api.get(id, undefined, signal)) !== item.version) throw changed();
  signal.throwIfAborted();
  await r2.completeMultipart(bucket, path, uploadId, [...done.values()].sort((a, b) => a.partNumber - b.partNumber));
  return { path, name: driveFileName(item.name, type), type, size };
}

/** A name for this worker in the database. */
export const driveWorkerName = (host = "drive-worker") => `${host.slice(0, 60)}:${randomUUID().slice(0, 8)}`;
