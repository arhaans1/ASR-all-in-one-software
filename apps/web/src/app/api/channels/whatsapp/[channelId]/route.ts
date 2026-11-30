import { handleWhatsAppWebhook, whatsappChallenge } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

/** Meta's webhook setup check. */
export async function GET(request: Request, { params }: { params: Promise<{ channelId: string }> }) {
  const { channelId } = await params;
  const q = new URL(request.url).searchParams;
  const ok = await withService(getDatabase(), (tx) => whatsappChallenge(tx, channelId, q.get("hub.mode"), q.get("hub.verify_token")));
  return ok ? new Response(q.get("hub.challenge") ?? "", { headers: { "content-type": "text/plain" } }) : new Response("Forbidden", { status: 403 });
}

/** Incoming WhatsApp messages and delivery receipts (signed by Meta with the app secret). */
export async function POST(request: Request, { params }: { params: Promise<{ channelId: string }> }) {
  const { channelId } = await params;
  const raw = await request.text();
  if (raw.length > 1_000_000) return new Response("Too large", { status: 413 });
  const ok = await withService(getDatabase(), (tx) => handleWhatsAppWebhook(tx, channelId, raw, request.headers.get("x-hub-signature-256")));
  return ok ? Response.json({ received: true }) : new Response("Invalid signature", { status: 401 });
}
