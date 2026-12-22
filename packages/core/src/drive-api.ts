/**
 * Server only. Google Drive v3 for "Import from Google Drive" (docs/DRIVE-IMPORT.md): the internal OAuth app, and the few
 * read-only calls the app (browsing) and the worker (copying) make. Tokens are never logged.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { UserFacingError } from "./errors";

type Env = Record<string, string | undefined>;
type Fetch = typeof fetch;

export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.readonly";
export const DRIVE_CALLBACK_PATH = "/api/google-drive/callback";
/** The Google accounts that may be connected; DRIVE_IMPORT_ACCOUNTS (comma separated) replaces them. */
const DEFAULT_ACCOUNTS = "arhaan@asrmediapro.com,asrmediapro@gmail.com";

export function driveOAuthApp(env: Env = process.env): { clientId: string; clientSecret: string } | null {
  const clientId = env.GOOGLE_DRIVE_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_DRIVE_OAUTH_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}
export const driveAccounts = (env: Env = process.env) =>
  (env.DRIVE_IMPORT_ACCOUNTS?.trim() || DEFAULT_ACCOUNTS)
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
export const isDriveAccount = (email: string | null | undefined, env: Env = process.env) => !!email && driveAccounts(env).includes(email.trim().toLowerCase());

// ── Connecting ───────────────────────────────────────────────────────────────────────────────────────────────────

export type DriveState = { subAccountId: string; userId: string; folderId: string | null; exp: number; n: string };
const stateMac = (body: string) => {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  const key = createHmac("sha256", Buffer.from(raw, "base64")).update("google-drive-oauth-state").digest();
  return createHmac("sha256", key).update(body).digest("base64url");
};
/** The OAuth `state`: who started connecting and from which Library, signed, for 10 minutes. */
export function signDriveState(s: { subAccountId: string; userId: string; folderId: string | null }, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...s, exp: now + 10 * 60_000, n: randomBytes(8).toString("hex") })).toString("base64url");
  return `${body}.${stateMac(body)}`;
}
export function verifyDriveState(state: string, now = Date.now()): DriveState | null {
  const [body, sig] = state.split(".");
  if (!body || !sig) return null;
  const want = Buffer.from(stateMac(body));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as DriveState;
    return s.exp > now && typeof s.userId === "string" && typeof s.subAccountId === "string" ? s : null;
  } catch {
    return null;
  }
}

export function driveAuthorizeUrl(redirectUri: string, state: string, env: Env = process.env): string {
  const app = driveOAuthApp(env);
  if (!app) throw new UserFacingError("Google Drive imports aren't set up yet.");
  const p = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: `openid email ${DRIVE_SCOPE}`,
    access_type: "offline",
    prompt: "consent select_account",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

/** Swaps the consent code for a lasting connection. Only the listed Google accounts are accepted. */
export async function exchangeDriveCode(code: string, redirectUri: string, deps: { fetch?: Fetch; env?: Env } = {}): Promise<{ refreshToken: string; email: string }> {
  const env = deps.env ?? process.env;
  const app = driveOAuthApp(env);
  if (!app) throw new UserFacingError("Google Drive imports aren't set up yet.");
  const f = deps.fetch ?? fetch;
  const res = await f("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; scope?: string; id_token?: string; error?: string; error_description?: string };
  if (!res.ok || !data.access_token) throw new UserFacingError(`Google said: ${(data.error_description ?? data.error ?? `error ${res.status}`).slice(0, 200)}`);
  // The id_token comes straight from Google's token endpoint over TLS, so it isn't verified again here.
  let claims: { email?: string; email_verified?: boolean | string } = {};
  try {
    claims = JSON.parse(Buffer.from(data.id_token?.split(".")[1] ?? "", "base64url").toString()) as typeof claims;
  } catch {
    // No email: refused below.
  }
  const email = typeof claims.email === "string" ? claims.email.toLowerCase() : "";
  const verified = claims.email_verified === true || claims.email_verified === "true";
  if (!verified || !isDriveAccount(email, env)) {
    // Not one of ours: Google is told to forget it, and nothing is kept.
    await f(`https://oauth2.googleapis.com/revoke?${new URLSearchParams({ token: data.refresh_token ?? data.access_token })}`, { method: "POST", signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
    throw new UserFacingError(`${email || "That Google account"} can't be used for imports. Sign in with one of the team's own Google accounts.`);
  }
  if (data.scope && !data.scope.split(" ").includes(DRIVE_SCOPE)) throw new UserFacingError("Please tick “See and download all your Google Drive files” on Google's screen, then connect again.");
  if (!data.refresh_token) throw new UserFacingError("Google didn't give a lasting connection. Remove this app's access in your Google account's security settings, then connect again.");
  return { refreshToken: data.refresh_token, email };
}

// ── Reading Drive ────────────────────────────────────────────────────────────────────────────────────────────────

/** token: reconnect. missing: no such file, or this account can't open it. blocked: Google won't give the bytes. too_big: an export over 10 MB. busy: try again. */
export type DriveErrorCode = "token" | "missing" | "blocked" | "too_big" | "busy" | "other";
export class DriveError extends UserFacingError {
  constructor(
    message: string,
    readonly code: DriveErrorCode,
  ) {
    super(message);
  }
}
export const DRIVE_RECONNECT = "The Google connection has expired or was removed. Connect Google Drive again.";

export async function driveAccessToken(refreshToken: string, deps: { fetch?: Fetch; env?: Env } = {}): Promise<{ token: string; expiresAt: number }> {
  const app = driveOAuthApp(deps.env ?? process.env);
  if (!app) throw new DriveError("Google Drive imports aren't set up yet.", "other");
  const res = await (deps.fetch ?? fetch)("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: refreshToken, client_id: app.clientId, client_secret: app.clientSecret, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (res.ok && data.access_token) return { token: data.access_token, expiresAt: Date.now() + (data.expires_in ?? 3600) * 1000 };
  if (data.error === "invalid_grant") throw new DriveError(DRIVE_RECONNECT, "token");
  throw new DriveError(`Google didn't answer (error ${res.status}).`, "busy");
}

export const DRIVE_FOLDER = "application/vnd.google-apps.folder";
export const DRIVE_SHORTCUT = "application/vnd.google-apps.shortcut";

export type DriveFile = {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  md5Checksum?: string;
  modifiedTime?: string;
  resourceKey?: string;
  trashed?: boolean;
  capabilities?: { canDownload?: boolean };
  shortcutDetails?: { targetId?: string; targetMimeType?: string; targetResourceKey?: string };
  exportLinks?: Record<string, string>;
};
const FILE_FIELDS = "id,name,mimeType,size,md5Checksum,modifiedTime,resourceKey,trashed,capabilities(canDownload),shortcutDetails(targetId,targetMimeType,targetResourceKey)";
/** The same version means the same contents: Google's md5 of the bytes, else (Google Docs) when it was last changed. */
export const driveVersion = (f: Pick<DriveFile, "md5Checksum" | "modifiedTime">) => f.md5Checksum ?? f.modifiedTime ?? "";

const API = "https://www.googleapis.com/drive/v3";
const FILE_ID = /^[A-Za-z0-9_-]{5,200}$/;
export const isDriveId = (id: string) => FILE_ID.test(id);

/** A Drive or Docs link, or a bare id, as an id (and the key older shared links carry). */
export function driveIdOf(input: string): { id: string; resourceKey?: string } | null {
  const s = input.trim();
  if (/^[A-Za-z0-9_-]{15,200}$/.test(s)) return { id: s };
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !/^(drive|docs)\.google\.com$/.test(u.hostname)) return null;
  const id = /\/(?:folders|d)\/([A-Za-z0-9_-]{5,200})/.exec(u.pathname)?.[1] ?? u.searchParams.get("id");
  if (!id || !isDriveId(id)) return null;
  const key = u.searchParams.get("resourcekey");
  return key && /^[A-Za-z0-9_-]{1,100}$/.test(key) ? { id, resourceKey: key } : { id };
}

export type DriveApi = ReturnType<typeof driveApi>;

/** Ends a download when nothing arrives for a while, however long the whole of it takes. */
function idleTimer(ms: number) {
  let stop = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => stop.abort(new Error("nothing arrived")), ms);
  };
  return {
    start() {
      stop = new AbortController();
      arm();
      return stop.signal;
    },
    arm,
    end: () => clearTimeout(timer),
  };
}

/** Drive with one person's connection. Busy answers (429, 5xx, "rate limit") are tried again with growing pauses. */
export function driveApi(getToken: (fresh: boolean) => Promise<string>, deps: { fetch?: Fetch; sleep?: (ms: number) => Promise<void>; tries?: number } = {}) {
  const f = deps.fetch ?? fetch;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const tries = deps.tries ?? 5;
  /** Keys of files shared by an older kind of link, which Google asks for next to the id. */
  const keys = new Map<string, string>();
  const remember = (file: DriveFile) => {
    if (file.resourceKey) keys.set(file.id, file.resourceKey);
    const s = file.shortcutDetails;
    if (s?.targetId && s.targetResourceKey) keys.set(s.targetId, s.targetResourceKey);
    return file;
  };

  async function call(url: string, opts: { id?: string; range?: string; timeout?: number; idle?: ReturnType<typeof idleTimer>; signal?: AbortSignal } = {}): Promise<Response> {
    let fresh = false;
    for (let attempt = 1; ; attempt++) {
      opts.signal?.throwIfAborted();
      let res: Response;
      try {
        const headers: Record<string, string> = { authorization: `Bearer ${await getToken(fresh)}` };
        const key = opts.id && keys.get(opts.id);
        if (key) headers["x-goog-drive-resource-keys"] = `${opts.id}/${key}`;
        if (opts.range) headers.range = opts.range;
        const timeout = opts.idle ? opts.idle.start() : AbortSignal.timeout(opts.timeout ?? 60_000);
        res = await f(url, { headers, signal: opts.signal ? AbortSignal.any([opts.signal, timeout]) : timeout });
      } catch (error) {
        if (error instanceof DriveError && error.code !== "busy") throw error;
        if (attempt >= tries || opts.signal?.aborted) throw error instanceof DriveError ? error : new DriveError("Google Drive couldn't be reached.", "busy");
        await sleep(1000 * 2 ** (attempt - 1));
        continue;
      }
      if (res.ok) return res;
      const text = await res.text().catch(() => "");
      const reason = /"reason":\s*"([^"]+)"/.exec(text)?.[1] ?? "";
      if (res.status === 401) {
        if (fresh) throw new DriveError(DRIVE_RECONNECT, "token");
        fresh = true;
        continue;
      }
      if (reason === "exportSizeLimitExceeded") throw new DriveError("That Google file is too big to export.", "too_big");
      if (res.status === 429 || res.status >= 500 || /rateLimit|sharingRateLimit|backendError/i.test(reason)) {
        if (attempt >= tries) throw new DriveError(`Google Drive is busy (error ${res.status}).`, "busy");
        await sleep(1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 500));
        continue;
      }
      if (reason === "downloadQuotaExceeded") throw new DriveError("Too many people opened this file today, so Google won't let it be downloaded. Try again tomorrow", "blocked");
      if (reason === "cannotDownloadAbusiveFile") throw new DriveError("Google marked this file as harmful", "blocked");
      if (res.status === 404) throw new DriveError("Not found in Drive, or this Google account can't open it", "missing");
      if (res.status === 403) throw new DriveError("Its owner turned off downloading, or this Google account can't open it", "blocked");
      throw new DriveError(`Google Drive refused it (error ${res.status}).`, "other");
    }
  }
  const shared = "supportsAllDrives=true";

  return {
    async list(opts: { q: string; pageToken?: string; pageSize?: number; everywhere?: boolean; orderBy?: string }): Promise<{ files: DriveFile[]; next: string | null }> {
      const p = new URLSearchParams({
        q: opts.q,
        pageSize: String(opts.pageSize ?? 1000),
        fields: `nextPageToken,files(${FILE_FIELDS})`,
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
        spaces: "drive",
      });
      if (opts.everywhere) p.set("corpora", "allDrives");
      if (opts.orderBy) p.set("orderBy", opts.orderBy);
      if (opts.pageToken) p.set("pageToken", opts.pageToken);
      const data = (await (await call(`${API}/files?${p}`)).json()) as { files?: DriveFile[]; nextPageToken?: string };
      return { files: (data.files ?? []).map(remember), next: data.nextPageToken ?? null };
    },
    /** The files and folders in a folder. */
    children(folderId: string, opts: { pageToken?: string; pageSize?: number } = {}) {
      if (!isDriveId(folderId) && folderId !== "root") throw new DriveError("That isn't a Drive folder.", "missing");
      return this.list({ q: `'${folderId}' in parents and trashed = false`, orderBy: "folder,name_natural", ...opts });
    },
    async sharedDrives(pageToken?: string): Promise<{ drives: { id: string; name: string }[]; next: string | null }> {
      const p = new URLSearchParams({ pageSize: "100", fields: "nextPageToken,drives(id,name)", ...(pageToken ? { pageToken } : {}) });
      const data = (await (await call(`${API}/drives?${p}`)).json()) as { drives?: { id: string; name: string }[]; nextPageToken?: string };
      return { drives: data.drives ?? [], next: data.nextPageToken ?? null };
    },
    async get(id: string, resourceKey?: string, signal?: AbortSignal): Promise<DriveFile> {
      if (!isDriveId(id)) throw new DriveError("That isn't a Drive file.", "missing");
      if (resourceKey) keys.set(id, resourceKey);
      return remember((await (await call(`${API}/files/${id}?${shared}&fields=${encodeURIComponent(FILE_FIELDS)}`, { id, signal })).json()) as DriveFile);
    },
    /**
     * Bytes `start` to `end` (not included) of a file, read straight into one buffer. It may take as long as it needs
     * while bytes keep coming (`onBytes`); a minute without any ends it.
     */
    async range(id: string, start: number, end: number, signal?: AbortSignal, onBytes?: (n: number) => void): Promise<Uint8Array> {
      const idle = idleTimer(60_000);
      try {
        const res = await call(`${API}/files/${id}?${shared}&alt=media`, { id, range: `bytes=${start}-${end - 1}`, idle, signal });
        const all = Number(res.headers.get("content-length") ?? 0);
        // Google may answer a range over the whole of a small file with 200; anything else must be the part asked for.
        if (res.status !== 206 && !(res.status === 200 && start === 0 && all <= end)) {
          await res.body?.cancel().catch(() => undefined);
          throw new DriveError("Google Drive sent the wrong part of the file.", "busy");
        }
        const bytes = new Uint8Array(end - start);
        let at = 0;
        try {
          for await (const chunk of (res.body ?? []) as unknown as AsyncIterable<Uint8Array>) {
            if (at + chunk.length > bytes.length) throw new Error("too long");
            bytes.set(chunk, at);
            at += chunk.length;
            idle.arm();
            onBytes?.(chunk.length);
          }
        } catch {
          throw new DriveError("The connection to Google Drive dropped.", "busy");
        }
        if (at !== bytes.length) throw new DriveError("Google Drive sent only part of the file.", "busy");
        return bytes;
      } finally {
        idle.end();
      }
    },
    /** A Google Doc, Sheet or Slides as an Office file. Exports over 10 MB go through the link Google makes for browsers. */
    async export(id: string, mime: string, signal?: AbortSignal): Promise<AsyncIterable<Uint8Array>> {
      let res: Response;
      try {
        res = await call(`${API}/files/${id}/export?mimeType=${encodeURIComponent(mime)}`, { id, timeout: 600_000, signal });
      } catch (error) {
        if (!(error instanceof DriveError) || error.code !== "too_big") throw error;
        const { exportLinks } = (await (await call(`${API}/files/${id}?${shared}&fields=exportLinks`, { id, signal })).json()) as DriveFile;
        const link = exportLinks?.[mime];
        // The person's token goes to Google only.
        if (!link || !/^https:\/\/([a-z0-9-]+\.)*google\.com\//.test(link)) throw new DriveError("Google can't export this file: it's too big. Download it from Google yourself and upload it here", "blocked");
        res = await call(link, { id, timeout: 600_000, signal });
        // A sign-in or error page instead of the file.
        if (/text\/html/i.test(res.headers.get("content-type") ?? "")) {
          await res.body?.cancel().catch(() => undefined);
          throw new DriveError("Google can't export this file: it's too big. Download it from Google yourself and upload it here", "blocked");
        }
      }
      if (!res.body) throw new DriveError("Google Drive sent nothing.", "busy");
      return res.body as unknown as AsyncIterable<Uint8Array>;
    },
  };
}
