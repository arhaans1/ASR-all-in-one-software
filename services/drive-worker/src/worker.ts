/**
 * Takes Google Drive imports from the database, a few at a time and each of another client account, and copies their
 * files to Cloudflare R2 (packages/core/src/drive-copy.ts). The database hands each import to one worker, so a second
 * worker only makes more imports run side by side. Checks for a new import every few seconds, and starts over when the
 * database or an import stays silent (docs/DRIVE-IMPORT.md "When something goes wrong").
 */
import { claimDriveJob, driveOAuthApp, driveWorkerName, isDbHiccup, r2Client, r2Config, Slots, workDriveJob, type DriveCopyDeps, type DriveJob } from "@asr/core";
import { poolMax } from "@asr/db";
import { hostname } from "node:os";
import { workerDb } from "./db";

/** What's missing from the settings, or null. */
export function missingSettings(env: Record<string, string | undefined> = process.env): string | null {
  const missing = ["DATABASE_URL", "APP_ENCRYPTION_KEY"].filter((k) => !env[k]?.trim());
  if (!driveOAuthApp(env)) missing.push("GOOGLE_DRIVE_OAUTH_CLIENT_ID", "GOOGLE_DRIVE_OAUTH_CLIENT_SECRET");
  if (!r2Config(env)) missing.push("R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_PUBLIC_BUCKET, R2_PRIVATE_BUCKET, NEXT_PUBLIC_R2_PUBLIC_URL");
  return missing.length ? missing.join(", ") : null;
}

const count = (v: string | undefined, or: number, max: number) => {
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= max ? n : or;
};

/** No answer from the database for this long ends the process: Docker starts it again with nothing left over. */
const DB_SILENT_MS = 3 * 60_000;
/** The same when an import records and moves nothing: longer than a file's own stall limit and Google's retries, which come first. */
const IMPORT_SILENT_MS = 8 * 60_000;

type Options = Partial<DriveCopyDeps> & {
  everyMs?: number;
  /** How many imports at a time, each of another client account. */
  imports?: number;
  claim?: typeof claimDriveJob;
  work?: typeof workDriveJob;
  /** The connections (tests: `run` alone stands in for them). */
  databaseUrl?: string;
  dbTimeoutMs?: number;
  dbSilentMs?: number;
  importSilentMs?: number;
  watchEveryMs?: number;
  /** Ends the process. */
  exit?: (code: number) => void;
};

export function startDriveWorker(opts: Options = {}) {
  const env = process.env;
  const stopping = new AbortController();
  const log = opts.log ?? ((m: string) => console.log(`[drive] ${m}`));
  const imports = opts.imports ?? count(env.DRIVE_IMPORTS_AT_ONCE, 3, 6);
  const filesTotal = Math.max(imports + 1, count(env.DRIVE_FILES_TOTAL, 6, 20));

  // The holds are renewed on a connection of their own, so busy file steps never keep them waiting.
  const url = opts.databaseUrl ?? env.DATABASE_URL ?? "";
  const steps = opts.run ? null : workerDb(url, { max: poolMax(), timeoutMs: opts.dbTimeoutMs, log });
  const holds = opts.run ? null : workerDb(url, { max: 1, timeoutMs: Math.min(30_000, opts.dbTimeoutMs ?? 30_000), limits: { statementMs: 20_000, lockMs: 15_000, idleMs: 20_000 }, log });

  let answeredAt = Date.now();
  let beatAt = Date.now();
  /** Passes a call on, noting when the database answered. */
  const noting = (run: DriveCopyDeps["run"], note: () => void): DriveCopyDeps["run"] => async (fn) => {
    try {
      const out = await run(fn);
      note();
      return out;
    } catch (error) {
      if (!isDbHiccup(error)) note();
      throw error;
    }
  };
  const run = opts.run ?? steps!.run;
  const deps: DriveCopyDeps = {
    r2: opts.r2 ?? r2Client(r2Config()!),
    worker: driveWorkerName(hostname()),
    files: count(env.DRIVE_FILES_AT_ONCE, 3, 10),
    parts: count(env.DRIVE_PARTS_AT_ONCE, 3, 8),
    // Every import has one file of its own; the rest are shared. Memory is shared by all of them: 9 parts of 16 MB.
    extraFiles: new Slots(filesTotal - imports),
    buffers: new Slots(Math.max(4, count(env.DRIVE_BUFFERS, 9, 12))),
    turnMs: count(env.DRIVE_TURN_MINUTES, 15, 24 * 60) * 60_000,
    ...opts,
    run: noting(run, () => (answeredAt = Date.now())),
    beat: noting(opts.beat ?? holds?.run ?? run, () => (beatAt = Date.now())),
    log,
    signal: stopping.signal,
  };
  const claim = opts.claim ?? claimDriveJob;
  const work = opts.work ?? workDriveJob;

  const active = new Map<string, { job: Promise<void>; movedAt: number }>();
  let wake = () => undefined as void;
  const rest = (ms: number) =>
    new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        wake = () => undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      wake = done;
      if (stopping.signal.aborted) done();
    });
  stopping.signal.addEventListener("abort", () => wake());

  // One import after another is taken, each worked on by itself: a slow one never keeps the others from starting.
  let failures = 0;
  const failed = (error: unknown) => {
    failures++;
    log(`stopped by an error, trying again soon: ${error instanceof Error ? error.message.slice(0, 300) : "error"}`);
  };
  const begin = (job: DriveJob) => {
    if (!active.size) beatAt = Date.now();
    const state = { job: Promise.resolve(), movedAt: Date.now() };
    active.set(job.worker, state);
    state.job = work({ ...deps, onProgress: () => (state.movedAt = Date.now()) }, job)
      .then(
        () => {
          failures = 0;
          active.delete(job.worker);
          wake();
        },
        // The pause isn't cut short: whatever went wrong would likely go wrong at once again.
        (error) => {
          active.delete(job.worker);
          failed(error);
        },
      );
  };
  const loop = (async () => {
    while (!stopping.signal.aborted) {
      let job: DriveJob | null = null;
      if (active.size < imports) {
        try {
          job = await claim(deps);
          if (!job) failures = 0;
        } catch (error) {
          failed(error);
        }
      }
      if (job) begin(job);
      if (job && !failures) continue;
      await rest(Math.min(60_000, (opts.everyMs ?? 5000) * 2 ** Math.min(failures, 5)));
    }
    await Promise.all([...active.values()].map((a) => a.job));
  })();

  const watch = setInterval(() => {
    if (stopping.signal.aborted) return;
    const now = Date.now();
    const silent = opts.dbSilentMs ?? DB_SILENT_MS;
    const stuck = [...active.values()].some((a) => now - a.movedAt > (opts.importSilentMs ?? IMPORT_SILENT_MS));
    const why = now - answeredAt > silent ? "the database hasn't answered" : active.size && now - beatAt > silent ? "no import's hold could be renewed" : stuck ? "an import has stopped moving" : null;
    if (!why) return;
    clearInterval(watch);
    log(`${why} for too long: starting over`);
    (opts.exit ?? ((code) => process.exit(code)))(1);
  }, opts.watchEveryMs ?? 10_000);

  /** Stops after the parts on their way; the imports carry on with the next worker. */
  return async () => {
    stopping.abort();
    clearInterval(watch);
    await loop;
    await Promise.all([steps?.close(), holds?.close()]);
  };
}
