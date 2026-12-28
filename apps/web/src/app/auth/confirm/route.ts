import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { authErrorKind } from "@/lib/auth-error";
import { joinInvitedTeams } from "@/lib/login-codes";
import { safeNext } from "@/lib/safe-next";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/** Landing page for email confirmation / magic links (the PKCE `code` and `token_hash` styles; a #fragment session goes on to /auth/link). */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type") as EmailOtpType | null;
  // Supabase came back with an error instead of a code (e.g. the Google step took too long): say so on /login.
  const failed = authErrorKind(searchParams);
  if (failed && !code) return NextResponse.redirect(new URL(`/login?error=${failed}`, origin));
  const supabase = await createSupabaseServerClient();

  // Neither: the link may carry the session in the address's #fragment (links sent without session storage,
  // when the Send Email Hook isn't on). The fragment never reaches the server but survives the redirect.
  if (!code && !(tokenHash && type)) {
    const link = new URL("/auth/link", origin);
    link.searchParams.set("next", safeNext(searchParams.get("next")));
    return NextResponse.redirect(link);
  }

  let ok = false;
  // Whose session it opened (Google, a sign-in link, a confirmed signup).
  let email: string | undefined;
  // A sign-in email change (docs/ARCHITECTURE.md "Changing your sign-in email"): with secure email change the first of
  // the two links only counts (no session yet); the second, or the only one, finishes it and signs this browser in.
  let emailStep: "confirmed" | "half" | null = null;
  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    ok = !error;
    email = data?.user?.email;
  } else if (tokenHash && type) {
    const { data, error } = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
    ok = !error;
    email = data?.session ? data.user?.email : undefined;
    if (ok && type === "email_change") emailStep = data?.session ? "confirmed" : "half";
  }

  if (ok) await joinInvitedTeams(email);

  // Invite and password-reset links: choose a password first.
  const next = type === "recovery" || type === "invite" ? "/auth/set-password" : safeNext(searchParams.get("next"));
  if (!ok) return NextResponse.redirect(new URL(type === "email_change" ? "/login?error=email_change" : "/login?error=link", origin));
  const to = new URL(next, origin);
  if (emailStep) to.searchParams.set("email", emailStep);
  return NextResponse.redirect(to);
}
