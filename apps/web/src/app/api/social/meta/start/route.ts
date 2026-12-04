import { signSocialState, socialAuthorizeUrl, socialMetaApp } from "@asr/core";
import { NextResponse } from "next/server";
import { requestOrigin } from "@/lib/actions";
import { requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Starts Facebook Login for the social planner: the person picks the Pages (and their Instagram accounts) to publish to. */
export async function GET(request: Request) {
  const subAccountId = new URL(request.url).searchParams.get("sub") ?? "";
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId) || !socialMetaApp()) return new Response("Not found", { status: 404 });
  const ctx = await requireModule(subAccountId, "social");
  if (ctx.level !== "platform_admin" && !ctx.permissions.includes("social.manage")) return new Response("Not allowed", { status: 403 });
  const state = signSocialState({ subAccountId, userId: ctx.userId });
  return NextResponse.redirect(socialAuthorizeUrl(`${await requestOrigin()}/api/social/meta/callback`, state));
}
