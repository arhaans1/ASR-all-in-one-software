/**
 * Signing in to the member portal with a 6-digit code by email (docs/COURSES.md "Signing in"). The codes and their
 * hashes are the app's own (login-otp.ts: a random salt per code and a server-side secret; only the HMAC is stored); the
 * limits, expiry, attempts and single use are in SQL (app.portal_login_otp_issue / _verify, migration 1503). Members
 * aren't app users: a right code gives the contact to open the usual student session for (signStudentToken), for the
 * one portal it was asked on. Everything here runs withService.
 */
import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { UserFacingError } from "./errors";
import { cleanOtpCode, generateOtp, hashIp, hashOtp, issueMessage, newOtpSalt, normalizeEmail, otpSecret, verifyMessage } from "./login-otp";
import { setPortalScope } from "./portal-address";

type Env = Record<string, string | undefined>;
/** Which portal the code is for: the account, and which of its portals (docs/MULTI-PORTAL.md). */
export type PortalLoginScope = { subAccountId: string; portalId: string };

/** The email typed on the portal's sign-in form, normalized; refused when it isn't one. */
export function portalLoginEmail(raw: string | null | undefined): string {
  const email = normalizeEmail(raw);
  if (!email) throw new UserFacingError("Enter a valid email address.");
  return email;
}

export type PortalIssueResult = {
  status: "sent" | "cooldown" | "rate_limited";
  waitSeconds: number;
  /** The code to email, only when a member of this portal has that email. Never tell the visitor which it was. */
  code: string | null;
};

/** Makes and records a new code. The answer to the visitor must not depend on `code`. */
export async function issuePortalCode(
  tx: UserTx,
  scope: PortalLoginScope,
  input: { email: string; ip?: string | null },
  deps: { env?: Env; generate?: () => string } = {},
): Promise<PortalIssueResult> {
  await setPortalScope(tx, scope.portalId);
  const secret = otpSecret(deps.env);
  const code = (deps.generate ?? generateOtp)();
  const salt = newOtpSalt();
  const [r] = await tx.execute<{ status: PortalIssueResult["status"]; is_member: boolean; wait_seconds: number }>(
    sql`select * from app.portal_login_otp_issue(${scope.subAccountId}::uuid, ${input.email}, ${hashIp(input.ip, secret)}, ${hashOtp(code, salt, secret)}, ${salt})`,
  );
  if (!r) throw new Error("portal_login_otp_issue returned nothing");
  return { status: r.status, waitSeconds: Number(r.wait_seconds) || 0, code: r.status === "sent" && r.is_member ? code : null };
}

/** What to tell the visitor when no code was made (null: "sent", whoever they are). */
export const portalIssueMessage = (r: Pick<PortalIssueResult, "status" | "waitSeconds">) => issueMessage(r);

export type PortalVerifyResult = { status: "ok" | "wrong" | "locked" | "expired" | "invalid"; contactId: string | null; attemptsLeft: number };

/**
 * Checks a typed code against the newest one for that email on this portal. Returns the status instead of throwing, so
 * the wrong try is committed with the transaction.
 */
export async function checkPortalCode(tx: UserTx, scope: PortalLoginScope, input: { email: string; code: string }, deps: { env?: Env } = {}): Promise<PortalVerifyResult> {
  await setPortalScope(tx, scope.portalId);
  const invalid: PortalVerifyResult = { status: "invalid", contactId: null, attemptsLeft: 0 };
  const [p] = await tx.execute<{ otp_id: string; salt: string }>(sql`select * from app.portal_login_otp_pending(${scope.subAccountId}::uuid, ${input.email})`);
  if (!p) return invalid;
  const [r] = await tx.execute<{ status: PortalVerifyResult["status"]; contact_id: string | null; attempts_left: number }>(
    sql`select * from app.portal_login_otp_verify(${scope.subAccountId}::uuid, ${p.otp_id}::uuid, ${hashOtp(input.code, p.salt, otpSecret(deps.env))})`,
  );
  return r ? { status: r.status, contactId: r.contact_id, attemptsLeft: Number(r.attempts_left) || 0 } : invalid;
}

/** The digits typed as the code; refused unless there are exactly 6. */
export function portalLoginCode(raw: string | null | undefined): string {
  const code = cleanOtpCode(raw);
  if (!code) throw new UserFacingError("Enter the 6-digit code.");
  return code;
}

/** What to tell the member when a typed code didn't work. */
export const portalVerifyMessage = (r: Pick<PortalVerifyResult, "status" | "attemptsLeft">) => verifyMessage(r);
