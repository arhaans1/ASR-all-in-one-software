import { handlePaymentWebhook } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { inviteOnboardedOwner } from "@/lib/checkout-onboarding";

export const dynamic = "force-dynamic";

/** Payment confirmations from a client's own Razorpay / Stripe account (signature-checked). */
export async function POST(request: Request, { params }: { params: Promise<{ provider: string; subAccountId: string }> }) {
  const { provider, subAccountId } = await params;
  if (provider !== "razorpay" && provider !== "stripe") return new Response("Not found", { status: 404 });
  const raw = await request.text();
  if (raw.length > 500_000) return new Response("Too large", { status: 413 });
  const ok = await withService(getDatabase(), (tx) => handlePaymentWebhook(tx, provider, subAccountId, raw, request.headers, inviteOnboardedOwner(tx)));
  return ok ? Response.json({ received: true }) : new Response("Invalid signature", { status: 400 });
}
