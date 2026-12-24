import { NextResponse, type NextRequest } from "next/server";
import { forgetNativeDevice } from "@/lib/native-app";
import { safeNext } from "@/lib/safe-next";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export async function POST(request: NextRequest) {
  const supabase = await createSupabaseServerClient();
  // In the phone app: this phone stops getting their notifications (while the session can still say who they are).
  await forgetNativeDevice();
  // This browser only. Supabase's default ("global") ends every session the person has, so signing out in one
  // window (say, to try an invitation as someone else) left their other windows looking signed in while Supabase
  // refused them ("session_not_found"). "Sign out everywhere else" is on Sign-in & security.
  await supabase.auth.signOut({ scope: "local" });
  const form = await request.formData().catch(() => null);
  const next = safeNext(form?.get("next")?.toString());
  const url = new URL("/login", request.nextUrl.origin);
  if (next !== "/") url.searchParams.set("next", next);
  return NextResponse.redirect(url, { status: 303 });
}
