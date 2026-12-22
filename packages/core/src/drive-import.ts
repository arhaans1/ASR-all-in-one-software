/**
 * Server only. "Import from Google Drive" in the app and the AI connector (docs/DRIVE-IMPORT.md): the person's Google
 * connection, browsing their Drive, starting an import and following it. The copying itself is the worker's (drive-copy.ts).
 */
import { agencies, driveConnections, driveImportItems, driveImportJobs, platformAdmins, type DriveSource, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "./ai";
import { driveAccessToken, driveApi, DriveError, driveOAuthApp, DRIVE_FOLDER, DRIVE_RECONNECT, DRIVE_SHORTCUT, isDriveAccount, isDriveId, type DriveFile } from "./drive-api";
import { DRIVE_EXPORTS, driveSkipReason } from "./drive-copy";
import { UserFacingError } from "./errors";
import { r2Config } from "./r2";

type Fetch = typeof fetch;
type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** Imports need their own Google app and R2 (the worker copies straight into it). */
export const driveImportEnabled = (env: Record<string, string | undefined> = process.env) => !!driveOAuthApp(env) && !!r2Config(env);

/**
 * Internal only: the platform's own agency and its staff, or someone whose sign-in email is one of the connected accounts.
 * Runs as the person (RLS). What really guards it is that only the listed Google accounts can be connected.
 */
export async function canImportFromDrive(tx: UserTx, who: { userId: string; agencyId: string; agencyTeam: boolean; email?: string | null }): Promise<boolean> {
  if (!who.agencyTeam || !driveImportEnabled()) return false;
  if (isDriveAccount(who.email)) return true;
  const [agency] = await tx.select({ platform: agencies.isPlatform }).from(agencies).where(eq(agencies.id, who.agencyId));
  if (agency?.platform) return true;
  const [staff] = await tx.select({ id: platformAdmins.userId }).from(platformAdmins).where(eq(platformAdmins.userId, who.userId));
  return !!staff;
}

export type DriveConnection = { email: string; error: string | null };
export async function driveConnection(tx: UserTx, userId: string): Promise<DriveConnection | null> {
  const [c] = await tx.select({ email: driveConnections.googleEmail, error: driveConnections.lastError }).from(driveConnections).where(eq(driveConnections.userId, userId));
  // An account taken off the list stops working at once.
  return c && isDriveAccount(c.email) ? c : null;
}
export const saveDriveConnection = (tx: UserTx, grant: { email: string; refreshToken: string }) =>
  tx.execute(sql`select app.save_drive_connection(${grant.email}, ${encryptSecret(grant.refreshToken)})`);

/** Forgets the connection here, then at Google (best effort). Imports still running stop with it. */
export async function disconnectDrive(as: Run, service: Run, userId: string, deps: { fetch?: Fetch } = {}): Promise<void> {
  const [c] = await service((tx) => tx.execute<{ refresh_token_encrypted: string }>(sql`select * from app.drive_token(${userId}::uuid)`));
  await as((tx) => tx.delete(driveConnections).where(eq(driveConnections.userId, userId)));
  if (c) await (deps.fetch ?? fetch)(`https://oauth2.googleapis.com/revoke?${new URLSearchParams({ token: decryptSecret(c.refresh_token_encrypted) })}`, { method: "POST", signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
}

/** Drive with the signed-in person's own connection. `as` proves it's theirs: their own read of the row comes first. */
export async function openDrive(as: Run, service: Run, userId: string, deps: { fetch?: Fetch } = {}) {
  const mine = await as((tx) => driveConnection(tx, userId));
  if (!mine) throw new UserFacingError("Connect your Google account first.");
  const [c] = await service((tx) => tx.execute<{ refresh_token_encrypted: string }>(sql`select * from app.drive_token(${userId}::uuid)`));
  if (!c) throw new UserFacingError("Connect your Google account first.");
  const refresh = decryptSecret(c.refresh_token_encrypted);
  let token: string | null = null;
  return driveApi(
    async (fresh) => {
      if (token && !fresh) return token;
      try {
        return (token = (await driveAccessToken(refresh, deps)).token);
      } catch (error) {
        if (error instanceof DriveError && error.code === "token") await service((tx) => tx.execute(sql`select app.drive_connection_error(${userId}::uuid, ${DRIVE_RECONNECT})`));
        throw error;
      }
    },
    { ...deps, tries: 2 },
  );
}

export type DriveEntry = { id: string; name: string; folder: boolean; mime: string; sizeBytes: number | null; modifiedAt: string | null; savedAs: string | null; skip: string | null };
const toEntry = (f: DriveFile): DriveEntry => {
  const s = f.mimeType === DRIVE_SHORTCUT ? f.shortcutDetails : null;
  const real = s?.targetId && s.targetMimeType ? { ...f, id: s.targetId, mimeType: s.targetMimeType } : f;
  const folder = real.mimeType === DRIVE_FOLDER;
  return { id: real.id, name: f.name, folder, mime: real.mimeType, sizeBytes: f.size === undefined ? null : Number(f.size), modifiedAt: f.modifiedTime ?? null, savedAs: DRIVE_EXPORTS[real.mimeType]?.ext.toUpperCase() ?? null, skip: folder ? null : driveSkipReason(real) };
};

export type DriveView = { folderId: string } | { view: "shared" | "drives" } | { search: string };
/** One page of a folder ("root": My Drive), of what's shared with them, of their shared drives, or of a search by name. */
export async function browseDrive(api: ReturnType<typeof driveApi>, view: DriveView, pageToken?: string): Promise<{ entries: DriveEntry[]; next: string | null }> {
  if ("view" in view && view.view === "drives") {
    const { drives, next } = await api.sharedDrives(pageToken);
    return { entries: drives.map((d) => ({ id: d.id, name: d.name, folder: true, mime: DRIVE_FOLDER, sizeBytes: null, modifiedAt: null, savedAs: null, skip: null })), next };
  }
  const opts = { pageToken, pageSize: 100 };
  const page =
    "folderId" in view
      ? await api.children(view.folderId, opts)
      : "view" in view
        ? await api.list({ q: "sharedWithMe = true and trashed = false", orderBy: "sharedWithMeTime desc", ...opts })
        : await api.list({ q: `name contains '${view.search.replace(/[\\']/g, "\\$&").slice(0, 200)}' and trashed = false`, everywhere: true, ...opts });
  return { entries: page.files.map(toEntry), next: page.next };
}

/** Starts an import as the person (RLS: the agency's own team, with their own connected account). */
export async function startDriveImport(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: { sources: DriveSource[]; folderId: string | null }): Promise<string> {
  const mine = await driveConnection(tx, scope.userId);
  if (!mine) throw new UserFacingError("Connect your Google account first.");
  if (mine.error) throw new UserFacingError(mine.error);
  const seen = new Set<string>();
  const sources = input.sources
    .filter((s) => isDriveId(s.id) && !seen.has(s.id) && seen.add(s.id))
    .map((s) => ({ id: s.id, name: (s.name.trim() || "File").slice(0, 300), folder: !!s.folder, ...(s.key && /^[A-Za-z0-9_-]{1,100}$/.test(s.key) ? { key: s.key } : {}) }));
  if (!sources.length) throw new UserFacingError("Pick at least one file or folder.");
  if (sources.length > 200) throw new UserFacingError("Pick up to 200 at a time, or pick the folder they're in.");
  // Written out: only these columns may be set by a person (Drizzle's insert names them all).
  const [job] = await tx.execute<{ id: string }>(sql`insert into public.drive_import_jobs (agency_id, sub_account_id, created_by, google_email, folder_id, sources)
    values (${scope.agencyId}, ${scope.subAccountId}, ${scope.userId}, ${mine.email}, ${input.folderId}, ${JSON.stringify(sources)}::text::jsonb) returning id`);
  return job!.id;
}
export const cancelDriveImport = (tx: UserTx, jobId: string) => tx.execute(sql`select app.drive_cancel_import(${jobId}::uuid)`);

export type DriveImport = {
  id: string;
  status: (typeof driveImportJobs.$inferSelect)["status"];
  sources: DriveSource[];
  folderId: string | null;
  error: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
  /** Queued a while and no worker took it: the worker is probably not running. */
  waiting: boolean;
  files: { total: number; copied: number; skipped: number; failed: number; left: number };
  bytes: { total: number; done: number };
  current: string[];
};

/** An account's latest imports with how far they are, newest first (or just one). */
export async function listDriveImports(tx: UserTx, subAccountId: string, opts: { id?: string; limit?: number } = {}): Promise<DriveImport[]> {
  const jobs = await tx
    .select()
    .from(driveImportJobs)
    .where(and(eq(driveImportJobs.subAccountId, subAccountId), opts.id ? eq(driveImportJobs.id, opts.id) : undefined))
    .orderBy(desc(driveImportJobs.createdAt))
    .limit(opts.limit ?? 10);
  if (!jobs.length) return [];
  const i = driveImportItems;
  const rows = await tx
    .select({
      jobId: i.jobId,
      total: sql<number>`count(*)::int`,
      copied: sql<number>`count(*) filter (where ${i.status} = 'copied')::int`,
      skipped: sql<number>`count(*) filter (where ${i.status} = 'skipped')::int`,
      failed: sql<number>`count(*) filter (where ${i.status} = 'failed')::int`,
      // Only files that are copied (or will be) count towards the progress.
      bytes: sql<string>`coalesce(sum(greatest(${i.sizeBytes}, ${i.bytesDone})) filter (where ${i.status} in ('pending', 'copying', 'copied')), 0)`,
      done: sql<string>`coalesce(sum(${i.bytesDone}) filter (where ${i.status} in ('pending', 'copying', 'copied')), 0)`,
      current: sql<string[]>`coalesce((array_agg(${i.name}) filter (where ${i.status} = 'copying'))[1:3], '{}')`,
    })
    .from(i)
    .where(
      sql`${i.jobId} in (${sql.join(
        jobs.map((j) => sql`${j.id}::uuid`),
        sql`, `,
      )})`,
    )
    .groupBy(i.jobId);
  const by = new Map(rows.map((r) => [r.jobId, r]));
  return jobs.map((j) => {
    const r = by.get(j.id);
    const [total, copied, skipped, failed] = [r?.total ?? 0, r?.copied ?? 0, r?.skipped ?? 0, r?.failed ?? 0];
    return {
      id: j.id,
      status: j.status,
      sources: j.sources,
      folderId: j.folderId,
      error: j.error,
      createdAt: j.createdAt,
      startedAt: j.startedAt,
      finishedAt: j.finishedAt,
      waiting: j.status === "queued" && Date.now() - j.createdAt.getTime() > 2 * 60_000,
      files: { total, copied, skipped, failed, left: total - copied - skipped - failed },
      bytes: { total: Number(r?.bytes ?? 0), done: Number(r?.done ?? 0) },
      current: r?.current ?? [],
    };
  });
}

/** What became of an import's files, the ones that weren't copied first. */
export async function driveImportFiles(tx: UserTx, subAccountId: string, jobId: string, opts: { limit?: number; offset?: number; onlyProblems?: boolean } = {}) {
  const i = driveImportItems;
  return tx
    .select({ name: i.name, folder: i.folderPath, status: i.status, reason: i.reason, sizeBytes: i.sizeBytes, bytesDone: i.bytesDone, fileId: i.mediaAssetId })
    .from(i)
    .where(and(eq(i.subAccountId, subAccountId), eq(i.jobId, jobId), opts.onlyProblems ? sql`${i.status} in ('failed', 'skipped')` : undefined))
    .orderBy(sql`array_position(array['failed', 'skipped', 'copying', 'pending', 'copied'], ${i.status})`, i.folderPath, i.name, i.id)
    .limit(opts.limit ?? 200)
    .offset(opts.offset ?? 0);
}
