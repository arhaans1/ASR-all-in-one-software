import { confirmAgencyRazorpayCallback } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { requestOrigin } from "@/lib/actions";

export const dynamic = "force-dynamic";

/**
 * Razorpay Checkout posts here after an agency owner pays for ASR's plan (callback_url with
 * redirect: true). A cross-site form post carries no session, so the signature (ASR's key secret)
 * is the proof; the plan switches on only when it checks out and Razorpay captured the payment.
 */
export async function POST(request: Request, { params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(agencyId)) return new Response("Not found", { status: 404 });
  const origin = await requestOrigin();
  const raw = await request.text();
  if (raw.length > 20_000) return new Response("Too large", { status: 413 });
  const form = new URLSearchParams(raw);
  const paymentId = form.get("razorpay_payment_id") ?? "";
  const subscriptionId = form.get("razorpay_subscription_id") ?? "";
  const signature = form.get("razorpay_signature") ?? "";
  let confirmed: string | null = null;
  if (paymentId && subscriptionId && signature) {
    try {
      confirmed = await withService(getDatabase(), (tx) => confirmAgencyRazorpayCallback(tx, { paymentId, subscriptionId, signature }));
      if (!confirmed) console.warn("agency billing callback: not verified", agencyId);
    } catch (error) {
      console.error("agency billing callback failed", error);
    }
  }
  const state = confirmed ? "success" : paymentId ? "pending" : "failed";
  return Response.redirect(`${origin}/agency/${confirmed ?? agencyId}/usage?billing=${state}`, 303);
}
