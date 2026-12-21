/**
 * Server only. Google sign-in for Google Ads (docs/GOOGLE_ADS.md "Connecting"): the agency connects ASR's Manager (MCC)
 * account, or a client account connects its own Google Ads sign-in. Direct OAuth with ASR's own client
 * (GOOGLE_MARKETING_OAUTH_CLIENT_ID / _SECRET), callback /api/google-ads/callback, scope `adwords` + `openid email`.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { UserFacingError } from "./errors";
import { GOOGLE_ADS_SCOPES, GOOGLE_TOKEN_URL, googleMarketingApp } from "./google-ads";

type Fetch = typeof fetch;
type Env = Record<string, string | undefined>;

/** Who started connecting: a client account's own connection (subAccountId) or the agency's (agencyId), never both. */
type Target = { subAccountId: string; agencyId?: undefined } | { agencyId: string; subAccountId?: undefined };
export type GoogleAdsState = Target & { userId: string; exp: number; n: string };

function stateKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("google-ads-oauth-state").digest();
}

/** The OAuth `state`: which account (or agency) and person started connecting, signed, for 10 minutes. */
export function signGoogleAdsState(s: Target & { userId: string }, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...s, exp: now + 10 * 60_000, n: randomBytes(8).toString("hex") })).toString("base64url");
  return `${body}.${createHmac("sha256", stateKey()).update(body).digest("base64url")}`;
}

export function verifyGoogleAdsState(state: string, now = Date.now()): GoogleAdsState | null {
  const [body, sig] = state.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", stateKey()).update(body).digest("base64url");
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as GoogleAdsState;
    const one = (typeof s.subAccountId === "string") !== (typeof s.agencyId === "string");
    return s.exp > now && one && typeof s.userId === "string" ? s : null;
  } catch {
    return null;
  }
}

/** Google's consent screen: offline access (a refresh token), always asking, so a reconnect gets a new refresh token. */
export function googleAdsAuthorizeUrl(redirectUri: string, state: string, env: Env = process.env, opts: { loginHint?: string } = {}): string {
  const app = googleMarketingApp(env);
  if (!app) throw new UserFacingError("Google Ads isn't set up on this server yet.");
  const p = new URLSearchParams({
    client_id: app.clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: GOOGLE_ADS_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
    include_granted_scopes: "true",
    state,
  });
  if (opts.loginHint) p.set("login_hint", opts.loginHint);
  return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
}

export type GoogleAdsGrant = { refreshToken: string; email: string | null };

/** The email in an id_token that came straight from Google's token endpoint (over TLS, so its payload is read as is). */
export function idTokenEmail(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString()) as { email?: string };
    return typeof payload.email === "string" && payload.email.length <= 320 && payload.email.includes("@") ? payload.email : null;
  } catch {
    return null;
  }
}

/** Swaps the code for a refresh token. Nothing is stored here and no token is logged. */
export async function exchangeGoogleAdsCode(code: string, redirectUri: string, deps: { fetch?: Fetch; env?: Env } = {}): Promise<GoogleAdsGrant> {
  const app = googleMarketingApp(deps.env);
  if (!app) throw new UserFacingError("Google Ads isn't set up on this server yet.");
  const res = await (deps.fetch ?? fetch)(GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: app.clientId, client_secret: app.clientSecret, redirect_uri: redirectUri, grant_type: "authorization_code" }),
    signal: AbortSignal.timeout(20_000),
  });
  const data = (await res.json().catch(() => ({}))) as { refresh_token?: string; id_token?: string; scope?: string; error?: string; error_description?: string };
  if (!res.ok) throw new UserFacingError(`Google said: ${String(data.error_description ?? data.error ?? `error ${res.status}`).slice(0, 200)}`);
  if (data.scope && !data.scope.split(" ").includes(GOOGLE_ADS_SCOPES[0])) {
    throw new UserFacingError("Google Ads access wasn't allowed. Try again and tick “Manage your AdWords campaigns”.");
  }
  if (!data.refresh_token) throw new UserFacingError("Google didn't give offline access. Please connect again.");
  return { refreshToken: data.refresh_token, email: idTokenEmail(data.id_token) };
}

/** Revokes a refresh token at Google (best effort, after it's removed here). */
export async function revokeGoogleToken(token: string, deps: { fetch?: Fetch } = {}): Promise<void> {
  await (deps.fetch ?? fetch)("https://oauth2.googleapis.com/revoke", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
}
