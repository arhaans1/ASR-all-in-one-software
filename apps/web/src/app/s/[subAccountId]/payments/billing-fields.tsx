"use client";

import { useState } from "react";
import { Checkbox, Field, SelectField } from "@/components/ui";
import { SubscriptionSetupHelp } from "./subscription-setup-help";

/** New product: one-time, subscription or instalments, and how often it's charged. */
export function BillingFields({ webhookMissing, webhookUrls, provider }: { webhookMissing: boolean; webhookUrls: { razorpay: string; stripe: string }; provider: string }) {
  const [billing, setBilling] = useState("one_time");
  const [period, setPeriod] = useState("month");
  const recurring = billing !== "one_time";
  return (
    <div className="space-y-3">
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
          <p className="text-xs text-muted">The price above is charged each time. The buyer pays the first one at checkout; the rest are charged automatically.</p>
          <Checkbox
            name="endRevokesAccess"
            defaultChecked
            label={billing === "instalments" ? "Remove course and community access if the instalments stop early" : "Remove course and community access when the subscription ends"}
          />
          {webhookMissing ? (
            <p className="rounded-lg bg-warning/10 p-3 text-xs text-ink">
              Renewals are confirmed by webhook. Save the webhook secret for this provider (above) before sharing the checkout link.
            </p>
          ) : null}
          <SubscriptionSetupHelp webhookUrls={webhookUrls} provider={provider} />
        </>
      ) : null}
    </div>
  );
}
