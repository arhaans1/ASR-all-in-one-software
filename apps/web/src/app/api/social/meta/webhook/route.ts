import { handleSocialWebhook, socialWebhookChallenge } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { after } from "next/server";
import { kickConversationPush } from "@/lib/conversation-push";

export const dynamic = "force-dynamic";

/**
 * The social planner's Meta webhook (docs/SOCIAL.md): Facebook Page comments and Messenger messages (Page fields
 * `feed`, `messages`) and Instagram comments and messages (Instagram fields `comments`, `messages`). Meta checks it
 * with SOCIAL_META_VERIFY_TOKEN; every delivery is signed with SOCIAL_META_APP_SECRET (X-Hub-Signature-256).
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  return socialWebhookChallenge(q.get("hub.mode"), q.get("hub.verify_token"))
    ? new Response(q.get("hub.challenge") ?? "", { headers: { "content-type": "text/plain" } })
    : new Response("Forbidden", { status: 403 });
}

/** Comments, DMs and story replies / mentions, routed to every account that connected the Page or Instagram account. */
export async function POST(request: Request) {
  const raw = await request.text();
  if (raw.length > 3_000_000) return new Response("Too large", { status: 413 });
  const run = <T>(fn: Parameters<typeof withService<T>>[1]) => withService(getDatabase(), fn);
  const r = await handleSocialWebhook(run, raw, request.headers.get("x-hub-signature-256"));
  if (r.recorded) after(kickConversationPush);
  return r.ok ? Response.json({ received: true }) : new Response("Invalid signature", { status: 401 });
}
