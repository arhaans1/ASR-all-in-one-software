"use server";

import { cleanTotpCode, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { formText, runAction, runDataAction, type ActionState, type DataResult } from "@/lib/actions";
import { requireRealUser, requireUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { appUrl } from "@/lib/app-url";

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
    if (error?.code === "same_password" || /different from the old/i.test(error?.message ?? "")) throw new UserFacingError("That's your current password. Choose a new one.");
    if (error?.code === "weak_password") throw new UserFacingError("That password is too easy to guess. Use a longer one with letters and numbers.");
    if (error?.code === "reauthentication_needed" || /reauthenticat/i.test(error?.message ?? "")) throw new UserFacingError("For safety, sign out and use \"Forgot password\" on the sign-in page to set a new one.");
    if (error) throw new UserFacingError("Couldn't change your password. Try again in a minute.");
    return { message: "Password saved. Use it next time you sign in." };
  });
  if (needsCode) redirect(`/auth/mfa?next=${encodeURIComponent("/account/security")}`);
  return result;
}

/**
 * Changes the signed-in person's own sign-in email. Supabase emails a confirmation link to the new address (and,
 * with secure email change, to the current one too); nothing changes until it's confirmed. Once it is, the
 * sync_profile_email trigger copies it to their profile. Nobody else can change someone's email.
 */
export async function changeEmailAction(_: ActionState, form: FormData): Promise<ActionState> {
  let needsCode = false;
  const result = await runAction(async () => {
    await notViewingAs();
    const user = await requireRealUser();
    const email = z.email("Enter a valid email address.").max(320).parse(formText(form, "email").trim().toLowerCase());
    if (email === user.email?.toLowerCase()) throw new UserFacingError("That's already your sign-in email.");
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.updateUser({ email }, { emailRedirectTo: `${await appUrl()}/auth/confirm?next=${encodeURIComponent("/account/security")}` });
    if (error && (error.code === "insufficient_aal" || /aal2/i.test(error.message))) {
      needsCode = true;
      return;
    }
    if (error?.code === "email_exists" || /already (been )?registered|already exists/i.test(error?.message ?? "")) throw new UserFacingError("Another account already uses that email.");
    if (error?.code === "over_email_send_rate_limit" || error?.status === 429) throw new UserFacingError("Too many emails just now. Try again in a few minutes.");
    if (error) throw new UserFacingError("Couldn't start the email change. Try again in a minute.");
    return { message: `Check ${email} (and your current inbox) for a confirmation link. Your sign-in email changes once you confirm.` };
  });
  if (needsCode) redirect(`/auth/mfa?next=${encodeURIComponent("/account/security")}`);
  return result;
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
