/**
 * Takes Google Drive imports from the database, one at a time, and copies their files to Cloudflare R2
 * (packages/core/src/drive-copy.ts). The database hands each import to one worker, so a second worker only makes several
 * imports run side by side. Checks for a new import every few seconds.
 */
import { driveOAuthApp, driveWorkerName, r2Client, r2Config, runDriveImport, type DriveCopyDeps } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { hostname } from "node:os";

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

export function startDriveWorker(opts: Partial<DriveCopyDeps> & { everyMs?: number; once?: typeof runDriveImport } = {}) {
  const stopping = new AbortController();
  const log = opts.log ?? ((m: string) => console.log(`[drive] ${m}`));
  const deps: DriveCopyDeps = {
    run: (fn) => withService(getDatabase(), fn),
    r2: opts.r2 ?? r2Client(r2Config()!),
    worker: driveWorkerName(hostname()),
    files: count(process.env.DRIVE_FILES_AT_ONCE, 3, 10),
    parts: count(process.env.DRIVE_PARTS_AT_ONCE, 3, 8),
    ...opts,
    log,
    signal: stopping.signal,
  };
  const once = opts.once ?? runDriveImport;
  const loop = (async () => {
    let failures = 0;
    while (!stopping.signal.aborted) {
      let more = false;
      try {
        more = await once(deps);
        failures = 0;
      } catch (error) {
        failures++;
        log(`stopped by an error, trying again soon: ${error instanceof Error ? error.message.slice(0, 300) : "error"}`);
      }
      if (more) continue;
      const wait = Math.min(60_000, (opts.everyMs ?? 5000) * 2 ** Math.min(failures, 5));
      await new Promise<void>((resolve) => {
        const timer = setTimeout(done, wait);
        function done() {
          clearTimeout(timer);
          stopping.signal.removeEventListener("abort", done);
          resolve();
        }
        stopping.signal.addEventListener("abort", done);
      });
    }
  })();
  /** Stops after the parts on their way; the import carries on with the next worker. */
  return async () => {
    stopping.abort();
    await loop;
  };
}
