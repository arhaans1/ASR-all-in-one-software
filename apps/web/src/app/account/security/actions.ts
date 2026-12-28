"use server";

import { assertEmailFree, cancelEmailChange, removeMyLoginPhone, cleanNewEmail, cleanTotpCode, emailChangeErrorMessage, emailChangeWait, isSessionEnded, myPendingEmailChange, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { formText, requestOrigin, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { checkCode, issueCode, loginIdentifier, sendCode } from "@/lib/login-codes";
import { asRealUser, asUser, requireRealUser, requireUser } from "@/lib/session";
import { forgetNativeDevice } from "@/lib/native-app";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { appUrl } from "@/lib/app-url";
import { requestAgency } from "@/lib/whatsapp-otp";

/**
 * Two-step sign-in for the person signed in, with their own Supabase session (Supabase Auth keeps the
 * secret; we never store it). See docs/ARCHITECTURE.md "Two-step sign-in".
 */

const nameInput = z.string().trim().max(60);

/** Starts adding an authenticator app: the QR code and the key to type in by hand. */
export async function startAuthenticatorAction(name: string): Promise<DataResult<{ factorId: string; qrCode: string; secret: string }>> {
  return runDataAction(async () => {
    await requireRealUser();
    const supabase = await createSupabaseServerClient();
    // Half-finished set-ups from earlier tries go first (Supabase refuses a second one with the same name).
    const { data: list } = await supabase.auth.mfa.listFactors();
    for (const f of list?.all ?? []) if (f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
    const friendlyName = nameInput.parse(name) || `Authenticator ${new Date().toISOString().slice(0, 10)}`;
    const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName, issuer: "ASR All-in-One" });
    if (error || !data) throw new UserFacingError(/already exists/i.test(error?.message ?? "") ? "You already have an authenticator with that name. Pick another name." : "Couldn't start two-step sign-in. Try again in a minute.");
    return { factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret };
  });
}

/** Finishes adding it with the first code from the app; the session becomes aal2. */
export async function confirmAuthenticatorAction(factorId: string, rawCode: string): Promise<DataResult<true>> {
  return runDataAction(async () => {
    await requireRealUser();
    const code = cleanTotpCode(rawCode);
    if (!code) throw new UserFacingError("Enter the 6-digit code your app shows.");
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId: z.string().uuid().parse(factorId), code });
    if (error) throw new UserFacingError("That code didn't work. Check the time on your phone and try the newest code.");
    revalidatePath("/account/security");
    return true as const;
  });
}

/** Removes an authenticator (Supabase asks for an aal2 session for a confirmed one). */
export async function removeAuthenticatorAction(factorId: string): Promise<DataResult<true>> {
  return runDataAction(async () => {
    await requireRealUser();
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.mfa.unenroll({ factorId: z.string().uuid().parse(factorId) });
    if (error) throw new UserFacingError("Couldn't remove it. Sign in again with your code and try once more.");
    // Back to a password-level session when none are left (the proxy stops asking).
    await supabase.auth.refreshSession();
    revalidatePath("/account/security");
    return true as const;
  });
}

/** "Log in as" shows someone else's profile with the viewer's own session: their sign-in can't be changed from it. */
async function notViewingAs() {
  await requireRealUser();
  if ((await requireUser()).imp) throw new UserFacingError("You're viewing as someone else. They change their own password and devices.");
}

const passwordInput = z
  .object({ password: z.string().min(8, "Use at least 8 characters").max(72, "Use at most 72 characters"), confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "The two passwords don't match", path: ["confirm"] });

/** Sets or changes the signed-in person's password (people who sign in with Google or a link can add one). */
export async function changePasswordAction(_: ActionState, form: FormData): Promise<ActionState> {
  let needsCode = false;
  let ended = false;
  const result = await runAction(async () => {
    await notViewingAs();
    const { password } = passwordInput.parse({ password: formText(form, "password"), confirm: formText(form, "confirm") });
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.updateUser({ password });
    // Two-step sign-in on and this session hasn't had the code yet: Supabase wants it first.
    if (error && (error.code === "insufficient_aal" || /aal2/i.test(error.message))) {
      needsCode = true;
      return;
    }
    if (isSessionEnded(error)) {
      ended = true;
      return;
    }
    if (error?.code === "same_password" || /different from the old/i.test(error?.message ?? "")) throw new UserFacingError("That's your current password. Choose a new one.");
    if (error?.code === "weak_password") throw new UserFacingError("That password is too easy to guess. Use a longer one with letters and numbers.");
    if (error?.code === "reauthentication_needed" || /reauthenticat/i.test(error?.message ?? "")) throw new UserFacingError("For safety, sign out and use \"Forgot password\" on the sign-in page to set a new one.");
    if (error) throw new UserFacingError("Couldn't change your password. Try again in a minute.");
    return { message: "Password saved. Use it next time you sign in." };
  });
  if (needsCode) redirect(`/auth/mfa?next=${encodeURIComponent("/account/security")}`);
  if (ended) await signInAgain("/account/security");
  return result;
}

/** Where the confirmation link lands: back on the page the change started from (My profile or Sign-in & security). */
const EMAIL_PAGES = ["/account", "/account/security"] as const;
const emailPage = (form: FormData) => {
  const back = formText(form, "back");
  return (EMAIL_PAGES as readonly string[]).includes(back) ? back : "/account";
};
const confirmLink = async (back: string) => `${await appUrl()}/auth/confirm?next=${encodeURIComponent(back)}`;

/**
 * This browser's session was signed out elsewhere (another tab or device): its access token still checks out locally,
 * but Supabase Auth refuses it ("session_not_found"). Clear it here and go to sign-in, which says why.
 */
async function signInAgain(back: string): Promise<never> {
  await forgetNativeDevice();
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: "local" }).catch(() => undefined);
  redirect(`/login?error=session_ended&next=${encodeURIComponent(back)}`);
}

/**
 * Starts a change of the signed-in person's own sign-in email (docs/ARCHITECTURE.md "Changing your sign-in email").
 * Supabase emails a confirmation link to the new address (and, with secure email change, to the current one too);
 * nothing changes until it's confirmed, and they keep the same account (user id), so every membership and role stays.
 * Once confirmed, sync_profile_email copies it to their profile and on_email_change logs it and moves their open
 * invitations. Nobody can change someone else's email.
 */
export async function changeEmailAction(_: ActionState, form: FormData): Promise<ActionState> {
  let needsCode = false;
  let ended = false;
  const back = emailPage(form);
  const result = await runAction(async () => {
    await notViewingAs();
    const user = await requireRealUser();
    const email = cleanNewEmail(formText(form, "email"), user.email);
    await asUser((tx) => assertEmailFree(tx, email));
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.updateUser({ email }, { emailRedirectTo: await confirmLink(back) });
    if (error && (error.code === "insufficient_aal" || /aal2/i.test(error.message))) {
      needsCode = true;
      return;
    }
    if (isSessionEnded(error)) {
      ended = true;
      return;
    }
    if (error) {
      console.error("email change: updateUser failed", { code: error.code, status: error.status, message: error.message });
      throw new UserFacingError(emailChangeErrorMessage(error));
    }
    revalidatePath(back);
    return { message: `Check ${email} (and your current inbox) for a confirmation link. Your sign-in email changes once you confirm.` };
  });
  if (needsCode) redirect(`/auth/mfa?next=${encodeURIComponent(back)}`);
  if (ended) await signInAgain(back);
  return result;
}

/** Sends the confirmation email(s) for their pending email change again (Supabase allows one a minute). */
export async function resendEmailChangeAction(_: ActionState, form: FormData): Promise<ActionState> {
  const back = emailPage(form);
  let ended = false;
  const result = await runAction(async () => {
    await notViewingAs();
    const pending = await asUser((tx) => myPendingEmailChange(tx));
    if (!pending) throw new UserFacingError("There's no email change waiting. Start a new one.");
    const wait = emailChangeWait(pending.sentAt);
    if (wait > 0) throw new UserFacingError(`We just sent it. You can send it again in ${wait} seconds.`);
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.resend({ type: "email_change", email: pending.newEmail, options: { emailRedirectTo: await confirmLink(back) } });
    if (isSessionEnded(error)) {
      ended = true;
      return;
    }
    if (error) {
      console.error("email change: resend failed", { code: error.code, status: error.status, message: error.message });
      throw new UserFacingError(emailChangeErrorMessage(error));
    }
    revalidatePath(back);
    return { message: `Sent again to ${pending.newEmail}.` };
  });
  if (ended) await signInAgain(back);
  return result;
}

/** Cancels their pending email change: the links already sent stop working. */
export async function cancelEmailChangeAction(_: ActionState, form: FormData): Promise<ActionState> {
  const back = emailPage(form);
  return runAction(async () => {
    await notViewingAs();
    const cancelled = await asUser((tx) => cancelEmailChange(tx));
    revalidatePath(back);
    return { message: cancelled ? "Email change cancelled. You still sign in with your current email." : "There was no email change waiting." };
  });
}

/** Signs this person out everywhere except this browser (lost phone, shared computer). */
export async function signOutOtherDevicesAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await notViewingAs();
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signOut({ scope: "others" });
    if (error) throw new UserFacingError("Couldn't sign out your other devices. Try again in a minute.");
    return { message: "Signed out everywhere else. This browser stays signed in." };
  });
}

/**
 * Sign in with WhatsApp (docs/ARCHITECTURE.md "Sign-in codes"): sends a code to the number the person wants to sign in
 * with. The number is saved only once that code is typed back, so nobody can claim a number that isn't theirs.
 */
export async function sendLoginPhoneCodeAction(input: { phone: string; country?: string }): Promise<DataResult<{ phone: string }>> {
  return runDataAction(async () => {
    await notViewingAs();
    const user = await requireRealUser();
    const phone = await loginIdentifier("whatsapp", String(input?.phone ?? ""), input?.country);
    const deliver = await issueCode("whatsapp", "verify_phone", phone, user.sub);
    if (!deliver) throw new UserFacingError("Couldn't send a code just now. Try again in a minute.");
    try {
      await sendCode("whatsapp", deliver.to, deliver.code, await requestOrigin(), user.sub, await requestAgency());
    } catch (error) {
      console.error("sign-in WhatsApp code not sent", error instanceof Error ? error.message.slice(0, 300) : error);
      throw new UserFacingError("WhatsApp couldn't deliver the code just now. Check the number, or try again later.");
    }
    return { phone };
  }, "sendLoginPhoneCode");
}

/** Saves the number once the code sent to it is right. */
export async function confirmLoginPhoneAction(input: { phone: string; code: string }): Promise<DataResult<true>> {
  return runDataAction(async () => {
    await notViewingAs();
    const user = await requireRealUser();
    const phone = await loginIdentifier("whatsapp", String(input?.phone ?? ""));
    await checkCode("whatsapp", "verify_phone", phone, String(input?.code ?? ""), user.sub);
    revalidatePath("/account/security");
    return true as const;
  }, "confirmLoginPhone");
}

/** Stops signing in with WhatsApp (their own number only). */
export async function removeLoginPhoneAction(): Promise<DataResult<true>> {
  return runDataAction(async () => {
    await notViewingAs();
    await asRealUser((tx) => removeMyLoginPhone(tx));
    revalidatePath("/account/security");
    return true as const;
  }, "removeLoginPhone");
}
