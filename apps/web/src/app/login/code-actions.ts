"use server";

import { ensureInvitedAccount, INVITED_EMAIL_ONLY, isInvitedEmail, UserFacingError, type OtpChannel } from "@asr/core";
import { after } from "next/server";
import { z } from "zod";
import { requestOrigin, runDataAction, type DataResult } from "@/lib/actions";
import { checkCode, invitationFor, issueCode, joinInvitedTeams, loginIdentifier, saveInvitePhone, sendCode, sessionTokenFor } from "@/lib/login-codes";
import { safeNext } from "@/lib/safe-next";
import { requestAgency } from "@/lib/whatsapp-otp";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Passwordless sign-in on /login with a 6-digit code by email or WhatsApp (docs/ARCHITECTURE.md "Sign-in codes").
 * Password sign-in stays as it was.
 */

const channelInput = z.enum(["email", "whatsapp"]);

/**
 * Sends a sign-in code, after the reply. An address or number with no account is refused with a clear message (issueCode),
 * under the same limits as one with an account.
 *
 * With a pending invitation in `next` (/invite/<token>, /admin/join/<token>), the code goes only to the invitation's own
 * email, and is sent whether or not that email has an account yet (the account is made once the code is right).
 */
export async function sendLoginCodeAction(input: { channel: OtpChannel; value: string; country?: string; next?: string }): Promise<DataResult<{ identifier: string }>> {
  return runDataAction(async () => {
    const channel = channelInput.parse(input?.channel);
    const identifier = await loginIdentifier(channel, String(input?.value ?? ""), input?.country);
    const invite = channel === "email" ? await invitationFor(input?.next) : null;
    if (invite && !isInvitedEmail(invite, identifier)) throw new UserFacingError(INVITED_EMAIL_ONLY);
    const deliver = invite ? await issueCode(channel, "invite", identifier, null, invite) : await issueCode(channel, "login", identifier);
    if (deliver) {
      const origin = await requestOrigin();
      const agencyId = await requestAgency();
      after(async () => {
        try {
          await sendCode(channel, deliver.to, deliver.code, origin, deliver.userId, agencyId);
        } catch (error) {
          console.error("sign-in code not sent", channel, error instanceof Error ? error.message.slice(0, 300) : error);
        }
      });
    }
    return { identifier };
  }, "sendLoginCode");
}

/**
 * Checks the code and, when it's right, signs this browser in with a normal Supabase session (a one-time magic-link
 * token for that account, verified here). People with two-step sign-in go on to their authenticator code.
 *
 * An invitation's code (pending invitation in `next`, its own email): an invited email with no account yet gets one
 * (confirmed: they just proved the address) with the invitation's phone as its sign-in number, then the same session, and goes on to the invitation to accept it.
 */
export async function verifyLoginCodeAction(input: { channel: OtpChannel; identifier: string; code: string; next?: string }): Promise<DataResult<{ next: string }>> {
  return runDataAction(async () => {
    const channel = channelInput.parse(input?.channel);
    // The identifier comes back from the send step; read it the same way again (E.164 numbers keep their country).
    const identifier = await loginIdentifier(channel, String(input?.identifier ?? ""));
    const invite = channel === "email" ? await invitationFor(input?.next) : null;
    if (invite && !isInvitedEmail(invite, identifier)) throw new UserFacingError(INVITED_EMAIL_ONLY);
    const found = invite
      ? await checkCode(channel, "invite", identifier, String(input?.code ?? ""), null, invite)
      : await checkCode(channel, "login", identifier, String(input?.code ?? ""));
    if (invite && !found.userId && found.email) {
      await ensureInvitedAccount(found.email);
      await saveInvitePhone(invite);
    }
    const tokenHash = await sessionTokenFor(found.email);
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: tokenHash });
    if (error) {
      console.warn("sign-in code: session not opened", error.status ?? "", error.message);
      throw new UserFacingError("Couldn't sign you in just now. Try again, or sign in with your password.");
    }
    await joinInvitedTeams(found.email);
    const next = invite ? invite.next : safeNext(input?.next);
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (data?.nextLevel === "aal2" && data.currentLevel !== "aal2") return { next: `/auth/mfa${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}` };
    return { next };
  }, "verifyLoginCode");
}
