/**
 * Sign-in codes by email or WhatsApp (docs/ARCHITECTURE.md "Sign-in codes"): a 6-digit code, kept only as an HMAC
 * (random salt per code + a server-side secret), 10 minutes, once, 5 wrong tries; one a minute and 5 per 15 minutes per
 * address or number, 20 per 15 minutes per IP (app.login_otp_issue / app.login_otp_verify, run withService). A right
 * code opens a normal Supabase Auth session: the server asks Supabase (admin generate_link, server key) for a one-time
 * magic-link token for that account and verifies it in the person's browser session, so everything after sign-in
 * (two-step sign-in, session refresh, sign-out) is Supabase's own.
 */
import { createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { loginPhones, type UserTx } from "@asr/db";
import { decryptSecret } from "./ai";
import { UserFacingError } from "./errors";
import { ChannelError, WHATSAPP_GRAPH } from "./messaging-providers";

export type OtpChannel = "email" | "whatsapp";
export type OtpPurpose = "login" | "verify_phone" | "invite";

export const OTP_LENGTH = 6;
export const OTP_TTL_MINUTES = 10;
export const OTP_MAX_ATTEMPTS = 5;
export const OTP_RESEND_SECONDS = 60;

type Env = Record<string, string | undefined>;

// ── Codes and hashes ────────────────────────────────────────────────────────────────

/** A uniformly random 6-digit code (crypto.randomInt, leading zeros kept). */
export function generateOtp(rand: (max: number) => number = (max) => randomInt(0, max)): string {
  return String(rand(10 ** OTP_LENGTH)).padStart(OTP_LENGTH, "0");
}

/** A fresh random salt per code (16 bytes, hex). */
export function newOtpSalt(): string {
  return randomBytes(16).toString("hex");
}

/**
 * The server-side secret mixed into every code's hash, so the database alone can't be used to find codes (a 6-digit
 * code is easy to brute-force from a plain salted hash). OTP_HASH_SECRET when set; otherwise derived from
 * APP_ENCRYPTION_KEY, which every deployment already has.
 */
export function otpSecret(env: Env = process.env): Buffer {
  const own = (env.OTP_HASH_SECRET ?? "").trim();
  if (own.length >= 16) return Buffer.from(own, "utf8");
  const key = (env.APP_ENCRYPTION_KEY ?? "").trim();
  if (!key) throw new Error("Set OTP_HASH_SECRET or APP_ENCRYPTION_KEY for sign-in codes.");
  return createHmac("sha256", key).update("asr-login-otp-v1").digest();
}

/** HMAC-SHA256 of "<salt>:<code>" with the server secret, hex (what app.login_otp_* store and compare). */
export function hashOtp(code: string, salt: string, secret: Buffer): string {
  return createHmac("sha256", secret).update(`${salt}:${code}`).digest("hex");
}

/** The requester's IP as an HMAC (only the per-IP limit needs it; the address itself isn't stored). */
export function hashIp(ip: string | null | undefined, secret: Buffer): string | null {
  const v = (ip ?? "").trim();
  if (!v || v === "unknown") return null;
  return createHmac("sha256", secret).update(`ip:${v}`).digest("hex");
}

/** The first address in X-Forwarded-For (Vercel puts the client first), else X-Real-IP. */
export function clientIp(h: { get(name: string): string | null }): string | null {
  const fwd = (h.get("x-forwarded-for") ?? "").split(",")[0]?.trim();
  return fwd || h.get("x-real-ip")?.trim() || null;
}

/** What was typed as the code: digits only (spaces and dashes from copy-paste dropped); null unless exactly 6. */
export function cleanOtpCode(raw: string | null | undefined): string | null {
  const d = String(raw ?? "").replace(/[\s-]/g, "");
  return /^\d{6}$/.test(d) ? d : null;
}

// ── Email addresses (phone numbers: normalizePhone in ./phone, E.164) ─────────────

/** Lower-case, trimmed email, or null when it isn't one. */
export function normalizeEmail(raw: string | null | undefined): string | null {
  const v = String(raw ?? "").trim().toLowerCase();
  return v.length <= 320 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
}

// ── WhatsApp (Cloud API, an Authentication template) ──────────────────────────────

/** Template defaults. There is no default channel: WhatsApp codes are off until OTP_WHATSAPP_CHANNEL_ID is set. */
export const OTP_WHATSAPP_DEFAULTS = { templateName: "asr_login_otp", templateLang: "en" } as const;

export type OtpWhatsAppConfig = { channelId: string; templateName: string; templateLang: string; copyButton: boolean };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Which WhatsApp channel and template send sign-in codes, or null when signing in with WhatsApp is off.
 * It's on only when OTP_WHATSAPP_CHANNEL_ID is a messaging_channels id (a UUID) of kind whatsapp; then
 * OTP_WHATSAPP_TEMPLATE_NAME (default asr_login_otp), OTP_WHATSAPP_TEMPLATE_LANG (default en) and
 * OTP_WHATSAPP_COPY_BUTTON=false for a template without a "Copy code" button.
 */
export function otpWhatsAppConfig(env: Env = process.env): OtpWhatsAppConfig | null {
  const id = (env.OTP_WHATSAPP_CHANNEL_ID ?? "").trim().toLowerCase();
  if (!UUID.test(id)) return null;
  const name = (env.OTP_WHATSAPP_TEMPLATE_NAME ?? "").trim();
  const lang = (env.OTP_WHATSAPP_TEMPLATE_LANG ?? "").trim();
  return {
    channelId: id,
    templateName: /^[a-z0-9_]{1,512}$/.test(name) ? name : OTP_WHATSAPP_DEFAULTS.templateName,
    templateLang: /^[a-z]{2,3}(_[A-Za-z]{2,4})?$/.test(lang) ? lang : OTP_WHATSAPP_DEFAULTS.templateLang,
    copyButton: !/^(false|0|no|off)$/i.test((env.OTP_WHATSAPP_COPY_BUTTON ?? "").trim()),
  };
}

/** Whether people can sign in with a WhatsApp code (OTP_WHATSAPP_CHANNEL_ID set to a channel id). */
export function whatsAppSignInEnabled(env: Env = process.env): boolean {
  return otpWhatsAppConfig(env) !== null;
}

/**
 * `whatsappOn`: whether codes can go out on WhatsApp for this sign-in (whatsAppOtpAvailable in agency-otp.ts: the
 * platform's number, or this agency's own); left out, only the platform's number counts.
 */
export type OtpDeps = { env?: Env; whatsappOn?: boolean };
export const whatsAppCodesOn = (deps: OtpDeps = {}) => deps.whatsappOn ?? whatsAppSignInEnabled(deps.env);

/** The answer to a WhatsApp code request while signing in with WhatsApp is off. */
export const WHATSAPP_SIGN_IN_OFF = "Signing in with WhatsApp isn't available. Sign in with an email code or your password.";

/**
 * The Cloud API message for a code: the Authentication template with the code as the body's {{1}} and, for its
 * "Copy code" button (a URL-type button at index 0 in Meta's API), the code again.
 */
export function whatsAppOtpMessage(to: string, code: string, cfg: Pick<OtpWhatsAppConfig, "templateName" | "templateLang" | "copyButton">) {
  const components: Record<string, unknown>[] = [{ type: "body", parameters: [{ type: "text", text: code }] }];
  if (cfg.copyButton) components.push({ type: "button", sub_type: "url", index: "0", parameters: [{ type: "text", text: code }] });
  return {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: to.replace(/\D/g, ""),
    type: "template",
    template: { name: cfg.templateName, language: { code: cfg.templateLang }, components },
  };
}

type ChannelRow = { id: string; kind: string; settings: Record<string, unknown>; encrypted_secret: string };

/**
 * Sends a code on WhatsApp from the platform's channel (run withService). Returns WhatsApp's message id. Sign-in codes go
 * through sendRoutedOtp (agency-otp.ts), which tries the agency's own number first.
 */
export async function sendWhatsAppOtp(tx: UserTx, to: string, code: string, deps: { env?: Env; fetch?: typeof fetch } = {}): Promise<string> {
  const cfg = otpWhatsAppConfig(deps.env);
  if (!cfg) throw new ChannelError("Signing in with WhatsApp is off (OTP_WHATSAPP_CHANNEL_ID isn't set)");
  const [ch] = await tx.execute<ChannelRow>(sql`select id, kind, settings, encrypted_secret from app.get_messaging_channel(${cfg.channelId}::uuid, null, null)`);
  if (!ch || ch.kind !== "whatsapp") throw new ChannelError("The WhatsApp channel for sign-in codes isn't connected");
  const phoneId = String(ch.settings.phoneNumberId ?? "");
  if (!phoneId) throw new ChannelError("The WhatsApp channel for sign-in codes has no phone number id");
  const { accessToken } = JSON.parse(decryptSecret(ch.encrypted_secret)) as { accessToken: string };
  return postWhatsAppOtp(phoneId, accessToken, to, code, cfg, deps.fetch);
}

/** The Cloud API call for a code: from this number, with this template. Returns WhatsApp's message id. */
export async function postWhatsAppOtp(phoneNumberId: string, accessToken: string, to: string, code: string, cfg: Pick<OtpWhatsAppConfig, "templateName" | "templateLang" | "copyButton">, f: typeof fetch = fetch): Promise<string> {
  const res = await f(`${WHATSAPP_GRAPH}/${encodeURIComponent(phoneNumberId)}/messages`, {
    method: "POST",
    headers: { Authorization: `Bearer ${accessToken}`, "Content-Type": "application/json" },
    body: JSON.stringify(whatsAppOtpMessage(to, code, cfg)),
    signal: AbortSignal.timeout(15_000),
  });
  const json = (await res.json().catch(() => ({}))) as { messages?: { id: string }[]; error?: { message?: string; code?: number } };
  if (!res.ok || !json.messages?.[0]?.id) throw new ChannelError(json.error?.message ?? `WhatsApp returned ${res.status}`);
  return json.messages[0].id;
}

// ── Invitations on /login ──────────────────────────────────────────────────────────

/** Which invitation link a /login?next= points at: /invite/<token> (an agency or client account) or /admin/join/<token>. */
export type LoginInviteKind = "team" | "super_admin";
export type LoginInviteRef = { kind: LoginInviteKind; token: string };
/** The pending invitation behind a link: its own email (lower case), and the agency or client account's name. */
export type LoginInvitation = LoginInviteRef & { email: string; place: string | null; next: string };

const INVITE_TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

/** The invitation link in a /login `next` (only the path, exactly as the invitation pages take it), or null. */
export function inviteFromNext(next: string | null | undefined): LoginInviteRef | null {
  const m = /^\/(invite|admin\/join)\/([^/?#]+)\/?(?:[?#].*)?$/.exec(String(next ?? "").trim());
  if (!m || !INVITE_TOKEN.test(m[2]!)) return null;
  return { kind: m[1] === "invite" ? "team" : "super_admin", token: m[2]! };
}

/** The invitation link's own path, for `next` after signing in. */
export function invitePath(ref: LoginInviteRef): string {
  return ref.kind === "team" ? `/invite/${ref.token}` : `/admin/join/${ref.token}`;
}

/**
 * The pending invitation behind a /login `next` (app.login_invitation, withService: the visitor isn't signed in yet and
 * holds the link), or null for anything else, or a link that's unknown, used, cancelled or expired.
 */
export async function loginInvitation(tx: UserTx, next: string | null | undefined): Promise<LoginInvitation | null> {
  const ref = inviteFromNext(next);
  if (!ref) return null;
  const [r] = await tx.execute<{ kind: string; email: string; place: string | null }>(sql`select * from app.login_invitation(${ref.kind}, ${ref.token})`);
  if (!r?.email) return null;
  return { ...ref, email: r.email, place: r.place, next: invitePath(ref) };
}

/** Whether `email` (as typed) is the invitation's own email. */
export function isInvitedEmail(invite: Pick<LoginInvitation, "email">, email: string | null | undefined): boolean {
  return normalizeEmail(email) === invite.email;
}

export const INVITED_EMAIL_ONLY = "This invitation is for a different email address. Use the email it was sent to.";

// ── App review sign-in ────────────────────────────────────────────────────────────

/**
 * The demo sign-in for Apple's and Google's app reviewers, who can't open its inbox (docs/MOBILE-APP.md "Reviewer
 * sign-in"): one email whose code is always the same. On only while both APP_REVIEW_DEMO_EMAIL and a 6-digit
 * APP_REVIEW_DEMO_OTP are set; null otherwise.
 */
export function appReviewDemo(env: Env = process.env): { email: string; code: string } | null {
  const email = normalizeEmail(env.APP_REVIEW_DEMO_EMAIL);
  const code = (env.APP_REVIEW_DEMO_OTP ?? "").trim();
  return email && /^\d{6}$/.test(code) ? { email, code } : null;
}

/**
 * The fixed code when this is that email signing in, and its account is an ordinary client-account login: never ASR's
 * staff or an agency's team (app.app_review_account_ok), so a wrong setting can't open one of those.
 */
async function appReviewCode(tx: UserTx, input: { channel: OtpChannel; purpose: OtpPurpose; identifier: string }, env?: Env): Promise<string | null> {
  const demo = appReviewDemo(env);
  if (!demo || input.channel !== "email" || input.purpose !== "login" || normalizeEmail(input.identifier) !== demo.email) return null;
  const [r] = await tx.execute<{ ok: boolean }>(sql`select app.app_review_account_ok(${demo.email}) as ok`);
  if (r?.ok) return demo.code;
  console.warn("APP_REVIEW_DEMO_EMAIL isn't a client account's login (or is on an agency's team): its fixed code is off");
  return null;
}

// ── Issuing and checking ───────────────────────────────────────────────────────────

export type IssueStatus = "sent" | "cooldown" | "rate_limited" | "taken";
/**
 * `matched`: the address or number belongs to an account (only known once the request passed the limits). `deliver` is
 * set only when an account matched, or for an invitation's code (its email may have no account yet: userId null): the
 * server sends `code` to `to`. The app reviewers' demo email matches with nothing to deliver.
 */
export type IssueResult = { status: IssueStatus; waitSeconds: number; matched: boolean; deliver: { userId: string | null; to: string; code: string } | null };

/**
 * Makes and records a new code (app.login_otp_issue, withService). The code is returned only for sending. The app
 * reviewers' demo email gets its fixed code instead, under the same limits and expiry, and nothing is sent for it.
 */
export async function issueLoginCode(
  tx: UserTx,
  input: { channel: OtpChannel; purpose: OtpPurpose; identifier: string; ip?: string | null; userId?: string | null; invite?: LoginInviteRef | null },
  deps: OtpDeps & { generate?: () => string } = {},
): Promise<IssueResult> {
  if (input.channel === "whatsapp" && !whatsAppCodesOn(deps)) throw new UserFacingError(WHATSAPP_SIGN_IN_OFF);
  const secret = otpSecret(deps.env);
  const fixed = await appReviewCode(tx, input, deps.env);
  const code = fixed ?? (deps.generate ?? generateOtp)();
  const salt = newOtpSalt();
  const [r] = await tx.execute<{ status: IssueStatus; otp_id: string | null; user_id: string | null; wait_seconds: number }>(
    sql`select * from app.login_otp_issue(${input.channel}, ${input.purpose}, ${input.identifier}, ${hashIp(input.ip, secret)}, ${hashOtp(code, salt, secret)}, ${salt}, ${input.userId ?? null}::uuid, ${input.invite?.kind ?? null}, ${input.invite?.token ?? null})`,
  );
  if (!r) throw new Error("login_otp_issue returned nothing");
  const send = !fixed && r.status === "sent" && (r.user_id || input.purpose === "invite");
  return {
    status: r.status,
    waitSeconds: Number(r.wait_seconds) || 0,
    matched: r.status === "sent" && !!r.user_id,
    deliver: send ? { userId: r.user_id, to: input.identifier, code } : null,
  };
}

export type VerifyStatus = "ok" | "wrong" | "locked" | "expired" | "invalid" | "taken";
export type VerifyResult = { status: VerifyStatus; userId: string | null; email: string | null; attemptsLeft: number };

/** Checks a typed code against the newest code for that address or number (withService). */
export async function checkLoginCode(
  tx: UserTx,
  input: { channel: OtpChannel; purpose: OtpPurpose; identifier: string; code: string; userId?: string | null; invite?: LoginInviteRef | null },
  deps: OtpDeps = {},
): Promise<VerifyResult> {
  if (input.channel === "whatsapp" && !whatsAppCodesOn(deps)) throw new UserFacingError(WHATSAPP_SIGN_IN_OFF);
  const [p] = await tx.execute<{ otp_id: string; salt: string }>(sql`select * from app.login_otp_pending(${input.channel}, ${input.purpose}, ${input.identifier})`);
  if (!p) return { status: "invalid", userId: null, email: null, attemptsLeft: 0 };
  const [r] = await tx.execute<{ status: VerifyStatus; user_id: string | null; email: string | null; attempts_left: number }>(
    sql`select * from app.login_otp_verify(${p.otp_id}::uuid, ${hashOtp(input.code, p.salt, otpSecret(deps.env))}, ${input.userId ?? null}::uuid, ${input.invite?.kind ?? null}, ${input.invite?.token ?? null})`,
  );
  if (!r) return { status: "invalid", userId: null, email: null, attemptsLeft: 0 };
  return { status: r.status, userId: r.user_id, email: r.email, attemptsLeft: Number(r.attempts_left) || 0 };
}

/** /login's answer to an address or number nobody signs in with. Said only after the limits let the request through. */
export const NO_LOGIN_ACCOUNT: Record<OtpChannel, string> = {
  email: "No account found for that email. Double-check for typos or ask your admin for an invite.",
  whatsapp: "No account is linked to this WhatsApp number. Sign in with your email first, then add your number in My profile → Sign-in & security.",
};

/** What to tell the person when the limits refused a code (never whether an account exists; the member portal uses it too). */
export function issueMessage(r: Pick<IssueResult, "status" | "waitSeconds">): string | null {
  if (r.status === "cooldown") return `Please wait ${r.waitSeconds} second${r.waitSeconds === 1 ? "" : "s"} before asking for another code.`;
  if (r.status === "rate_limited") {
    const min = Math.max(1, Math.ceil(r.waitSeconds / 60));
    return `Too many codes asked for. Try again in ${min} minute${min === 1 ? "" : "s"}, or sign in another way.`;
  }
  if (r.status === "taken") return "That number is already used to sign in by another account.";
  return null;
}

/** What to tell the person when a typed code didn't work. */
export function verifyMessage(r: Pick<VerifyResult, "status" | "attemptsLeft">): string {
  switch (r.status) {
    case "ok":
      return "";
    case "wrong":
      return `That code isn't right. ${r.attemptsLeft} ${r.attemptsLeft === 1 ? "try" : "tries"} left.`;
    case "locked":
      return "Too many wrong tries. Ask for a new code.";
    case "expired":
      return "That code has expired. Ask for a new one.";
    case "taken":
      return "That number is already used to sign in by another account.";
    default:
      return "That code isn't valid any more. Ask for a new one.";
  }
}

// ── The Supabase session ───────────────────────────────────────────────────────────

/**
 * A one-time magic-link token (hashed_token) for an existing account, from Supabase Auth's admin generate_link with the
 * server key. Nothing is sent: the server verifies it straight away (verifyOtp type magiclink) in the person's own
 * browser session, which then holds a normal Supabase session. Asked only after a right code, for the account the code
 * belonged to.
 */
export async function magicLinkTokenHash(email: string, env: Env = process.env, f: typeof fetch = fetch): Promise<string> {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  // E2E_FORM_FILES_KEY: the end-to-end tests' fake Supabase only (apps/e2e/servers/env.ts), as in form-files.ts.
  const key = env.SUPABASE_SECRET_KEY || env.E2E_FORM_FILES_KEY || "";
  if (!base || !key) throw new UserFacingError("Signing in with a code isn't set up yet. Sign in with your password.");
  const res = await f(`${base}/auth/v1/admin/generate_link`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ type: "magiclink", email }),
    signal: AbortSignal.timeout(15_000),
  });
  const body = (await res.json().catch(() => ({}))) as { hashed_token?: string; properties?: { hashed_token?: string }; msg?: string; message?: string; error_code?: string };
  const hash = body.properties?.hashed_token ?? body.hashed_token;
  if (!res.ok || !hash) {
    console.warn("login code: generate_link failed", res.status, body.error_code ?? "", (body.msg ?? body.message ?? "").slice(0, 200));
    throw new UserFacingError("Couldn't sign you in just now. Try again, or sign in with your password.");
  }
  return hash;
}

/**
 * Makes the Supabase account for an invited email that has none yet (Supabase Auth's admin users endpoint with the
 * server key, the email confirmed: the person just proved it with the code sent to it). An address that already has an
 * account is fine and stays as it is. Only after a right invitation code for exactly that email, or for someone just added
 * to a team by a person allowed to (activateAdded in instant-accounts.ts), with their name when it was given.
 */
export async function ensureInvitedAccount(email: string, env: Env = process.env, f: typeof fetch = fetch, fullName: string | null = null): Promise<void> {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY || env.E2E_FORM_FILES_KEY || "";
  if (!base || !key) throw new UserFacingError("Signing in with a code isn't set up yet. Sign in with Google or create a password.");
  const res = await f(`${base}/auth/v1/admin/users`, {
    method: "POST",
    headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ email, email_confirm: true, ...(fullName ? { user_metadata: { full_name: fullName.slice(0, 120) } } : {}) }),
    signal: AbortSignal.timeout(15_000),
  });
  if (res.ok) return;
  const body = (await res.json().catch(() => ({}))) as { msg?: string; message?: string; error_code?: string; code?: string | number };
  const text = `${body.error_code ?? ""} ${body.msg ?? body.message ?? ""}`;
  if (res.status === 422 && /email_exists|already (been )?registered/i.test(text)) return;
  console.warn("login code: invited account not made", res.status, text.trim().slice(0, 200));
  throw new UserFacingError("Couldn't sign you in just now. Try again, or sign in with Google.");
}

// ── Phone numbers from invitations and signups ───────────────────────────────────────
// docs/ARCHITECTURE.md "Phone numbers on invitations". All app_service: the person isn't signed in yet.

/** After ensureInvitedAccount: the invitation's phone signs its new account in from now on (nothing if it has none). */
export async function saveInvitedLoginPhone(tx: UserTx, invite: LoginInviteRef): Promise<void> {
  await tx.execute(sql`select app.save_invited_login_phone(${invite.kind}, ${invite.token})`);
}

export const PHONE_TAKEN = "This phone number is already used for sign-in by another account.";

/** Whether another account (not `email`'s own) signs in with this number. */
export async function loginPhoneTaken(tx: UserTx, phone: string, email: string): Promise<boolean> {
  const [r] = await tx.execute<{ v: boolean }>(sql`select app.login_phone_taken(${phone}, ${email}) as v`);
  return !!r?.v;
}

/** Saves the number someone signed up with, unless they have one already or someone else took it meanwhile. */
export async function saveSignupLoginPhone(tx: UserTx, userId: string, phone: string): Promise<void> {
  await tx.execute(sql`select app.save_signup_login_phone(${userId}::uuid, ${phone})`);
}

const SIGNUP_PHONE_MS = 2 * 86_400_000;
const signSignupPhone = (body: string, env: Env) => createHmac("sha256", otpSecret(env)).update(`signup-phone:${body}`).digest("base64url");

/**
 * The email and phone of a signup, signed, for its confirmation email's link (/auth/signup-phone). Only that link saves
 * the number: whoever opens it reads the email signed up with. Nothing is kept on the account, so signing in to it
 * another way never picks up a number that a stranger typed with someone else's email.
 */
export function signupPhoneToken(p: { email: string; phone: string }, env: Env = process.env, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify([p.email, p.phone, now + SIGNUP_PHONE_MS])).toString("base64url");
  return `${body}.${signSignupPhone(body, env)}`;
}

export function readSignupPhoneToken(token: string | null | undefined, env: Env = process.env, now = Date.now()): { email: string; phone: string } | null {
  const [body, sig, extra] = String(token ?? "").split(".");
  if (!body || !sig || extra !== undefined) return null;
  const given = Buffer.from(sig);
  const expected = Buffer.from(signSignupPhone(body, env));
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  const [email, phone, exp] = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as [string, string, number];
  return exp > now ? { email, phone } : null;
}

/** The number a pending invitation will sign the signed-in, invited person in with; null when it won't be used. */
export async function invitationSignInPhone(tx: UserTx, invite: LoginInviteRef): Promise<string | null> {
  const [r] = await tx.execute<{ v: string | null }>(sql`select app.invitation_sign_in_phone(${invite.kind}, ${invite.token}) as v`);
  return r?.v ?? null;
}

// ── The person's own sign-in WhatsApp number ──────────────────────────────────────

/** The signed-in person's sign-in WhatsApp number (RLS: their own row only), or null. */
export async function myLoginPhone(tx: UserTx): Promise<{ phone: string; verifiedAt: Date } | null> {
  const [row] = await tx.select({ phone: loginPhones.phone, verifiedAt: loginPhones.verifiedAt }).from(loginPhones).where(eq(loginPhones.userId, sql`(select auth.uid())`));
  return row ?? null;
}

/** Removes it (app.remove_my_login_phone: their own, never while someone views as them). */
export async function removeMyLoginPhone(tx: UserTx): Promise<boolean> {
  const [r] = await tx.execute<{ v: boolean }>(sql`select app.remove_my_login_phone() as v`);
  return !!r?.v;
}
