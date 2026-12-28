import { handleSesInbound } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { after } from "next/server";
import { kickConversationPush } from "@/lib/conversation-push";

export const dynamic = "force-dynamic";

/**
 * Replies received by Amazon SES (receipt rule → SNS → here). Only messages signed by SNS for a topic in
 * AWS_SES_INBOUND_TOPIC_ARN are accepted, and only for a signed reply address on SES_INBOUND_DOMAIN;
 * the first message (subscription confirmation) is confirmed automatically. A 5xx makes SNS retry.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  if (raw.length > 400_000) return new Response("Too large", { status: 413 });
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(getDatabase(), fn);
  const outcome = await handleSesInbound(run, raw);
  if (outcome === "invalid") return new Response("Forbidden", { status: 403 });
  if (outcome === "stored") after(kickConversationPush);
  return new Response(null, { status: 204 });
}
