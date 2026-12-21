"use server";

import { UserFacingError, type OtpChannel } from "@asr/core";
import { after } from "next/server";
import { z } from "zod";
import { requestOrigin, runDataAction, type DataResult } from "@/lib/actions";
import { checkCode, issueCode, loginIdentifier, sendCode, sessionTokenFor } from "@/lib/login-codes";
import { safeNext } from "@/lib/safe-next";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Passwordless sign-in on /login with a 6-digit code by email or WhatsApp (docs/ARCHITECTURE.md "Sign-in codes").
 * Password sign-in stays as it was.
 */

const channelInput = z.enum(["email", "whatsapp"]);

/**
 * Sends a sign-in code. The answer never says whether the address or number has an account: a code is recorded either
 * way (same limits), and it's sent after the reply, only when an account matched.
 */
export async function sendLoginCodeAction(input: { channel: OtpChannel; value: string; country?: string }): Promise<DataResult<{ identifier: string }>> {
  return runDataAction(async () => {
    const channel = channelInput.parse(input?.channel);
    const identifier = loginIdentifier(channel, String(input?.value ?? ""), input?.country);
    const deliver = await issueCode(channel, "login", identifier);
    if (deliver) {
      const origin = await requestOrigin();
      after(async () => {
        try {
          await sendCode(channel, deliver.to, deliver.code, origin, deliver.userId);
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
 */
export async function verifyLoginCodeAction(input: { channel: OtpChannel; identifier: string; code: string; next?: string }): Promise<DataResult<{ next: string }>> {
  return runDataAction(async () => {
    const channel = channelInput.parse(input?.channel);
    // The identifier comes back from the send step; read it the same way again (E.164 numbers keep their country).
    const identifier = loginIdentifier(channel, String(input?.identifier ?? ""));
    const found = await checkCode(channel, "login", identifier, String(input?.code ?? ""));
    const tokenHash = await sessionTokenFor(found.email);
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.verifyOtp({ type: "magiclink", token_hash: tokenHash });
    if (error) {
      console.warn("sign-in code: session not opened", error.status ?? "", error.message);
      throw new UserFacingError("Couldn't sign you in just now. Try again, or sign in with your password.");
    }
    const next = safeNext(input?.next);
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (data?.nextLevel === "aal2" && data.currentLevel !== "aal2") return { next: `/auth/mfa${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}` };
    return { next };
  }, "verifyLoginCode");
}
