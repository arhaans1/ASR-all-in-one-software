import "server-only";
import { createClient } from "@supabase/supabase-js";
import { headers } from "next/headers";
import { safeNext } from "@/lib/safe-next";
import { supabaseEnv } from "./env";

/** This request's own address (the agency's app domain on white-label), for links that come back here. */
export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const host = h.get("x-forwarded-host") ?? h.get("host") ?? "localhost:3000";
  return `${h.get("x-forwarded-proto") ?? (host.startsWith("localhost") ? "http" : "https")}://${host}`;
}

export type SignInLinkResult = "sent" | "no_account" | "rate_limited" | "failed";

/**
 * Emails an existing person a one-time sign-in link (Supabase's magic link) that opens `next`. Never creates an
 * account. Sent from a client without session storage, so nothing is kept in the sender's browser and the link
 * works on whichever device it's opened: with the Send Email Hook it carries a token_hash (/auth/confirm), without
 * it the session comes back in the address's #fragment (/auth/confirm → /auth/link).
 */
export async function sendSignInLink(email: string, next: string): Promise<SignInLinkResult> {
  const { url, key } = supabaseEnv();
  const supabase = createClient(url, key, { auth: { flowType: "implicit", persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  const redirect = `${await requestOrigin()}/auth/confirm?next=${encodeURIComponent(safeNext(next))}`;
  const { error } = await supabase.auth.signInWithOtp({ email, options: { shouldCreateUser: false, emailRedirectTo: redirect } });
  if (!error) return "sent";
  if (error.status === 429 || /rate limit|too many|seconds/i.test(error.message)) return "rate_limited";
  if (/signups? not allowed|user not found/i.test(error.message)) return "no_account";
  console.warn("sign-in link failed", error.status ?? "", error.message);
  return "failed";
}
