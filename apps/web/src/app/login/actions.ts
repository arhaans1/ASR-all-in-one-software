"use server";

import { UserFacingError } from "@asr/core";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { safeNext } from "@/lib/safe-next";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const credentials = z.object({
  email: z.email("Enter a valid email"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});


export async function signIn(_: ActionState, form: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    const { email, password } = credentials.parse({ email: formText(form, "email"), password: formText(form, "password") });
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    if (error) throw new UserFacingError("Wrong email or password.");
  });
  if (result?.ok) redirect(safeNext(formText(form, "next")));
  return result;
}

export async function signUp(_: ActionState, form: FormData): Promise<ActionState> {
  let signedIn = false;
  const result = await runAction(async () => {
    const { email, password } = credentials.parse({ email: formText(form, "email"), password: formText(form, "password") });
    const fullName = formText(form, "fullName").trim().slice(0, 100);
    if (fullName.length < 2) throw new UserFacingError("Enter your name");

    const origin = (await headers()).get("origin") ?? "";
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: { full_name: fullName },
        emailRedirectTo: `${origin}/auth/confirm?next=${encodeURIComponent(safeNext(formText(form, "next")))}`,
      },
    });
    if (error) throw new UserFacingError(error.message);
    // With email confirmation on (Supabase default) there is no session until they click the link.
    signedIn = Boolean(data.session);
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
