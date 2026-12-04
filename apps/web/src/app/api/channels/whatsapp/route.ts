import { handleWhatsAppAppWebhook, whatsappAppChallenge } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

/**
 * The webhook of ASR's own Meta app, for numbers connected with Embedded Signup (docs/WHATSAPP.md).
 * Numbers set up by hand on the client's own Meta app use /api/channels/whatsapp/<channel id>.
 */
export async function GET(request: Request) {
  const q = new URL(request.url).searchParams;
  return whatsappAppChallenge(q.get("hub.mode"), q.get("hub.verify_token"))
    ? new Response(q.get("hub.challenge") ?? "", { headers: { "content-type": "text/plain" } })
    : new Response("Forbidden", { status: 403 });
}

/** Messages, receipts and template reviews, signed by Meta with ASR's app secret; routed by phone number id. */
export async function POST(request: Request) {
  const raw = await request.text();
  if (raw.length > 3_000_000) return new Response("Too large", { status: 413 });
  const ok = await withService(getDatabase(), (tx) => handleWhatsAppAppWebhook(tx, raw, request.headers.get("x-hub-signature-256")));
  return ok ? Response.json({ received: true }) : new Response("Invalid signature", { status: 401 });
}
