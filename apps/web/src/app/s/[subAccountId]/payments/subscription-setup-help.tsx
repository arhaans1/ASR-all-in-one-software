"use client";

import { CopyLink } from "@/components/copy-link";

const EVENTS = {
  razorpay: ["subscription.authenticated", "subscription.activated", "subscription.charged", "subscription.pending", "subscription.halted", "subscription.cancelled", "subscription.completed"],
  stripe: ["invoice.paid", "invoice.payment_failed", "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"],
};

/**
 * New subscription or instalment product: what the account has to switch on at its provider so
 * renewals are confirmed (Razorpay Subscriptions, and the webhook events on our URL).
 */
export function SubscriptionSetupHelp({ webhookUrls, provider }: { webhookUrls: { razorpay: string; stripe: string }; provider: string }) {
  return (
    <div className="space-y-2 rounded-lg border border-line bg-canvas p-3 text-xs text-ink">
      <p className="font-semibold">Before you share the checkout link</p>
      <details open={provider === "razorpay"}>
        <summary className="cursor-pointer font-medium">Razorpay: step by step</summary>
        <ol className="mt-2 list-decimal space-y-2 pl-4 text-muted">
          <li>
            Switch on <b className="text-ink">Subscriptions</b> in your Razorpay account: Dashboard → Subscriptions. If it asks you to request access, do that
            and wait for Razorpay to approve it (usually a day or two).
          </li>
          <li>
            Go to Dashboard → Account &amp; Settings → <b className="text-ink">Webhooks</b>. Edit the webhook with this URL (or add it):
            <CopyLink url={webhookUrls.razorpay} />
          </li>
          <li>
            Tick these events, in addition to the payment ones you already have:
            <CopyLink url={EVENTS.razorpay.join(", ")} />
          </li>
          <li>Save. Use the same webhook secret you entered here (Payments → Razorpay → Replace keys, if you change it).</li>
        </ol>
      </details>
      <details open={provider === "stripe"}>
        <summary className="cursor-pointer font-medium">Stripe: step by step</summary>
        <ol className="mt-2 list-decimal space-y-2 pl-4 text-muted">
          <li>
            Go to Developers → <b className="text-ink">Webhooks</b>. Edit the endpoint with this URL (or add it):
            <CopyLink url={webhookUrls.stripe} />
          </li>
          <li>
            Add these events:
            <CopyLink url={EVENTS.stripe.join(", ")} />
          </li>
          <li>Save. The signing secret must match the webhook secret saved here.</li>
        </ol>
      </details>
      {provider === "paypal" ? (
        <p className="text-muted">
          <b className="text-ink">PayPal:</b> nothing to add. Its webhook is set up when you connect it (Connect Gateway → PayPal → Manage shows it). Test one subscription with Sandbox keys first.
        </p>
      ) : null}
      <p className="text-muted">Without these, the first payment works but renewals, failed payments and cancellations won&apos;t reach your account.</p>
    </div>
  );
}
