"use server";

import { UserFacingError } from "@asr/core";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const credentials = z.object({
  email: z.email("Enter a valid email"),
  password: z.string().min(8, "Password must be at least 8 characters"),
});

/** Only allow redirects back into this app (no open redirects). */
function safeNext(next: string): string {
  return next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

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
      options: { data: { full_name: fullName }, emailRedirectTo: `${origin}/auth/confirm` },
    });
    if (error) throw new UserFacingError(error.message);
    // With email confirmation on (Supabase default) there is no session until they click the link.
    signedIn = Boolean(data.session);
  });
  if (result?.ok && signedIn) redirect("/");
  return result;
}
