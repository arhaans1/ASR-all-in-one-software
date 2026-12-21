/**
 * Server only. Google Analytics (GA4) reporting (docs/GOOGLE_ANALYTICS.md): direct Google OAuth with ASR's own marketing
 * app (GOOGLE_MARKETING_OAUTH_CLIENT_ID / _SECRET, callback /api/google-analytics/callback), read-only scope
 * `analytics.readonly` plus `openid email`. Nothing is created in Google: an agency (once, for all its clients) or a
 * client account (its own) connects a Google account, then links a GA4 property that account can already see.
 *
 * Refresh tokens are encrypted (encryptSecret, APP_ENCRYPTION_KEY), never logged and never returned. The Admin API
 * (accountSummaries, data streams) and the Data API (runReport) are free.
 */
import { gaConnections, gaLinks, gaSync, subAccounts, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { decryptSecret, encryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

export const GA_SCOPES = ["openid", "email", "https://www.googleapis.com/auth/analytics.readonly"] as const;
const READONLY_SCOPE = "https://www.googleapis.com/auth/analytics.readonly";
export const GA_CALLBACK_PATH = "/api/google-analytics/callback";
export const AGENCY_GA_DENIED = "Ask your agency owner for the Connect Google Analytics permission.";
export const MANAGED_GA_DENIED = "Your agency manages Google Analytics for this account. Ask them to link your GA4 property.";
export const CLIENT_GA_DENIED = "Only admins can connect Google Analytics for this account.";
export const GA_CREATE_URL = "https://analytics.google.com/analytics/web/#/provision/create";

const ADMIN = "https://analyticsadmin.googleapis.com/v1beta";
const DATA = "https://analyticsdata.googleapis.com/v1beta";

/** The marketing OAuth app, when it's set up. */
export function gaOAuthApp(env: Env = process.env): { clientId: string; clientSecret: string } | null {
  const clientId = env.GOOGLE_MARKETING_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_MARKETING_OAUTH_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}
export const googleAnalyticsEnabled = (env: Env = process.env) => !!gaOAuthApp(env);

// ── OAuth state ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Who started connecting: a client account's own Google connection or the agency's, never both. */
type Target = { subAccountId: string; agencyId?: undefined } | { agencyId: string; subAccountId?: undefined };
export type GaState = Target & { userId: string; exp: number; n: string };
function stateKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("google-analytics-oauth-state").digest();
}
/** The OAuth `state`: which account (or agency) and person started connecting, signed, for 10 minutes. */
export function signGaState(s: Target & { userId: string }, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...s, exp: now + 10 * 60_000, n: randomBytes(8).toString("hex") })).toString("base64url");
  return `${body}.${createHmac("sha256", stateKey()).update(body).digest("base64url")}`;
}
export function verifyGaState(state: string, now = Date.now()): GaState | null {
  const [body, sig] = state.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", stateKey()).update(body).digest("base64url");
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as GaState;
    const one = (typeof s.subAccountId === "string") !== (typeof s.agencyId === "string");
    return s.exp > now && one && typeof s.userId === "string" ? s : null;
  } catch {
    return null;
  }
}

/** Google's consent screen: offline access (a refresh token), always asking, so a reconnect gets a fresh one. */
export function gaAuthorizeUrl(redirectUri: string, state: string, env: Env = process.env): string {
  const app = gaOAuthApp(env);
  if (!app) throw new UserFacingError("Google Analytics isn't set up yet.");
  const p = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GA_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

export type GaGrant = { refreshToken: string; accessToken: string; email: string | null; googleUserId: string | null };

/** The id_token's claims. It comes straight from Google's token endpoint over TLS, so it isn't verified again here. */
function idTokenClaims(idToken: unknown): { email?: string; sub?: string } {
  if (typeof idToken !== "string") return {};
  try {
    return JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString()) as { email?: string; sub?: string };
  } catch {
    return {};
  }
}

/** Swaps the consent code for tokens. Nothing is stored here and no token is logged. */
export async function exchangeGaCode(code: string, redirectUri: string, deps: { fetch?: Fetch; env?: Env } = {}): Promise<GaGrant> {
  const app = gaOAuthApp(deps.env ?? process.env);
  if (!app) throw new UserFacingError("Google Analytics isn't set up yet.");
  const res = await (deps.fetch ?? fetch)("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; scope?: string; id_token?: string; error_description?: string; error?: string };
  if (!res.ok || !data.access_token) throw new UserFacingError(`Google said: ${(data.error_description ?? data.error ?? `error ${res.status}`).slice(0, 200)}`);
  if (data.scope && !data.scope.split(" ").includes(READONLY_SCOPE)) throw new UserFacingError("Please tick “See your Google Analytics data” on Google's screen, then connect again.");
  if (!data.refresh_token) throw new UserFacingError("Google didn't give a lasting connection. Remove ASR's access in your Google account's security settings, then connect again.");
  const claims = idTokenClaims(data.id_token);
  return {
    refreshToken: data.refresh_token,
    accessToken: data.access_token,
    email: typeof claims.email === "string" ? claims.email.slice(0, 320) : null,
    googleUserId: typeof claims.sub === "string" && /^[0-9]{1,40}$/.test(claims.sub) ? claims.sub : null,
  };
}

/** Revokes a token at Google (best effort: disconnecting here never waits on it). */
export async function revokeGaToken(token: string, deps: { fetch?: Fetch } = {}) {
  await (deps.fetch ?? fetch)(`https://oauth2.googleapis.com/revoke?${new URLSearchParams({ token })}`, { method: "POST", signal: AbortSignal.timeout(10_000) }).catch(() => undefined);
}

// ── Google API client ────────────────────────────────────────────────────────────────────────────────────────────────

export type GaErrorCode = "token" | "no_access" | "rate_limited" | "invalid" | "other";
export class GaError extends UserFacingError {
  constructor(
    message: string,
    readonly code: GaErrorCode,
  ) {
    super(message);
  }
}

/** A short-lived access token from a refresh token. A revoked or expired connection is a "token" error. */
export async function gaAccessToken(refreshToken: string, deps: { fetch?: Fetch; env?: Env } = {}): Promise<string> {
  const app = gaOAuthApp(deps.env ?? process.env);
  if (!app) throw new GaError("Google Analytics isn't set up yet.", "token");
  const res = await (deps.fetch ?? fetch)("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ refresh_token: refreshToken, client_id: app.clientId, client_secret: app.clientSecret, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string };
  if (res.ok && data.access_token) return data.access_token;
  if (data.error === "invalid_grant" || res.status === 400 || res.status === 401) throw new GaError("The Google connection has expired or was removed. Connect Google Analytics again.", "token");
  throw new GaError(`Google didn't answer (error ${res.status}). It will be tried again.`, res.status === 429 ? "rate_limited" : "other");
}

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export class GaClient {
  constructor(
    private readonly accessToken: string,
    private readonly f: Fetch = fetch,
  ) {}

  async request<T = Json>(url: string, body?: unknown): Promise<T> {
    const res = await this.f(url, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${this.accessToken}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(30_000),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; status?: string } };
    if (res.ok && !(data as Json).error) return data;
    const status = (data as Json).error?.status as string | undefined;
    const message = String((data as Json).error?.message ?? `error ${res.status}`).slice(0, 200);
    if (res.status === 429 || status === "RESOURCE_EXHAUSTED") throw new GaError("Google Analytics' quota is used up for now. It will be tried again shortly.", "rate_limited");
    if (res.status === 401 || status === "UNAUTHENTICATED") throw new GaError("The Google connection has expired or was removed. Connect Google Analytics again.", "token");
    if (res.status === 403 || res.status === 404 || status === "PERMISSION_DENIED") throw new GaError("This Google account can't read that GA4 property any more (it needs at least Viewer access).", "no_access");
    if (res.status === 400 || status === "INVALID_ARGUMENT") throw new GaError(`Google Analytics said: ${message}`, "invalid");
    throw new GaError(`Google Analytics said: ${message}`, "other");
  }
}

/** A client for a refresh token (decrypts it, gets an access token). */
export async function gaClientFor(encryptedRefreshToken: string, deps: { fetch?: Fetch } = {}): Promise<GaClient> {
  const f = deps.fetch ?? fetch;
  return new GaClient(await gaAccessToken(decryptSecret(encryptedRefreshToken), { fetch: f }), f);
}

export type GaPropertySummary = { propertyId: string; propertyName: string; accountName: string; accountId: string };

/** Every GA4 property the Google account can see (at least Viewer), by Analytics account. */
export async function listGaProperties(client: GaClient): Promise<GaPropertySummary[]> {
  const out: GaPropertySummary[] = [];
  let pageToken = "";
  for (let page = 0; page < 20; page++) {
    const data = await client.request<{ accountSummaries?: Json[]; nextPageToken?: string }>(`${ADMIN}/accountSummaries?${new URLSearchParams({ pageSize: "200", ...(pageToken ? { pageToken } : {}) })}`);
    for (const a of data.accountSummaries ?? []) {
      for (const p of (a.propertySummaries ?? []) as Json[]) {
        const id = String(p.property ?? "").replace(/^properties\//, "");
        if (!/^[0-9]{1,20}$/.test(id)) continue;
        if (p.propertyType && p.propertyType !== "PROPERTY_TYPE_ORDINARY") continue;
        out.push({ propertyId: id, propertyName: String(p.displayName ?? id).slice(0, 200), accountName: String(a.displayName ?? "").slice(0, 200), accountId: String(a.account ?? "").replace(/^accounts\//, "") });
      }
    }
    if (!data.nextPageToken) break;
    pageToken = data.nextPageToken;
  }
  return out.sort((a, b) => a.accountName.localeCompare(b.accountName) || a.propertyName.localeCompare(b.propertyName));
}

export type GaPropertyDetails = { timeZone: string | null; currency: string | null; measurementId: string | null; displayName: string | null };

/** The property's time zone and currency, and the Measurement ID (G-…) of its first web data stream. */
export async function gaPropertyDetails(client: GaClient, propertyId: string): Promise<GaPropertyDetails> {
  const [p, streams] = await Promise.all([
    client.request<Json>(`${ADMIN}/properties/${propertyId}`).catch(() => ({}) as Json),
    client.request<{ dataStreams?: Json[] }>(`${ADMIN}/properties/${propertyId}/dataStreams?pageSize=50`).catch(() => ({ dataStreams: [] as Json[] })),
  ]);
  const web = (streams.dataStreams ?? []).find((s) => s.type === "WEB_DATA_STREAM" && /^G-[A-Z0-9]{4,20}$/.test(String(s.webStreamData?.measurementId ?? "")));
  const currency = typeof p.currencyCode === "string" && /^[A-Z]{3}$/.test(p.currencyCode) ? p.currencyCode : null;
  return {
    timeZone: typeof p.timeZone === "string" ? p.timeZone.slice(0, 64) : null,
    currency,
    measurementId: web ? String(web.webStreamData.measurementId) : null,
    displayName: typeof p.displayName === "string" ? p.displayName.slice(0, 200) : null,
  };
}

/** The Data API's runReport batch (at most 5 requests per call). */
export function gaBatchRunReports(client: GaClient, propertyId: string, requests: Json[]) {
  return client.request<{ reports?: Json[] }>(`${DATA}/properties/${propertyId}:batchRunReports`, { requests });
}

// ── Connections and links (as the person: RLS) ───────────────────────────────────────────────────────────────────────

export type AgencyGaConnection = { googleEmail: string | null; updatedAt: Date } | null;

export async function getAgencyGaConnection(tx: UserTx, agencyId: string): Promise<AgencyGaConnection> {
  const [r] = await tx.select({ googleEmail: gaConnections.googleEmail, updatedAt: gaConnections.updatedAt }).from(gaConnections).where(eq(gaConnections.agencyId, agencyId));
  return r ?? null;
}

/** The agency's Google connection, replacing an older one. The agency's owners and "Connect Google Analytics" (RLS: app.can_agency_ga). */
export async function saveAgencyGaLogin(tx: UserTx, scope: { agencyId: string; userId: string }, grant: GaGrant): Promise<void> {
  const values = { encryptedRefreshToken: encryptSecret(grant.refreshToken), googleEmail: grant.email, googleUserId: grant.googleUserId, createdBy: scope.userId };
  await tx
    .insert(gaConnections)
    .values({ agencyId: scope.agencyId, ...values })
    .onConflictDoUpdate({ target: gaConnections.agencyId, set: values })
    .catch((error: unknown) => {
      if (isPermissionDenied(error)) throw new UserFacingError(AGENCY_GA_DENIED);
      throw error;
    });
}

/** Removes the agency's Google connection (and revokes it at Google). Properties linked with it stay linked but stop syncing. */
export async function removeAgencyGaConnection(tx: UserTx, agencyId: string, deps: { fetch?: Fetch } = {}): Promise<void> {
  const [cred] = await credentials(tx, sql`select encrypted_refresh_token from app.get_agency_ga_credentials(${agencyId}::uuid)`, AGENCY_GA_DENIED);
  const rows = await tx.delete(gaConnections).where(eq(gaConnections.agencyId, agencyId)).returning({ agencyId: gaConnections.agencyId });
  if (!rows[0]) throw new UserFacingError(AGENCY_GA_DENIED);
  if (cred?.encrypted_refresh_token) await revokeGaToken(decryptSecret(cred.encrypted_refresh_token), deps);
}

async function credentials(tx: UserTx, query: ReturnType<typeof sql>, denied: string) {
  try {
    return [...(await tx.execute<{ encrypted_refresh_token: string | null }>(query))];
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(denied);
    throw error;
  }
}

/** A client for the agency's Google connection (null: not connected). Needs app.can_agency_ga. */
export async function agencyGaClient(tx: UserTx, agencyId: string, deps: { fetch?: Fetch } = {}): Promise<GaClient | null> {
  const [cred] = await credentials(tx, sql`select encrypted_refresh_token from app.get_agency_ga_credentials(${agencyId}::uuid)`, AGENCY_GA_DENIED);
  return cred?.encrypted_refresh_token ? gaClientFor(cred.encrypted_refresh_token, deps) : null;
}

/** A client for the client account's own Google connection (null: none). Needs app.can_client_ga. */
export async function clientGaClient(tx: UserTx, subAccountId: string, deps: { fetch?: Fetch } = {}): Promise<GaClient | null> {
  const [cred] = await credentials(tx, sql`select encrypted_refresh_token from app.get_client_ga_credentials(${subAccountId}::uuid)`, CLIENT_GA_DENIED);
  return cred?.encrypted_refresh_token ? gaClientFor(cred.encrypted_refresh_token, deps) : null;
}

/**
 * Whether the person may change this client account's Google Analytics link (app.can_client_ga): the agency's GA people,
 * or a self-managed account's own admins. `managed`: the agency manages it (the client's people see why not).
 */
export async function gaClientAccess(tx: UserTx, subAccountId: string): Promise<{ allowed: boolean; managed: boolean }> {
  const [r] = await tx.execute<{ ok: boolean; managed: boolean }>(
    sql`select app.can_client_ga(${subAccountId}::uuid) as ok, coalesce((select management = 'managed' from public.sub_accounts where id = ${subAccountId}::uuid), true) as managed`,
  );
  return { allowed: r?.ok === true, managed: r?.managed !== false };
}

export async function assertClientGa(tx: UserTx, subAccountId: string) {
  const a = await gaClientAccess(tx, subAccountId);
  if (!a.allowed) throw new UserFacingError(a.managed ? MANAGED_GA_DENIED : CLIENT_GA_DENIED);
}

export type GaLink = {
  id: string;
  subAccountId: string;
  source: "agency" | "client";
  googleEmail: string | null;
  propertyId: string | null;
  propertyName: string | null;
  accountName: string | null;
  timeZone: string | null;
  currency: string | null;
  measurementId: string | null;
  updatedAt: Date;
};
const linkColumns = {
  id: gaLinks.id,
  subAccountId: gaLinks.subAccountId,
  source: gaLinks.source,
  googleEmail: gaLinks.googleEmail,
  propertyId: gaLinks.propertyId,
  propertyName: gaLinks.propertyName,
  accountName: gaLinks.accountName,
  timeZone: gaLinks.timeZone,
  currency: gaLinks.currency,
  measurementId: gaLinks.measurementId,
  updatedAt: gaLinks.updatedAt,
};

/** The client account's GA link (RLS: Reporting, or the agency's GA people), or null. */
export async function getGaLink(tx: UserTx, subAccountId: string): Promise<GaLink | null> {
  const [r] = await tx.select(linkColumns).from(gaLinks).where(eq(gaLinks.subAccountId, subAccountId));
  return (r as GaLink | undefined) ?? null;
}

/** Every client account of the agency with its GA link (or none), for the agency page. Only accounts the person can see. */
export async function listAgencyGaLinks(tx: UserTx, agencyId: string): Promise<{ subAccountId: string; name: string; management: string; link: GaLink | null }[]> {
  const rows = await tx
    .select({ subAccountId: subAccounts.id, name: subAccounts.name, management: subAccounts.management, link: linkColumns })
    .from(subAccounts)
    .leftJoin(gaLinks, eq(gaLinks.subAccountId, subAccounts.id))
    .where(and(eq(subAccounts.agencyId, agencyId), sql`${subAccounts.deletedAt} is null`))
    .orderBy(subAccounts.name);
  return rows.map((r) => ({ subAccountId: r.subAccountId, name: r.name, management: r.management, link: r.link?.id ? (r.link as GaLink) : null }));
}

function linkDenied(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError(CLIENT_GA_DENIED);
  throw error;
}

/**
 * Saves the client account's own Google connection (encrypted). A property already linked stays when the new account can
 * still see it; otherwise it's unlinked (and its stored numbers go). Returns the properties the account sees.
 */
export async function saveClientGaLogin(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, grant: GaGrant, deps: { fetch?: Fetch } = {}): Promise<GaPropertySummary[]> {
  await assertClientGa(tx, scope.subAccountId);
  const properties = await listGaProperties(new GaClient(grant.accessToken, deps.fetch ?? fetch));
  const current = await getGaLink(tx, scope.subAccountId);
  const keep = current?.propertyId && properties.some((p) => p.propertyId === current.propertyId);
  const values = {
    source: "client",
    encryptedRefreshToken: encryptSecret(grant.refreshToken),
    googleEmail: grant.email,
    ...(keep ? {} : { propertyId: null, propertyName: null, accountName: null, timeZone: null, currency: null, measurementId: null }),
  };
  await tx
    .insert(gaLinks)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, createdBy: scope.userId, ...values })
    .onConflictDoUpdate({ target: gaLinks.subAccountId, set: values })
    .catch(linkDenied);
  return properties;
}

/**
 * Links a GA4 property to a client account, read with the agency's connection or the client's own: only one that
 * connection can see. Reads its time zone, currency and web stream's Measurement ID. Linking with the agency's
 * connection drops the client's own (one connection per account).
 */
export async function linkGaProperty(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: { propertyId: string; source: "agency" | "client" }, client: GaClient | null): Promise<GaLink> {
  await assertClientGa(tx, scope.subAccountId);
  const propertyId = String(input.propertyId ?? "").replace(/^properties\//, "").trim();
  if (!/^[0-9]{1,20}$/.test(propertyId)) throw new UserFacingError("Pick a GA4 property.");
  if (!client) throw new UserFacingError(input.source === "agency" ? "Connect the agency's Google account first." : "Connect Google Analytics first.");
  const visible = (await listGaProperties(client)).find((p) => p.propertyId === propertyId);
  if (!visible) throw new UserFacingError("This Google account can't see that GA4 property. Give it Viewer access in Google Analytics first.");
  const details = await gaPropertyDetails(client, propertyId);
  const values = {
    source: input.source,
    ...(input.source === "agency" ? { encryptedRefreshToken: null, googleEmail: null } : {}),
    propertyId,
    propertyName: details.displayName ?? visible.propertyName,
    accountName: visible.accountName || null,
    timeZone: details.timeZone,
    currency: details.currency,
    measurementId: details.measurementId,
  };
  if (input.source === "client") {
    const current = await getGaLink(tx, scope.subAccountId);
    if (current?.source !== "client") throw new UserFacingError("Connect Google Analytics first.");
  }
  const [row] = await tx
    .insert(gaLinks)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, createdBy: scope.userId, ...values })
    .onConflictDoUpdate({ target: gaLinks.subAccountId, set: values })
    .returning(linkColumns)
    .catch(linkDenied);
  return row as GaLink;
}

/** Unlinks the property (its stored numbers go). A client's own Google connection stays, so another can be picked. */
export async function unlinkGaProperty(tx: UserTx, subAccountId: string): Promise<void> {
  await assertClientGa(tx, subAccountId);
  const current = await getGaLink(tx, subAccountId);
  if (!current) return;
  if (current.source === "agency") await tx.delete(gaLinks).where(eq(gaLinks.subAccountId, subAccountId)).catch(linkDenied);
  else await tx.update(gaLinks).set({ propertyId: null, propertyName: null, accountName: null, timeZone: null, currency: null, measurementId: null }).where(eq(gaLinks.subAccountId, subAccountId)).catch(linkDenied);
}

/** Removes the client account's own Google connection and its link (and revokes it at Google). */
export async function disconnectClientGa(tx: UserTx, subAccountId: string, deps: { fetch?: Fetch } = {}): Promise<void> {
  await assertClientGa(tx, subAccountId);
  const [cred] = await credentials(tx, sql`select encrypted_refresh_token from app.get_client_ga_credentials(${subAccountId}::uuid)`, CLIENT_GA_DENIED);
  await tx.delete(gaLinks).where(eq(gaLinks.subAccountId, subAccountId)).catch(linkDenied);
  if (cred?.encrypted_refresh_token) await revokeGaToken(decryptSecret(cred.encrypted_refresh_token), deps);
}

/** The sync state of every client account's linked property in the agency (RLS: Reporting in each), by client account. */
export async function listAgencyGaSync(tx: UserTx, agencyId: string): Promise<Map<string, { propertyId: string; syncedAt: Date | null; error: string | null }>> {
  const rows = await tx.select({ subAccountId: gaSync.subAccountId, propertyId: gaSync.propertyId, syncedAt: gaSync.syncedAt, error: gaSync.error }).from(gaSync).where(eq(gaSync.agencyId, agencyId));
  return new Map(rows.map((r) => [r.subAccountId, r]));
}
