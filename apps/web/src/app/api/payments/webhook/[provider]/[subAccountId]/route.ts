import { handlePaymentWebhook, PROVIDER_KEYS, type ProviderKey } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { inviteOnboardedOwner } from "@/lib/checkout-onboarding";

export const dynamic = "force-dynamic";

/**
 * Payment confirmations from a client's own Razorpay, Stripe, PayU, Cashfree, Instamojo or PayPal account
 * (signature-checked: JSON for most, a form post for Instamojo and PayU).
 */
export async function POST(request: Request, { params }: { params: Promise<{ provider: string; subAccountId: string }> }) {
  const { provider, subAccountId } = await params;
  if (!(PROVIDER_KEYS as readonly string[]).includes(provider)) return new Response("Not found", { status: 404 });
  const raw = await request.text();
  if (raw.length > 500_000) return new Response("Too large", { status: 413 });
  const ok = await withService(getDatabase(), (tx) => handlePaymentWebhook(tx, provider as ProviderKey, subAccountId, raw, request.headers, inviteOnboardedOwner(tx)));
  return ok ? Response.json({ received: true }) : new Response("Invalid signature", { status: 400 });
}
