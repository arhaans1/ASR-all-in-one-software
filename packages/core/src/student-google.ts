/**
 * "Continue with Google" for the student portal (courses + community). Students aren't app users,
 * so this is a small OpenID sign-in of our own: Google tells us the (verified) email, we match it
 * to an enrolled student / member of that client account and hand over the usual student session.
 *
 * The Google redirect always comes back to the main app address (registered with Google), then
 * the visitor is sent to the portal's own address (which may be a client's custom domain) with a
 * one-time sign-in link valid for 5 minutes.
 */
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { safePortalNext, setPortalScope } from "./portal-address";
import { signStudentToken } from "./courses";

export const STUDENT_GOOGLE_CALLBACK = "/api/learn-oauth/google/callback";
const STATE_TTL_MS = 10 * 60_000;
const HANDOFF_TTL_MS = 5 * 60_000;

export const googleSignInConfigured = () => !!(process.env.GOOGLE_OAUTH_CLIENT_ID && process.env.GOOGLE_OAUTH_CLIENT_SECRET);

function stateKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("student-google-state").digest();
}

/** `p`: which of the account's portals (docs/MULTI-PORTAL.md); left out (older states), its first. */
type State = { s: string; o: string; e: number; n: string; t?: string; p?: string };

/** Signed state: which portal, where to return (and the portal page to open after, "Share links"), when it expires. */
export function signStudentGoogleState(subAccountId: string, returnOrigin: string, now = Date.now(), next: string | null = null, portalId: string = subAccountId) {
  const t = safePortalNext(next) ?? undefined;
  const p = portalId === subAccountId ? undefined : portalId;
  const body = Buffer.from(JSON.stringify({ s: subAccountId, o: returnOrigin, e: now + STATE_TTL_MS, n: randomBytes(8).toString("hex"), t, p } satisfies State)).toString("base64url");
  return `${body}.${createHmac("sha256", stateKey()).update(body).digest("base64url")}`;
}

export function verifyStudentGoogleState(state: string | null, now = Date.now()): { subAccountId: string; portalId: string; returnOrigin: string; next: string | null } | null {
  const [body, sig] = (state ?? "").split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", stateKey()).update(body).digest("base64url");
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as State;
    if (!/^[0-9a-f-]{36}$/i.test(s.s) || typeof s.o !== "string" || !/^https?:\/\/[^/?#\s]+$/.test(s.o) || !(s.e > now)) return null;
    if (s.p !== undefined && !/^[0-9a-f-]{36}$/i.test(s.p)) return null;
    return { subAccountId: s.s, portalId: s.p ?? s.s, returnOrigin: s.o, next: safePortalNext(s.t) };
  } catch {
    return null;
  }
}

/** Where "Continue with Google" sends the visitor. */
export function studentGoogleAuthUrl(subAccountId: string, returnOrigin: string, appOrigin: string, next: string | null = null, portalId: string = subAccountId) {
  const q = new URLSearchParams({
    client_id: process.env.GOOGLE_OAUTH_CLIENT_ID ?? "",
    redirect_uri: `${appOrigin}${STUDENT_GOOGLE_CALLBACK}`,
    response_type: "code",
    scope: "openid email",
    prompt: "select_account",
    state: signStudentGoogleState(subAccountId, returnOrigin, Date.now(), next, portalId),
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

/** Exchanges the code and returns the Google account's verified email (null if not verified). */
export async function googleVerifiedEmail(code: string, appOrigin: string, f: typeof fetch = fetch): Promise<string | null> {
  const res = await f("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: process.env.GOOGLE_OAUTH_CLIENT_ID ?? "",
      client_secret: process.env.GOOGLE_OAUTH_CLIENT_SECRET ?? "",
      redirect_uri: `${appOrigin}${STUDENT_GOOGLE_CALLBACK}`,
      grant_type: "authorization_code",
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const token = (await res.json().catch(() => ({}))) as { access_token?: string };
  if (!res.ok || !token.access_token) throw new Error(`Google token exchange failed (${res.status})`);
  const info = await f("https://openidconnect.googleapis.com/v1/userinfo", { headers: { authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(10_000) });
  const user = (await info.json().catch(() => ({}))) as { email?: string; email_verified?: boolean };
  if (!info.ok) throw new Error(`Google userinfo failed (${info.status})`);
  const email = z.email().safeParse((user.email ?? "").toLowerCase());
  return email.success && user.email_verified === true ? email.data : null;
}

/**
 * The portal link to finish signing in: a 5-minute sign-in link for the student or member of this portal with this
 * email, or the sign-in page with a "no access" message (run withService). `portalId`: which of the account's portals.
 */
export async function studentGoogleFinish(tx: UserTx, subAccountId: string, returnOrigin: string, email: string | null, next: string | null = null, portalId: string = subAccountId) {
  const home = `${returnOrigin}/learn/${portalId}`;
  if (!email) return `${home}?google=unverified`;
  // Members of this portal only (docs/MULTI-PORTAL.md).
  await setPortalScope(tx, portalId);
  const [student] = await tx.execute<{ contact_id: string }>(sql`select * from app.student_lookup(${subAccountId}, ${email})`);
  if (!student) return `${home}?google=noaccess&email=${encodeURIComponent(email)}`;
  const to = safePortalNext(next);
  return `${home}/access/${signStudentToken(portalId, student.contact_id, HANDOFF_TTL_MS)}${to ? `?next=${encodeURIComponent(to)}` : ""}`;
}
