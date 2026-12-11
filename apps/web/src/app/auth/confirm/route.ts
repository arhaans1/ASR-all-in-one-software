import type { EmailOtpType } from "@supabase/supabase-js";
import { NextResponse, type NextRequest } from "next/server";
import { authErrorKind } from "@/lib/auth-error";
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
  if (code) {
    ok = !(await supabase.auth.exchangeCodeForSession(code)).error;
  } else if (tokenHash && type) {
    ok = !(await supabase.auth.verifyOtp({ type, token_hash: tokenHash })).error;
  }

  // Invite and password-reset links: choose a password first.
  const next = type === "recovery" || type === "invite" ? "/auth/set-password" : safeNext(searchParams.get("next"));
  return NextResponse.redirect(new URL(ok ? next : "/login?error=link", origin));
}
