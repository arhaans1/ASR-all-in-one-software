import { handleSesNotification } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

/**
 * Amazon SES deliverability events (delivery, bounce, complaint, open, click, reject) via SNS.
 * Only messages signed by SNS for the topic in AWS_SES_SNS_TOPIC_ARN are accepted; the first
 * message (subscription confirmation) is confirmed automatically.
 */
export async function POST(request: Request) {
  const raw = await request.text();
  if (raw.length > 256_000) return new Response("Too large", { status: 413 });
  const outcome = await withService(getDatabase(), (tx) => handleSesNotification(tx, raw));
  if (outcome === "invalid") return new Response("Forbidden", { status: 403 });
  return new Response(null, { status: 204 });
}
