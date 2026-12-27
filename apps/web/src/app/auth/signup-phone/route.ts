import { readSignupPhoneToken } from "@asr/core";
import { NextResponse, type NextRequest } from "next/server";
import { saveSignupPhone } from "@/lib/login-codes";
import { safeNext } from "@/lib/safe-next";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Where a signup's confirmation email lands after /auth/confirm (docs/ARCHITECTURE.md "Phone numbers on invitations"):
 * saves the phone number signed up with as the person's sign-in WhatsApp number, then goes on to `next`. The number
 * comes signed in the link, which only the email's owner has, and counts only for that email's own session.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const signup = readSignupPhoneToken(searchParams.get("t"));
  if (signup) {
    const supabase = await createSupabaseServerClient();
    const { data } = await supabase.auth.getClaims();
    const claims = data?.claims;
    if (claims?.sub && String(claims.email ?? "").toLowerCase() === signup.email) await saveSignupPhone(claims.sub, signup.phone);
  }
  return NextResponse.redirect(new URL(safeNext(searchParams.get("next")), origin));
}
