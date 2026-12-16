/**
 * Changing your own sign-in email (docs/ARCHITECTURE.md "Changing your sign-in email"). Supabase Auth's secure email
 * change does the work: a confirmation link goes to the new address (and to the current one too), and the person
 * keeps the same user id, so every membership, role and record stays theirs. These helpers only check the new
 * address, read and cancel the person's own pending change (SECURITY DEFINER functions that act on auth.uid() only),
 * and, for the MCP connector (no Supabase session), ask Supabase for the confirmation links with the server key.
 * Nobody can change someone else's email.
 */
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";

export const EMAIL_CHANGE_MAX = 320;
/** Supabase sends at most one email change confirmation a minute; we ask no more often. */
export const EMAIL_CHANGE_RESEND_SECONDS = 60;

const emailInput = z.string().trim().toLowerCase().max(EMAIL_CHANGE_MAX, "That email is too long.").pipe(z.email("Enter a valid email address."));

/** The new address, cleaned (trimmed, lower case); refuses an invalid one or the one they already sign in with. */
export function cleanNewEmail(raw: string, currentEmail: string | null | undefined): string {
  const parsed = emailInput.safeParse(raw);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]?.message ?? "Enter a valid email address.");
  if (parsed.data === (currentEmail ?? "").trim().toLowerCase()) throw new UserFacingError("That's already your sign-in email.");
  return parsed.data;
}

export const EMAIL_TAKEN_MESSAGE = "Another account already uses that email. Pick a different address.";

/** Refuses an address someone else already signs in with (any case). */
export async function assertEmailFree(tx: UserTx, email: string): Promise<void> {
  const [row] = await tx.execute<{ taken: boolean }>(sql`select app.email_change_taken(${email}) as taken`);
  if (row?.taken) throw new UserFacingError(EMAIL_TAKEN_MESSAGE);
}

export type PendingEmailChange = { newEmail: string; sentAt: string | null };

/** The signed-in person's own change waiting for confirmation, or null. */
export async function myPendingEmailChange(tx: UserTx): Promise<PendingEmailChange | null> {
  const [row] = await tx.execute<{ new_email: string; sent_at: string | Date | null }>(sql`select new_email, sent_at from app.my_pending_email_change()`);
  if (!row?.new_email) return null;
  return { newEmail: row.new_email, sentAt: row.sent_at ? new Date(row.sent_at).toISOString() : null };
}

/** Cancels their own pending change (the links already sent stop working). Whether there was one. */
export async function cancelEmailChange(tx: UserTx): Promise<boolean> {
  const [row] = await tx.execute<{ cancelled: boolean }>(sql`select app.cancel_email_change() as cancelled`);
  return !!row?.cancelled;
}

/** Seconds until another confirmation email may go out (0 when it may now). */
export function emailChangeWait(sentAt: string | null, now = Date.now()): number {
  if (!sentAt) return 0;
  const left = Math.ceil(EMAIL_CHANGE_RESEND_SECONDS - (now - new Date(sentAt).getTime()) / 1000);
  return Math.max(0, Math.min(EMAIL_CHANGE_RESEND_SECONDS, left));
}

type AuthErrorLike = { code?: string; status?: number; message?: string };

/**
 * Supabase Auth no longer has the session this browser's sign-in belongs to: it was signed out (on another tab or
 * device, or "Sign out everywhere"), so the access token still checks out locally but Supabase refuses it.
 */
export function isSessionEnded(error: AuthErrorLike | null | undefined): boolean {
  if (!error) return false;
  if (error.code === "session_not_found" || error.code === "session_expired" || error.code === "refresh_token_not_found" || error.code === "bad_jwt") return true;
  return /session (not found|missing|expired)|auth session missing/i.test(error.message ?? "");
}

export const SESSION_ENDED_MESSAGE = "You were signed out (in another window or on another device). Sign in again, then try once more.";

/** A Supabase Auth error from starting or resending an email change, as a message for the person. */
export function emailChangeErrorMessage(error: AuthErrorLike): string {
  if (isSessionEnded(error)) return SESSION_ENDED_MESSAGE;
  if (error.code === "email_exists" || /already (been )?registered|already exists/i.test(error.message ?? "")) return EMAIL_TAKEN_MESSAGE;
  if (error.code === "over_email_send_rate_limit" || error.status === 429 || /only request this after|rate limit/i.test(error.message ?? "")) {
    // Supabase's once-a-minute limit says how long is left ("you can only request this after 42 seconds").
    const left = Number(/after (\d+) seconds?/i.exec(error.message ?? "")?.[1]);
    if (left > 0 && left <= EMAIL_CHANGE_RESEND_SECONDS) return `Too many emails just now. Try again in ${left} second${left === 1 ? "" : "s"}.`;
    return "Too many emails just now. Try again in a minute.";
  }
  if (error.code === "email_address_invalid" || error.code === "validation_failed") return "Enter a valid email address.";
  // Anything else: say what Supabase said, so the cause can be seen (and reported) instead of guessed.
  const said = (error.message ?? "").replace(/\s+/g, " ").trim().slice(0, 200);
  const detail = [said, error.code].filter(Boolean).join(", ");
  return detail ? `Couldn't start the email change (${detail}). Try again in a minute.` : "Couldn't start the email change. Try again in a minute.";
}

/**
 * For the MCP connector: asks Supabase Auth (admin generate_link, server key) for the email change's confirmation
 * tokens without sending anything, so the server sends them as the usual branded emails. Only with secure email change
 * on (both the current and the new address must confirm), so an access key alone can never move someone's sign-in.
 * Supabase records the pending change itself (and refuses an address someone else uses).
 */
export async function emailChangeLinks(
  p: { currentEmail: string; newEmail: string },
  env: Record<string, string | undefined> = process.env,
  f: typeof fetch = fetch,
): Promise<{ currentTokenHash: string; newTokenHash: string }> {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY ?? "";
  if (!base || !key) throw new UserFacingError("Changing your email isn't set up for the connector yet. Change it in the app: My profile.");
  const ask = async (type: "email_change_current" | "email_change_new") => {
    const res = await f(`${base}/auth/v1/admin/generate_link`, {
      method: "POST",
      headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ type, email: p.currentEmail, new_email: p.newEmail }),
      signal: AbortSignal.timeout(15_000),
    });
    const body = (await res.json().catch(() => ({}))) as { hashed_token?: string; properties?: { hashed_token?: string }; error_code?: string; code?: string | number; msg?: string; message?: string };
    if (!res.ok) {
      const code = String(body.error_code ?? body.code ?? "");
      const message = body.msg ?? body.message ?? "";
      if (/secure email change/i.test(message)) throw new UserFacingError("Change your sign-in email in the app (My profile): the connector can only do it when both addresses must confirm.");
      throw new UserFacingError(emailChangeErrorMessage({ code, status: res.status, message }));
    }
    const hash = body.properties?.hashed_token ?? body.hashed_token;
    if (!hash) throw new UserFacingError("Couldn't start the email change. Try again in a minute.");
    return hash;
  };
  const currentTokenHash = await ask("email_change_current");
  const newTokenHash = await ask("email_change_new");
  return { currentTokenHash, newTokenHash };
}
