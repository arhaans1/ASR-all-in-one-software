import { handleBillingWebhook } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

/** Subscription events from ASR's own Razorpay / Stripe account (signature-checked). */
export async function POST(request: Request, { params }: { params: Promise<{ provider: string }> }) {
  const { provider } = await params;
  if (provider !== "razorpay" && provider !== "stripe") return new Response("Not found", { status: 404 });
  const raw = await request.text();
  if (raw.length > 500_000) return new Response("Too large", { status: 413 });
  const ok = await withService(getDatabase(), (tx) => handleBillingWebhook(tx, provider, raw, request.headers));
  return ok ? Response.json({ received: true }) : new Response("Invalid signature", { status: 400 });
}
