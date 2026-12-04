import { exchangeSocialCode, saveSocialAccounts, UserFacingError, verifySocialState } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Facebook sends the person back here after they pick Pages. Tokens are encrypted when saved and never logged. */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const state = verifySocialState(url.searchParams.get("state") ?? "");
  if (!state) return new Response("This link has expired. Please try connecting again.", { status: 400 });
  const origin = await requestOrigin();
  const back = (q: string) => NextResponse.redirect(`${origin}/s/${state.subAccountId}/social/accounts?${q}`);
  const ctx = await requireModule(state.subAccountId, "social");
  // The person finishing must be the one who started, and still allowed to manage accounts.
  if (ctx.userId !== state.userId || (ctx.level !== "platform_admin" && !ctx.permissions.includes("social.manage"))) return new Response("Not allowed", { status: 403 });
  const code = url.searchParams.get("code");
  if (!code) return back("connect=cancelled");
  try {
    const pages = await exchangeSocialCode(code, `${origin}/api/social/meta/callback`);
    if (!pages.length) return back("connect=none");
    const r = await asUser((tx) => saveSocialAccounts(tx, { agencyId: ctx.agency.id, subAccountId: state.subAccountId, userId: ctx.userId }, pages));
    const q = new URLSearchParams({ connect: "ok", fb: String(r.facebook), ig: String(r.instagram) });
    if (r.withoutInstagram.length) q.set("noig", r.withoutInstagram.slice(0, 5).join(", ").slice(0, 300));
    return back(q.toString());
  } catch (error) {
    if (error instanceof UserFacingError) return back(`connect=error&msg=${encodeURIComponent(error.message.slice(0, 200))}`);
    console.error("social: connect failed", error instanceof Error ? error.message.replace(/access_token=[^&\s]+/g, "access_token=…") : "error");
    return back("connect=error");
  }
}
