import { confirmRazorpaySubscriptionCallback } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { requestOrigin } from "@/lib/actions";
import { inviteOnboardedOwner } from "@/lib/checkout-onboarding";

export const dynamic = "force-dynamic";

/**
 * Razorpay Checkout posts the signed result here after a subscription or instalment payment
 * (callback_url with redirect: true). It's a cross-site form post, so there's no session: the
 * signature (checked with the client's key secret) is the proof. The buyer then goes to the
 * thank-you page, which redirects to the product's thank-you URL once the charge is recorded.
 */
export async function POST(request: Request, { params }: { params: Promise<{ subscriptionId: string }> }) {
  const { subscriptionId } = await params;
  const origin = await requestOrigin();
  // Bought from the member portal: the return page sends them back there (it checks the account).
  const portal = new URL(request.url).searchParams.get("back") ?? "";
  const portalQuery = /^\/learn\/[0-9a-f-]{36}(\/[A-Za-z0-9_-]+)*$/i.test(portal) ? `&back=${encodeURIComponent(portal)}` : "";
  const back = `${origin}/pay/return?subscription=${encodeURIComponent(subscriptionId)}${portalQuery}`;
  const raw = await request.text();
  if (raw.length > 20_000) return new Response("Too large", { status: 413 });
  const form = new URLSearchParams(raw);
  const paymentId = form.get("razorpay_payment_id") ?? "";
  const providerSubscriptionId = form.get("razorpay_subscription_id") ?? "";
  const signature = form.get("razorpay_signature") ?? "";
  if (paymentId && signature) {
    try {
      const ok = await withService(getDatabase(), (tx) =>
        confirmRazorpaySubscriptionCallback(tx, subscriptionId, { paymentId, subscriptionId: providerSubscriptionId, signature }, fetch, inviteOnboardedOwner(tx)),
      );
      if (!ok) console.warn("razorpay subscription callback: signature didn't check out", subscriptionId);
    } catch (error) {
      console.error("razorpay subscription callback failed", error);
    }
  }
  // Failed or cancelled payments post error[...] fields instead; the return page shows the status.
  return Response.redirect(back, 303);
}
