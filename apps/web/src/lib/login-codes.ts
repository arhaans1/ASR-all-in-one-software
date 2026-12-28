import "server-only";
import { checkLoginCode, cleanOtpCode, clientIp, inviteFromNext, openInvitationsAfterSignIn, openInvitationsBeforeSignIn, usedInvitationEmail, issueLoginCode, issueMessage, loginInvitation, loginPhoneTaken, magicLinkTokenHash, NO_LOGIN_ACCOUNT, normalizeEmail, PHONE_TAKEN, saveInvitedLoginPhone, saveSignupLoginPhone, sendRoutedOtp, UserFacingError, verifyMessage, WHATSAPP_SIGN_IN_OFF, type LoginInvitation, type LoginInviteRef, type OtpChannel, type OtpPurpose } from "@asr/core";
import { isCountryCode, normalizePhone, type CountryCode } from "@asr/core/phone";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { headers } from "next/headers";
import { deliverAuthEmails } from "./auth-email-delivery";
import { appWhatsAppCodes, otpService } from "./whatsapp-otp";

/**
 * Sign-in codes on the server (docs/ARCHITECTURE.md "Sign-in codes"): reading what was typed, recording a code
 * (withService: app.login_otp_issue) and sending it, and checking a typed code (app.login_otp_verify).
 */

const asService = <T>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);

/**
 * Right after a session opened: the person goes on every team they have an open invitation to, without opening its link
 * (docs/ARCHITECTURE.md "Invitations not accepted yet"). `email` is the session's own.
 */
export const joinInvitedTeams = (email: string | null | undefined) => openInvitationsAfterSignIn(asService, email);

/**
 * The email address or WhatsApp number typed, normalized (E.164 for numbers; India unless another country was picked).
 * WhatsApp is refused here while it's off (no platform number, and none of the agency's own on its address), so every
 * WhatsApp step stops first.
 */
export async function loginIdentifier(channel: OtpChannel, raw: string, country?: string | null): Promise<string> {
  if (channel === "whatsapp" && !(await appWhatsAppCodes()).on) throw new UserFacingError(WHATSAPP_SIGN_IN_OFF);
  if (channel === "email") {
    const email = normalizeEmail(raw);
    if (!email) throw new UserFacingError("Enter a valid email address.");
    return email;
  }
  const c: CountryCode = isCountryCode(country) ? (country.toUpperCase() as CountryCode) : "IN";
  const r = normalizePhone(raw, c);
  if (!r.ok) throw new UserFacingError(r.error);
  return r.e164;
}

/**
 * Records a new code and returns what to send. Limits and refusals become the person's message, and so does signing in
 * with an address or number that has no account. The limits answer before that and count those requests too, so /login
 * can't be used to try out many addresses. Someone invited to a team who hasn't accepted yet is put on it first (once: it
 * says nothing back and gives no code), so they're never told they have no account. Null when nothing is to be sent (the app reviewers' demo email).
 */
export async function issueCode(channel: OtpChannel, purpose: OtpPurpose, identifier: string, userId: string | null = null, invite: LoginInviteRef | null = null) {
  const ip = clientIp(await headers());
  const whatsappOn = channel === "whatsapp" && (await appWhatsAppCodes()).on;
  if (purpose === "login") await openInvitationsBeforeSignIn(asService, channel, identifier);
  const r = await withService(getDatabase(), (tx) => issueLoginCode(tx, { channel, purpose, identifier, ip, userId, invite }, { whatsappOn }));
  const msg = issueMessage(r);
  if (msg) throw new UserFacingError(msg);
  if (purpose === "login" && !r.matched) throw new UserFacingError(NO_LOGIN_ACCOUNT[channel]);
  return r.deliver;
}

/**
 * Sends a code: by email as a branded sign-in email (the agency's look on its own app domain, like every sign-in email),
 * on WhatsApp from that agency's own number when it's ready (`agencyId`: requestAgency), else the platform's. Throws
 * when it couldn't be sent.
 */
export async function sendCode(channel: OtpChannel, to: string, code: string, origin: string, userId: string | null, agencyId: string | null): Promise<void> {
  if (channel === "whatsapp") {
    await sendRoutedOtp(otpService, agencyId ? { agencyId, userId } : null, to, code);
    return;
  }
  const sent = await deliverAuthEmails({ user: { id: userId ?? "", email: to }, email_data: { email_action_type: "login_code", token: code, redirect_to: `${origin}/login` } }, origin);
  if (!sent.ok) throw new Error(`sign-in code email: ${sent.message}`);
}

/** Checks a typed code; anything but a right one becomes the person's message. */
export async function checkCode(channel: OtpChannel, purpose: OtpPurpose, identifier: string, rawCode: string, userId: string | null = null, invite: LoginInviteRef | null = null) {
  const code = cleanOtpCode(rawCode);
  if (!code) throw new UserFacingError("Enter the 6-digit code.");
  const whatsappOn = channel === "whatsapp" && (await appWhatsAppCodes()).on;
  const r = await withService(getDatabase(), (tx) => checkLoginCode(tx, { channel, purpose, identifier, code, userId, invite }, { whatsappOn }));
  if (r.status !== "ok") throw new UserFacingError(verifyMessage(r));
  return r;
}

/** The Supabase token that opens a session for the account a right code belonged to. */
export async function sessionTokenFor(email: string | null): Promise<string> {
  if (!email) throw new UserFacingError("Couldn't sign you in just now. Try again, or sign in with your password.");
  return magicLinkTokenHash(email);
}

/**
 * The pending invitation behind /login?next=/invite/<token> or /admin/join/<token> (app.login_invitation, withService:
 * the visitor isn't signed in yet), or null. Its email is the only one /login then takes, in every way of signing in.
 */
export async function invitationFor(next: string | null | undefined): Promise<LoginInvitation | null> {
  if (!next) return null;
  return withService(getDatabase(), (tx) => loginInvitation(tx, next));
}

/** The email of someone the /invite/<token> link in `next` already put on its team: they just sign in. Null otherwise. */
export async function usedInvitationFor(next: string | null | undefined): Promise<string | null> {
  const ref = inviteFromNext(next);
  return ref?.kind === "team" ? withService(getDatabase(), (tx) => usedInvitationEmail(tx, ref.token)) : null;
}

/** Right after the invitation's account was made: the phone it was sent with signs them in from now on. Signing in never fails over it (accepting saves it too). */
export async function saveInvitePhone(invite: LoginInviteRef): Promise<void> {
  await withService(getDatabase(), (tx) => saveInvitedLoginPhone(tx, invite)).catch((error) => console.error("invited sign-in phone not saved", error));
}

/** Open signup: refuses a phone number another account signs in with. */
export async function assertSignupPhoneFree(phone: string, email: string): Promise<void> {
  if (await withService(getDatabase(), (tx) => loginPhoneTaken(tx, phone, email))) throw new UserFacingError(PHONE_TAKEN);
}

/** Open signup: the number someone signed up with, for the account just made or just confirmed. */
export async function saveSignupPhone(userId: string, phone: string): Promise<void> {
  await withService(getDatabase(), (tx) => saveSignupLoginPhone(tx, userId, phone)).catch((error) => console.error("signup phone not saved", error));
}
