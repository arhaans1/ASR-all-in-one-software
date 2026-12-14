import { authorizeUrl, canManage, getCalendar, oauthApp, signState, type SyncProvider } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule, requireNotOnboardingHeld, requireUser } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Starts connecting a booking calendar (admins) or your own calendar (`?for=me`) to Google / Outlook. */
export async function GET(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  const url = new URL(request.url);
  // Your own calendar (used for every calendar you host).
  if (url.searchParams.get("for") === "me") {
    const user = await requireUser();
    await requireNotOnboardingHeld();
    if ((provider !== "google" && provider !== "microsoft") || !oauthApp(provider as SyncProvider)) return new Response("Not found", { status: 404 });
    const state = signState({ calendarId: "", subAccountId: "", userId: user.sub, target: "user" });
    return NextResponse.redirect(authorizeUrl(provider as SyncProvider, `${await requestOrigin()}/api/calendar-oauth/${provider}/callback`, state));
  }
  const calendarId = url.searchParams.get("calendar") ?? "";
  const subAccountId = url.searchParams.get("sub") ?? "";
  if ((provider !== "google" && provider !== "microsoft") || !/^[0-9a-f-]{36}$/i.test(calendarId) || !/^[0-9a-f-]{36}$/i.test(subAccountId)) {
    return new Response("Not found", { status: 404 });
  }
  const ctx = await requireModule(subAccountId, "calendars");
  const cal = canManage(ctx.level) ? await asUser((tx) => getCalendar(tx, subAccountId, calendarId)) : null;
  if (!cal || !oauthApp(provider as SyncProvider)) return new Response("Not found", { status: 404 });
  const origin = await requestOrigin();
  const state = signState({ calendarId, subAccountId, userId: ctx.userId });
  return NextResponse.redirect(authorizeUrl(provider as SyncProvider, `${origin}/api/calendar-oauth/${provider}/callback`, state));
}
