import { appOrigin, googleVerifiedEmail, studentGoogleFinish, verifyStudentGoogleState } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

/** Google's answer for a student sign-in: match the verified email to an enrolled student / member. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const state = verifyStudentGoogleState(url.searchParams.get("state"));
  if (!state) return new Response("This sign-in link has expired. Go back and try again.", { status: 400 });
  const home = `${state.returnOrigin}/learn/${state.portalId}`;
  const code = url.searchParams.get("code");
  if (!code) return NextResponse.redirect(`${home}?google=cancelled`);
  try {
    const email = await googleVerifiedEmail(code, appOrigin() ?? url.origin);
    return NextResponse.redirect(await withService(getDatabase(), (tx) => studentGoogleFinish(tx, state.subAccountId, state.returnOrigin, email, state.next, state.portalId)));
  } catch (error) {
    console.error("student Google sign-in failed", (error as Error).message);
    return NextResponse.redirect(`${home}?google=failed`);
  }
}
