/**
 * Server only. The Google Ads API, called directly with ASR's own OAuth client (docs/GOOGLE_ADS.md): no Composio, and
 * no developer token. Google retired developer tokens on 9 September 2026 (access levels moved to the Google Cloud
 * project), so the `developer-token` header is sent only when GOOGLE_ADS_DEVELOPER_TOKEN is still set, and future API
 * versions that reject it just need that variable removed. Reporting only: nothing is ever written to Google.
 *
 * - OAuth client: GOOGLE_MARKETING_OAUTH_CLIENT_ID / GOOGLE_MARKETING_OAUTH_CLIENT_SECRET (scope `adwords`), kept apart
 *   from the Calendar / sign-in app so its verification isn't touched.
 * - API version: GOOGLE_ADS_API_VERSION (default v26).
 * - Refresh tokens are stored encrypted (encryptSecret); access tokens live only in this process's memory, never logged.
 */
import { createHash } from "node:crypto";

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const GOOGLE_ADS_SCOPES = ["https://www.googleapis.com/auth/adwords", "openid", "email"] as const;
export const googleAdsApiVersion = (env: Env = process.env) => (/^v\d{2,3}$/.test(env.GOOGLE_ADS_API_VERSION ?? "") ? env.GOOGLE_ADS_API_VERSION! : "v26");
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";

/** ASR's Google Ads OAuth client, or null when it isn't set up. */
export function googleMarketingApp(env: Env = process.env): { clientId: string; clientSecret: string } | null {
  const clientId = env.GOOGLE_MARKETING_OAUTH_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_MARKETING_OAUTH_CLIENT_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}
export const googleAdsEnabled = (env: Env = process.env) => !!googleMarketingApp(env);

/** 10 digits, whatever the dashes ("123-456-7890" → "1234567890"); null when it isn't a customer id. */
export function normalizeCustomerId(v: unknown): string | null {
  const s = String(v ?? "").replace(/[\s-]/g, "");
  return /^[0-9]{10}$/.test(s) ? s : null;
}
/** "1234567890" → "123-456-7890", as Google Ads shows it. */
export const formatCustomerId = (id: string) => (/^[0-9]{10}$/.test(id) ? `${id.slice(0, 3)}-${id.slice(3, 6)}-${id.slice(6)}` : id);

export type GoogleAdsErrorCode = "not_configured" | "token" | "no_access" | "rate_limited" | "bad_request" | "google_error";

/** A Google Ads failure with a message that is safe to show (never a token). */
export class GoogleAdsError extends Error {
  readonly code: GoogleAdsErrorCode;
  constructor(code: GoogleAdsErrorCode, message: string) {
    super(message);
    this.name = "GoogleAdsError";
    this.code = code;
  }
}

/** Turns a Google API error body into a GoogleAdsError. */
export function googleAdsErrorFrom(status: number, body: unknown): GoogleAdsError {
  const b = (Array.isArray(body) ? body[0] : body) as Row | undefined;
  const err = (b?.error ?? {}) as Row;
  const detail = Array.isArray(err.details) ? err.details.flatMap((d: Row) => (Array.isArray(d?.errors) ? d.errors : [])) : [];
  const first = detail[0] as Row | undefined;
  const codes = first?.errorCode ? Object.entries(first.errorCode as Row).map(([k, v]) => `${k}.${v}`) : [];
  const message = String(first?.message ?? err.message ?? `error ${status}`).slice(0, 240);
  const st = String(err.status ?? "");
  const code = codes.join(" ");
  if (status === 401 || st === "UNAUTHENTICATED" || /authenticationError|OAUTH_TOKEN/.test(code)) {
    return new GoogleAdsError("token", "Google sign-in for Google Ads has expired or was revoked. Reconnect Google Ads.");
  }
  if (status === 429 || st === "RESOURCE_EXHAUSTED" || /quotaError/.test(code)) {
    return new GoogleAdsError("rate_limited", "Google Ads is limiting requests right now. It will be tried again shortly.");
  }
  if (status === 403 || st === "PERMISSION_DENIED" || /authorizationError/.test(code)) {
    return new GoogleAdsError("no_access", `Google Ads refused access to this account: ${message}`);
  }
  if (status === 400 || st === "INVALID_ARGUMENT") return new GoogleAdsError("bad_request", `Google Ads: ${message}`);
  return new GoogleAdsError("google_error", `Google Ads: ${message}`);
}

const tokenCache = new Map<string, { token: string; expires: number }>();
const cacheKey = (refreshToken: string) => createHash("sha256").update(refreshToken).digest("hex");

/** A fresh access token for a refresh token (cached in memory until a minute before it runs out). */
export async function googleAccessToken(refreshToken: string, deps: { fetch?: Fetch; env?: Env; now?: number } = {}): Promise<string> {
  const app = googleMarketingApp(deps.env);
  if (!app) throw new GoogleAdsError("not_configured", "Google Ads isn't set up on this server yet.");
  const now = deps.now ?? Date.now();
  const key = cacheKey(refreshToken);
  const hit = tokenCache.get(key);
  if (hit && hit.expires > now + 60_000) return hit.token;
  const res = await (deps.fetch ?? fetch)(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, refresh_token: refreshToken, grant_type: "refresh_token" }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !data.access_token) {
    if (data.error === "invalid_grant" || data.error === "unauthorized_client" || res.status === 400 || res.status === 401) {
      throw new GoogleAdsError("token", "Google sign-in for Google Ads has expired or was revoked. Reconnect Google Ads.");
    }
    throw new GoogleAdsError("google_error", `Google sign-in failed (${res.status}).`);
  }
  tokenCache.set(key, { token: data.access_token, expires: now + (data.expires_in ?? 3600) * 1000 });
  return data.access_token;
}

/** Forgets cached access tokens (tests). */
export const clearGoogleAccessTokens = () => tokenCache.clear();

/** One Google Ads API client: a refresh token and, for accounts under a manager, the manager's id (login-customer-id). */
export class GoogleAdsClient {
  constructor(
    private readonly refreshToken: string,
    private readonly deps: { fetch?: Fetch; env?: Env; loginCustomerId?: string | null } = {},
  ) {}

  private get f() {
    return this.deps.fetch ?? fetch;
  }
  private get base() {
    return `https://googleads.googleapis.com/${googleAdsApiVersion(this.deps.env)}`;
  }

  /** The same sign-in through another manager account. */
  withLogin(loginCustomerId: string | null): GoogleAdsClient {
    return new GoogleAdsClient(this.refreshToken, { ...this.deps, loginCustomerId });
  }

  private async headers(): Promise<Record<string, string>> {
    const token = await googleAccessToken(this.refreshToken, { fetch: this.deps.fetch, env: this.deps.env });
    const h: Record<string, string> = { authorization: `Bearer ${token}`, "content-type": "application/json" };
    const login = normalizeCustomerId(this.deps.loginCustomerId);
    if (login) h["login-customer-id"] = login;
    // Optional: developer tokens are retired (Sep 2026); only sent while the variable is still set.
    const dev = (this.deps.env ?? process.env).GOOGLE_ADS_DEVELOPER_TOKEN?.trim();
    if (dev) h["developer-token"] = dev;
    return h;
  }

  private async call(url: string, init: RequestInit): Promise<unknown> {
    const res = await this.f(url, { ...init, headers: await this.headers(), signal: AbortSignal.timeout(60_000) });
    const body = await res.json().catch(() => null);
    if (!res.ok) throw googleAdsErrorFrom(res.status, body);
    return body;
  }

  /** The customer ids this sign-in can open directly (managers and plain accounts). */
  async listAccessibleCustomers(): Promise<string[]> {
    const body = (await this.call(`${this.base}/customers:listAccessibleCustomers`, { method: "GET" })) as { resourceNames?: string[] } | null;
    return (body?.resourceNames ?? []).map((r) => normalizeCustomerId(r.split("/").pop())).filter((x): x is string => !!x);
  }

  /** Runs a GAQL query with SearchStream and returns every result row. */
  async searchStream(customerId: string, query: string): Promise<Row[]> {
    const id = normalizeCustomerId(customerId);
    if (!id) throw new GoogleAdsError("bad_request", "That isn't a Google Ads customer id.");
    const body = await this.call(`${this.base}/customers/${id}/googleAds:searchStream`, { method: "POST", body: JSON.stringify({ query }) });
    const batches = Array.isArray(body) ? body : body ? [body] : [];
    return batches.flatMap((b: Row) => (Array.isArray(b?.results) ? b.results : []));
  }
}

export type GoogleAdsAccountInfo = {
  customerId: string;
  name: string;
  currency: string | null;
  timeZone: string | null;
  manager: boolean;
  /** The manager to send as login-customer-id when reading it (null: open it directly). */
  loginCustomerId: string | null;
};

const CUSTOMER_QUERY = "SELECT customer.id, customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.test_account FROM customer LIMIT 1";
const CLIENTS_QUERY =
  "SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.time_zone, customer_client.manager, customer_client.level, customer_client.status " +
  "FROM customer_client WHERE customer_client.level <= 3 AND customer_client.status = 'ENABLED'";

const str = (v: unknown) => (v == null || v === "" ? null : String(v));

/** A customer's name, currency and time zone. */
export async function googleAdsCustomer(client: GoogleAdsClient, customerId: string): Promise<GoogleAdsAccountInfo | null> {
  const [r] = await client.searchStream(customerId, CUSTOMER_QUERY);
  const c = (r?.customer ?? {}) as Row;
  const id = normalizeCustomerId(c.id ?? customerId);
  if (!id) return null;
  return { customerId: id, name: str(c.descriptiveName) ?? formatCustomerId(id), currency: str(c.currencyCode), timeZone: str(c.timeZone), manager: !!c.manager, loginCustomerId: null };
}

/** The (non-manager) client accounts under a manager account, read through it. */
export async function listManagerClients(client: GoogleAdsClient, managerId: string): Promise<GoogleAdsAccountInfo[]> {
  const rows = await client.withLogin(managerId).searchStream(managerId, CLIENTS_QUERY);
  const out: GoogleAdsAccountInfo[] = [];
  for (const r of rows) {
    const c = (r?.customerClient ?? {}) as Row;
    const id = normalizeCustomerId(c.id);
    if (!id || id === managerId || c.manager) continue;
    out.push({ customerId: id, name: str(c.descriptiveName) ?? formatCustomerId(id), currency: str(c.currencyCode), timeZone: str(c.timeZone), manager: false, loginCustomerId: managerId });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Every account a sign-in can report on: the customers it opens directly and, under each manager it opens, that
 * manager's client accounts (read through it). An account seen both ways is listed once, directly. At most 50
 * customers are looked up one by one.
 */
export async function listGoogleAdsAccounts(client: GoogleAdsClient): Promise<{ accounts: GoogleAdsAccountInfo[]; managers: GoogleAdsAccountInfo[] }> {
  const ids = (await client.listAccessibleCustomers()).slice(0, 50);
  const infos = (await Promise.all(ids.map((id) => googleAdsCustomer(client.withLogin(null), id).catch(() => null)))).filter((x): x is GoogleAdsAccountInfo => !!x);
  const managers = infos.filter((i) => i.manager);
  const byId = new Map<string, GoogleAdsAccountInfo>();
  for (const i of infos) if (!i.manager) byId.set(i.customerId, i);
  for (const m of managers) {
    const clients = await listManagerClients(client, m.customerId).catch(() => []);
    for (const c of clients) if (!byId.has(c.customerId)) byId.set(c.customerId, c);
  }
  return { accounts: [...byId.values()].sort((a, b) => a.name.localeCompare(b.name)), managers };
}
