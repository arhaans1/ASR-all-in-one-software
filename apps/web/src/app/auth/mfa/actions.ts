"use server";

import { cleanTotpCode, UserFacingError } from "@asr/core";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { safeNext } from "@/lib/safe-next";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Confirms the code from the person's authenticator app; the session becomes aal2 and the app opens. */
export async function verifySignInCode(_: ActionState, form: FormData): Promise<ActionState> {
  let done = false;
  const result = await runAction(async () => {
    const code = cleanTotpCode(formText(form, "code"));
    if (!code) throw new UserFacingError("Enter the 6-digit code from your authenticator app.");
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.mfa.listFactors();
    if (error) throw new UserFacingError("Your session has ended. Sign in again.");
    const factorId = formText(form, "factorId");
    const factor = data.totp.find((f) => f.id === factorId) ?? data.totp[0];
    if (!factor) {
      done = true;
      return;
    }
    const v = await supabase.auth.mfa.challengeAndVerify({ factorId: factor.id, code });
    if (v.error) throw new UserFacingError(/rate|too many/i.test(v.error.message) ? "Too many tries. Wait a minute and try again." : "That code didn't work. Check the time on your phone and try the newest code.");
    done = true;
  });
  if (done) redirect(safeNext(formText(form, "next")));
  return result;
}
