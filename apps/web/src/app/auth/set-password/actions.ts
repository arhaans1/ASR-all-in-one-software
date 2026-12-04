"use server";

import { UserFacingError } from "@asr/core";
import { redirect } from "next/navigation";
import { z } from "zod";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { createSupabaseServerClient } from "@/lib/supabase/server";

const tokenText = z.string().min(20).max(4000).regex(/^[A-Za-z0-9._-]+$/);

/**
 * Takes the session from an emailed link that carries it in the address's #fragment (Supabase's
 * invite / password-reset links when they were sent from the server). Supabase checks the tokens;
 * the session cookies are then set like a normal sign-in.
 */
export async function adoptLinkSession(accessToken: string, refreshToken: string): Promise<{ ok: boolean }> {
  const a = tokenText.safeParse(accessToken);
  const r = z.string().min(6).max(4000).regex(/^[A-Za-z0-9._-]+$/).safeParse(refreshToken);
  if (!a.success || !r.success) return { ok: false };
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.setSession({ access_token: a.data, refresh_token: r.data });
  return { ok: !error };
}

const passwordInput = z
  .object({ password: z.string().min(8, "Use at least 8 characters").max(72, "Use at most 72 characters"), confirm: z.string() })
  .refine((v) => v.password === v.confirm, { message: "The two passwords don't match", path: ["confirm"] });

/** Sets (or changes) the signed-in person's password, then opens the app. */
export async function setPassword(_: ActionState, form: FormData): Promise<ActionState> {
  let done = false;
  let needsCode = false;
  const result = await runAction(async () => {
    const { password } = passwordInput.parse({ password: formText(form, "password"), confirm: formText(form, "confirm") });
    const supabase = await createSupabaseServerClient();
    const { data } = await supabase.auth.getUser();
    if (!data.user) throw new UserFacingError("This link has expired. Ask for a new one below.");
    const { error } = await supabase.auth.updateUser({ password });
    // Two-step sign-in on: Supabase wants the authenticator code first, then they come back here.
    if (error && (error.code === "insufficient_aal" || /aal2/i.test(error.message))) needsCode = true;
    else if (error) throw new UserFacingError(error.message.includes("different from the old") ? "Choose a password you haven't used before." : error.message);
    done = true;
  });
  if (needsCode) redirect(`/auth/mfa?next=${encodeURIComponent("/auth/set-password")}`);
  if (done) redirect("/");
  return result;
}
