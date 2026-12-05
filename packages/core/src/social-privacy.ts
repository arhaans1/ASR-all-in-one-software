import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";

/**
 * Meta's data deletion and deauthorize callbacks for the social planner's Facebook app (docs/SOCIAL.md "Data deletion").
 * Both are POSTed by Meta with a `signed_request` naming the app-scoped Facebook user; the accounts that user connected
 * (in any client account) are disconnected and their sealed Page tokens deleted. Runs as the server (app_service).
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** The app secret that signs Meta's requests: SOCIAL_META_APP_SECRET, falling back to META_APP_SECRET. */
export function socialMetaAppSecret(env: Record<string, string | undefined> = process.env): string | null {
  return env.SOCIAL_META_APP_SECRET || env.META_APP_SECRET || null;
}

const b64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

/**
 * Checks a Meta `signed_request` ("<signature>.<payload>", both base64url; the signature is HMAC-SHA256 of the payload
 * text with the app secret) and returns the app-scoped user id it names, or null.
 */
export function parseMetaSignedRequest(signed: string | null | undefined, secret: string | null | undefined): { userId: string; issuedAt: number | null } | null {
  if (!signed || !secret || signed.length > 10_000) return null;
  const [sig, payload, extra] = signed.split(".");
  if (!sig || !payload || extra !== undefined) return null;
  const expected = createHmac("sha256", secret).update(payload).digest();
  const given = b64url(sig);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  try {
    const data = JSON.parse(b64url(payload).toString("utf8")) as { algorithm?: unknown; user_id?: unknown; issued_at?: unknown };
    if (typeof data.algorithm !== "string" || data.algorithm.toUpperCase() !== "HMAC-SHA256") return null;
    const userId = typeof data.user_id === "number" ? String(data.user_id) : data.user_id;
    if (typeof userId !== "string" || !/^\d{1,40}$/.test(userId)) return null;
    return { userId, issuedAt: typeof data.issued_at === "number" ? data.issued_at : null };
  } catch {
    return null;
  }
}

// ── Confirmation codes ───────────────────────────────────────────────────────────────────────────────────────────
// Stateless: the code carries when the request was handled and how many accounts were removed, signed with a key
// derived from APP_ENCRYPTION_KEY. Nothing about the person is in it, so the public status page shows only that.

function codeKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("social-data-deletion").digest();
}
const codeSig = (base: string) => createHmac("sha256", codeKey()).update(base).digest("hex").slice(0, 20);

export function signDeletionCode(accounts: number, now = Date.now()): string {
  const base = `${Math.floor(now / 1000).toString(36)}-${Math.max(0, Math.min(accounts, 99_999)).toString(36)}-${randomBytes(4).toString("hex")}`;
  return `${base}-${codeSig(base)}`;
}

/** The status behind a confirmation code, or null if it isn't one of ours. */
export function verifyDeletionCode(code: string | null | undefined): { at: Date; accounts: number } | null {
  if (!code || !/^[0-9a-z]{1,10}-[0-9a-z]{1,4}-[0-9a-f]{8}-[0-9a-f]{20}$/.test(code)) return null;
  const i = code.lastIndexOf("-");
  const base = code.slice(0, i);
  const sig = Buffer.from(code.slice(i + 1));
  const expected = Buffer.from(codeSig(base));
  if (sig.length !== expected.length || !timingSafeEqual(sig, expected)) return null;
  const [ts, n] = base.split("-");
  const at = new Date(parseInt(ts!, 36) * 1000);
  return Number.isNaN(at.getTime()) ? null : { at, accounts: parseInt(n!, 36) };
}

// ── Callbacks ────────────────────────────────────────────────────────────────────────────────────────────────────

/** Disconnects every account this Facebook user connected (deletes the rows and their sealed tokens). */
export async function disconnectMetaUser(run: Run, userId: string): Promise<number> {
  return run(async (tx) => {
    const rows = await tx.execute<{ n: number }>(sql`select app.social_meta_user_disconnect(${userId}) as n`);
    return Number(rows[0]?.n ?? 0);
  });
}

type CallbackDeps = { secret?: string | null; now?: number };

/**
 * Data deletion request: disconnects the user's accounts and returns where they can check the status, with the
 * confirmation code (Meta shows both to the person). Null when the signed request isn't valid.
 */
export async function handleMetaDataDeletion(run: Run, signedRequest: string | null, origin: string, deps: CallbackDeps = {}): Promise<{ url: string; confirmation_code: string } | null> {
  const req = parseMetaSignedRequest(signedRequest, deps.secret === undefined ? socialMetaAppSecret() : deps.secret);
  if (!req) return null;
  const removed = await disconnectMetaUser(run, req.userId);
  const code = signDeletionCode(removed, deps.now);
  return { url: `${origin}/data-deletion?code=${encodeURIComponent(code)}`, confirmation_code: code };
}

/** Deauthorize (the person removed the app): their Page tokens stop working, so their accounts are disconnected. */
export async function handleMetaDeauthorize(run: Run, signedRequest: string | null, deps: CallbackDeps = {}): Promise<{ ok: boolean; removed: number }> {
  const req = parseMetaSignedRequest(signedRequest, deps.secret === undefined ? socialMetaAppSecret() : deps.secret);
  if (!req) return { ok: false, removed: 0 };
  return { ok: true, removed: await disconnectMetaUser(run, req.userId) };
}

/** The signed_request from a callback body (Meta posts it form-encoded; JSON is accepted too). */
export function signedRequestFromBody(raw: string, contentType: string | null): string | null {
  if (raw.length > 20_000) return null;
  if (contentType?.includes("application/json")) {
    try {
      const v = (JSON.parse(raw) as { signed_request?: unknown }).signed_request;
      return typeof v === "string" ? v : null;
    } catch {
      return null;
    }
  }
  return new URLSearchParams(raw).get("signed_request");
}
