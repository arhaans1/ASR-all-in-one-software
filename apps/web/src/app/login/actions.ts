"use server";

import { INVITED_EMAIL_ONLY, invitePhone, isInvitedEmail, NO_LOGIN_ACCOUNT, signupPhoneToken, UserFacingError } from "@asr/core";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { assertSignupPhoneFree, invitationFor, issueCode, joinInvitedTeams, saveSignupPhone } from "@/lib/login-codes";
import { agencySignupAllowed } from "@/lib/session";
import { safeNext } from "@/lib/safe-next";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { sendSignInLink } from "@/lib/supabase/sign-in-link";

const credentials = z.object({
  email: z.email("Enter a valid email"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});


export async function signIn(_: ActionState, form: FormData): Promise<ActionState> {
  let needsCode = false;
  const result = await runAction(async () => {
    const { email, password } = credentials.parse({ email: formText(form, "email"), password: formText(form, "password") });
    // From an invitation's /login: only the invited email (it's locked on the page too).
    const invite = await invitationFor(formText(form, "next"));
    if (invite && !isInvitedEmail(invite, email)) throw new UserFacingError(INVITED_EMAIL_ONLY);
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw new UserFacingError("Wrong email or password.");
    await joinInvitedTeams(email);
    // People with an authenticator app go straight to the code page (read from the new session, no extra
    // request). The proxy would send them there anyway, but after an action's redirect the address bar
    // would still show the page they asked for.
    const { data } = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    needsCode = data?.nextLevel === "aal2" && data.currentLevel !== "aal2";
  });
  const next = safeNext(formText(form, "next"));
  if (result?.ok && needsCode) redirect(`/auth/mfa${next !== "/" ? `?next=${encodeURIComponent(next)}` : ""}`);
  if (result?.ok) redirect(next);
  return result;
}

/** Signup refused on a plain /login while open signup is off (ALLOW_AGENCY_SIGNUP not "true"). */
const SIGNUP_BY_INVITATION = "New accounts are made by invitation. Open the invitation link you were sent, or sign in.";

/**
 * Creating an account with a password. Open signup only with ALLOW_AGENCY_SIGNUP=true; otherwise only from a pending
 * invitation's /login (next=/invite/<token> or /admin/join/<token>), and only for the invited email. Open signup needs a
 * phone number, saved as the person's sign-in WhatsApp number: at once when they're signed in at once, else when they
 * open the confirmation email's link (/auth/signup-phone). An invitation brings its own number.
 */
export async function signUp(_: ActionState, form: FormData): Promise<ActionState> {
  let signedIn = false;
  const result = await runAction(async () => {
    const invite = await invitationFor(formText(form, "next"));
    if (!invite && !agencySignupAllowed()) throw new UserFacingError(SIGNUP_BY_INVITATION);
    const { email, password } = credentials.parse({ email: formText(form, "email"), password: formText(form, "password") });
    if (invite && !isInvitedEmail(invite, email)) throw new UserFacingError(INVITED_EMAIL_ONLY);
    const fullName = formText(form, "fullName").trim().slice(0, 100);
    if (fullName.length < 2) throw new UserFacingError("Enter your name");
    const phone = invite ? null : invitePhone("Enter your phone number.").parse(formText(form, "phone"));
    if (phone) await assertSignupPhoneFree(phone, email);
    const after = safeNext(formText(form, "next"));
    const landing = phone ? `/auth/signup-phone?${new URLSearchParams({ t: signupPhoneToken({ email: email.trim().toLowerCase(), phone }), next: after })}` : after;

    const origin = (await headers()).get("origin") ?? "";
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName },
        emailRedirectTo: `${origin}/auth/confirm?next=${encodeURIComponent(landing)}`,
      },
    });
    if (error) throw new UserFacingError(error.message);
    // With email confirmation on (Supabase default) there is no session until they click the link.
    signedIn = Boolean(data.session);
    if (phone && data.session && data.user) await saveSignupPhone(data.user.id, phone);
    if (data.session) await joinInvitedTeams(data.user?.email);
  });
  if (result?.ok && signedIn) redirect(safeNext(formText(form, "next")));
  return result;
}

/** "Continue with Google": Supabase's Google sign-in, back to /auth/confirm (keeps ?next= for invitations). */
export async function signInWithGoogle(form: FormData): Promise<void> {
  const next = safeNext(formText(form, "next"));
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  const origin = `${h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")}://${host}`;
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: `${origin}/auth/confirm?next=${encodeURIComponent(next)}`, queryParams: { prompt: "select_account" } },
  });
  if (error || !data.url) redirect(`/login?error=google${next !== "/" ? `&next=${encodeURIComponent(next)}` : ""}`);
  redirect(data.url);
}

/**
 * "Forgot password?": emails a link to set a new password (Supabase, through the platform's email).
 * Always answers the same way, so it doesn't tell anyone which emails have accounts.
 */
export async function sendPasswordReset(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const email = z.email("Enter a valid email").parse(formText(form, "email").trim().toLowerCase());
    const origin = (await headers()).get("origin") ?? "";
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo: `${origin}/auth/confirm?next=${encodeURIComponent("/auth/set-password")}` });
    if (error && /rate limit|too many|seconds/i.test(error.message)) throw new UserFacingError("Please wait a minute before asking again.");
    if (error) console.warn("password reset email failed", error.message);
    return { message: "If that email has an account, a link to set a new password is on its way. Check your inbox (and spam)." };
  });
}

/**
 * "Email me a sign-in link": a one-time link that signs an existing person in (no password), back to `next`.
 * An email with no account gets a clear message. Supabase doesn't limit those requests per visitor, so each one first
 * counts against the sign-in codes' limits (issueCode, which also finds the account; the code it makes is never sent).
 */
export async function sendSignInLinkAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const email = z.email("Enter a valid email").parse(formText(form, "email").trim().toLowerCase());
    await issueCode("email", "login", email);
    const r = await sendSignInLink(email, safeNext(formText(form, "next")));
    if (r === "rate_limited") throw new UserFacingError("Please wait a minute before asking again.");
    if (r === "no_account") throw new UserFacingError(NO_LOGIN_ACCOUNT.email);
    if (r === "failed") throw new UserFacingError("The link couldn't be sent. Try again in a minute, or sign in another way.");
    return { message: "A sign-in link is on its way. Check your inbox (and spam)." };
  });
}
