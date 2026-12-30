"use client";

import { useState } from "react";
import { Checkbox, Field, SelectField } from "@/components/ui";
import { SubscriptionSetupHelp } from "./subscription-setup-help";

export type GatewayChoice = { key: string; label: string; connected: boolean };
const RECURRING = ["razorpay", "stripe", "paypal"];

/**
 * New product: the gateway it's collected with, one-time, subscription or instalments, and how often it's charged.
 * Subscriptions and instalments are Razorpay, Stripe and PayPal only, so picking one of those narrows the gateway list.
 */
export function BillingFields({
  webhookMissing,
  paypalWebhookMissing,
  webhookUrls,
  provider: initialProvider,
  gateways,
}: {
  webhookMissing: boolean;
  /** PayPal is connected without its webhook. */
  paypalWebhookMissing: boolean;
  webhookUrls: { razorpay: string; stripe: string };
  provider: string;
  gateways: GatewayChoice[];
}) {
  const [billing, setBilling] = useState("one_time");
  const [period, setPeriod] = useState("month");
  const [provider, setProvider] = useState(initialProvider);
  const recurring = billing !== "one_time";
  const options = recurring ? gateways.filter((g) => RECURRING.includes(g.key)) : gateways;
  // A one-time-only gateway can't stay picked for a subscription: fall back to Razorpay or Stripe.
  const picked = options.some((g) => g.key === provider) ? provider : (options.find((g) => g.connected)?.key ?? options[0]?.key ?? "razorpay");
  return (
    <div className="space-y-3">
      <SelectField label="Collect with" name="provider" value={picked} onChange={(e) => setProvider(e.target.value)}>
        {options.map((g) => (
          <option key={g.key} value={g.key}>
            {g.label}
            {g.connected ? "" : " (not connected yet)"}
          </option>
        ))}
      </SelectField>
      {recurring && gateways.some((g) => !RECURRING.includes(g.key)) ? (
        <p className="-mt-2 text-xs text-muted">PayU, Cashfree and Instamojo take one-time payments only; subscriptions and instalments use Razorpay, Stripe or PayPal.</p>
      ) : null}
      {picked === "paypal" ? <p data-paypal-currency-note className="-mt-2 text-xs text-muted">PayPal can&apos;t take INR or AED: price this in USD, EUR, GBP, SGD or AUD.</p> : null}
      <SelectField label="Billing" name="billing" value={billing} onChange={(e) => setBilling(e.target.value)}>
        <option value="one_time">One-time payment</option>
        <option value="subscription">Subscription (charged until cancelled)</option>
        <option value="instalments">Instalments (a set number of payments)</option>
      </SelectField>
      {recurring ? (
        <>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Charge every" name="billingIntervalCount" type="number" min={1} max={period === "year" ? 1 : 12} defaultValue={1} required />
            <SelectField label="Period" name="billingInterval" value={period} onChange={(e) => setPeriod(e.target.value)}>
              <option value="week">week(s)</option>
              <option value="month">month(s)</option>
              <option value="year">year</option>
            </SelectField>
          </div>
          {billing === "instalments" ? <Field label="Number of instalments" name="instalmentCount" type="number" min={2} max={60} required placeholder="6" /> : null}
          {billing === "subscription" ? (
            <div>
              <Field label="Free trial (days)" name="trialDays" type="number" min={1} max={365} placeholder="No trial" hint="Optional" />
              <p className="mt-1 text-xs text-muted">
                The buyer sets up their card or UPI mandate at checkout and is first charged when the trial ends. They get the course and community
                straight away; if the first charge fails or they cancel, access ends with the trial. One trial per buyer.
              </p>
            </div>
          ) : null}
          {billing === "subscription" ? (
            <div>
              <Field label="Plan group" name="planGroup" maxLength={60} placeholder="e.g. Membership" hint="Optional" />
              <p className="mt-1 text-xs text-muted">
                Subscriptions with the same plan group can be switched between by the buyer (My account) or your team: a pricier plan straight away
                (the provider charges the difference), a cheaper one from the next renewal.
              </p>
            </div>
          ) : null}
          <p className="text-xs text-muted">The price above is charged each time. The buyer pays the first one at checkout (or when the free trial ends); the rest are charged automatically.</p>
          <Checkbox
            name="endRevokesAccess"
            defaultChecked
            label={billing === "instalments" ? "Remove course and community access if the instalments stop early" : "Remove course and community access when the subscription ends"}
          />
          {picked === "paypal" ? null : webhookMissing ? (
            <p className="rounded-lg bg-warning/10 p-3 text-xs text-ink">
              Renewals are confirmed by webhook. Save the webhook secret for this provider (above) before sharing the checkout link.
            </p>
          ) : null}
          {picked === "paypal" && paypalWebhookMissing ? (
            <p className="rounded-lg bg-warning/10 p-3 text-xs text-ink">Renewals are confirmed by webhook. Add PayPal&apos;s webhook (Connect Gateway → PayPal → Manage) before sharing the checkout link.</p>
          ) : null}
          <SubscriptionSetupHelp webhookUrls={webhookUrls} provider={picked} />
        </>
      ) : null}
    </div>
  );
}
