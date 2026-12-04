"use server";

import { cleanTotpCode, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { runDataAction, type DataResult } from "@/lib/actions";
import { requireRealUser } from "@/lib/session";
import { createSupabaseServerClient } from "@/lib/supabase/server";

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
