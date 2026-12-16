/**
 * Server only. Facebook Login for Business for the Meta Ads launcher (docs/META_ADS.md "Connecting"): a client account
 * connects its own ad account, Page and Instagram identity with the ASR Media Pro app (SOCIAL_META_APP_ID / _SECRET,
 * falling back to META_APP_ID / _SECRET). With META_ADS_LOGIN_CONFIG_ID set, the dialog uses that Login for Business
 * configuration; without it, the classic permission list. Until Meta's App Review approves ads_management, only people
 * with a role on the app (and ad accounts in its business portfolio) can finish it.
 */
import { metaAdLinks, metaConnections, type UserTx } from "@asr/db";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { encryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";
import { AGENCY_META_DENIED, listAdAccounts, MetaClient, pruneClientAccounts } from "./meta-ads";
import { socialMetaApp } from "./social";

type Fetch = typeof fetch;

export const META_ADS_SCOPES = ["ads_management", "ads_read", "pages_show_list", "pages_read_engagement", "instagram_basic", "business_management"] as const;
const graphVersion = (env: Record<string, string | undefined> = process.env) => env.META_GRAPH_VERSION || "v27.0";

/** Whether Facebook Login for Meta Ads can be offered (the app is set up). */
export const metaAdsLoginEnabled = (env: Record<string, string | undefined> = process.env) => !!socialMetaApp(env);

/** Who started connecting: a client account's own connection (subAccountId) or the agency's (agencyId), never both. */
type Target = { subAccountId: string; agencyId?: undefined } | { agencyId: string; subAccountId?: undefined };
type State = Target & { userId: string; exp: number; n: string };
function stateKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("meta-ads-oauth-state").digest();
}
/** The OAuth `state`: which account (or agency) and person started connecting, signed, for 10 minutes. */
export function signMetaAdsState(s: Target & { userId: string }, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...s, exp: now + 10 * 60_000, n: randomBytes(8).toString("hex") })).toString("base64url");
  return `${body}.${createHmac("sha256", stateKey()).update(body).digest("base64url")}`;
}
export function verifyMetaAdsState(state: string, now = Date.now()): State | null {
  const [body, sig] = state.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", stateKey()).update(body).digest("base64url");
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as State;
    const one = (typeof s.subAccountId === "string") !== (typeof s.agencyId === "string");
    return s.exp > now && one && typeof s.userId === "string" ? s : null;
  } catch {
    return null;
  }
}

/**
 * The Facebook Login for Business dialog. `refresh` re-opens it for someone already connected with auth_type=reauthorize
 * (rerequest only showed "continue with your previous settings?", whose Continue skips the asset picker), so they can tick
 * ad accounts, Pages and Instagram accounts added to their business portfolio since. If Facebook still shows that screen,
 * its Edit settings button opens the picker; the settings page says so next to the button.
 */
export function metaAdsAuthorizeUrl(redirectUri: string, state: string, env: Record<string, string | undefined> = process.env, opts: { refresh?: boolean } = {}): string {
  const app = socialMetaApp(env);
  if (!app) throw new UserFacingError("Facebook Login isn't set up for Meta Ads yet.");
  const configId = env.META_ADS_LOGIN_CONFIG_ID?.trim();
  const p = new URLSearchParams({ client_id: app.appId, redirect_uri: redirectUri, state, response_type: "code" });
  if (configId && /^\d{1,30}$/.test(configId)) {
    p.set("config_id", configId);
    // A configuration that issues business system-user tokens needs the code flow explicitly.
    p.set("override_default_response_type", "true");
  } else {
    p.set("scope", META_ADS_SCOPES.join(","));
  }
  if (opts.refresh) p.set("auth_type", "reauthorize");
  return `https://www.facebook.com/${graphVersion(env)}/dialog/oauth?${p}`;
}

async function graphJson<T>(url: string, f: Fetch): Promise<T> {
  const res = await f(url, { signal: AbortSignal.timeout(20_000) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; error_user_msg?: string } };
  if (!res.ok || data.error) throw new UserFacingError(`Facebook said: ${(data.error?.error_user_msg ?? data.error?.message ?? `error ${res.status}`).slice(0, 200)}`);
  return data;
}

export type MetaAdsGrant = { token: string; expiresAt: Date | null; metaUserId: string | null };

/**
 * Swaps the login code for a token: a business system-user token (never expires) as it is, or a user token made
 * long-lived (about 60 days). Nothing is stored here and no token is logged.
 */
export async function exchangeMetaAdsCode(code: string, redirectUri: string, deps: { fetch?: Fetch; now?: Date; env?: Record<string, string | undefined> } = {}): Promise<MetaAdsGrant> {
  const f = deps.fetch ?? fetch;
  const env = deps.env ?? process.env;
  const app = socialMetaApp(env);
  if (!app) throw new UserFacingError("Facebook Login isn't set up for Meta Ads yet.");
  const base = `https://graph.facebook.com/${graphVersion(env)}`;
  const now = deps.now ?? new Date();
  const first = await graphJson<{ access_token: string; expires_in?: number }>(
    `${base}/oauth/access_token?${new URLSearchParams({ client_id: app.appId, client_secret: app.appSecret, redirect_uri: redirectUri, code })}`,
    f,
  );
  let token = first.access_token;
  let expiresIn = first.expires_in ?? null;
  // Business system-user tokens don't expire and can't be exchanged; user tokens are made long-lived.
  if (expiresIn) {
    const long = await graphJson<{ access_token: string; expires_in?: number }>(
      `${base}/oauth/access_token?${new URLSearchParams({ grant_type: "fb_exchange_token", client_id: app.appId, client_secret: app.appSecret, fb_exchange_token: token })}`,
      f,
    ).catch(() => null);
    if (long?.access_token) {
      token = long.access_token;
      expiresIn = long.expires_in ?? 60 * 24 * 3600;
    }
  }
  const proof = createHmac("sha256", app.appSecret).update(token).digest("hex");
  const me = await graphJson<{ id?: string }>(`${base}/me?${new URLSearchParams({ fields: "id", access_token: token, appsecret_proof: proof })}`, f).catch(() => ({ id: undefined }));
  return { token, expiresAt: expiresIn ? new Date(now.getTime() + expiresIn * 1000) : null, metaUserId: me.id && /^\d{1,40}$/.test(me.id) ? me.id : null };
}

/**
 * Saves the login token as the account's own Meta connection (encrypted). Ad accounts linked through it stay when the
 * new token can still see them; the others are unlinked. Returns how many ad accounts the token sees.
 */
export async function saveMetaAdsLogin(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, grant: MetaAdsGrant, deps: { fetch?: Fetch } = {}): Promise<number> {
  const app = socialMetaApp();
  const accounts = await listAdAccounts(new MetaClient(grant.token, app?.appSecret ?? null, deps.fetch ?? fetch), true);
  const values = {
    encryptedToken: encryptSecret(grant.token),
    tokenHint: grant.token.slice(-4),
    tokenSource: "facebook_login",
    tokenExpiresAt: grant.expiresAt,
    metaUserId: grant.metaUserId,
  };
  await tx
    .insert(metaAdLinks)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, createdBy: scope.userId, ...values })
    .onConflictDoUpdate({ target: metaAdLinks.subAccountId, set: values })
    .catch((error: unknown) => {
      if (isPermissionDenied(error)) throw new UserFacingError("Only admins can connect Meta for this account.");
      throw error;
    });
  // Ad accounts linked through the client's own connection stay while the new token can still see them.
  await pruneClientAccounts(tx, scope.subAccountId, accounts.map((a) => a.id));
  return accounts.length;
}

/**
 * Saves the login token as the agency's own Meta connection (encrypted), in place of any system user token. The agency's
 * owners and roles with "Connect Meta and link ad accounts" (RLS: app.can_agency_meta). A user token lasts about 60 days;
 * the Meta Ads page shows when it runs out. Returns how many ad accounts the token sees.
 */
export async function saveAgencyMetaLogin(tx: UserTx, scope: { agencyId: string; userId: string }, grant: MetaAdsGrant, deps: { fetch?: Fetch } = {}): Promise<number> {
  const app = socialMetaApp();
  const accounts = await listAdAccounts(new MetaClient(grant.token, app?.appSecret ?? null, deps.fetch ?? fetch), true);
  const values = {
    encryptedToken: encryptSecret(grant.token),
    encryptedAppSecret: null,
    tokenHint: grant.token.slice(-4),
    tokenSource: "facebook_login",
    tokenExpiresAt: grant.expiresAt,
    metaUserId: grant.metaUserId,
    createdBy: scope.userId,
  };
  await tx
    .insert(metaConnections)
    .values({ agencyId: scope.agencyId, ...values })
    .onConflictDoUpdate({ target: metaConnections.agencyId, set: values })
    .catch((error: unknown) => {
      if (isPermissionDenied(error)) throw new UserFacingError(AGENCY_META_DENIED);
      throw error;
    });
  return accounts.length;
}
