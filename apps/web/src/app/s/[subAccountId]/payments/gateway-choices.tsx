"use client";

import { SelectField } from "@/components/ui";

/** `currencies`: the only ones the gateway takes (PayPal). It's then offered for those even before it's connected. */
export type GatewayChoice = { key: string; label: string; connected: boolean; currencies?: readonly string[] };

/** Subscriptions and instalments are Razorpay, Stripe and PayPal only. */
export const RECURRING_GATEWAYS = ["razorpay", "stripe", "paypal"];
/** Offered before they're connected, in any currency (connect later). */
const ALWAYS = ["razorpay", "stripe"];

/**
 * The gateways a product can be collected with: Razorpay and Stripe always, PayPal whenever it takes the currency (and
 * never otherwise), the others once connected, and the product's own (`own`).
 */
export function gatewayOptions(gateways: GatewayChoice[], { currency, recurring, own }: { currency: string; recurring: boolean; own?: string }) {
  return gateways.filter(
    (g) => (g.currencies ? g.currencies.includes(currency) : g.connected || ALWAYS.includes(g.key) || g.key === own) && (!recurring || RECURRING_GATEWAYS.includes(g.key) || g.key === own),
  );
}

/** The gateway shown as picked: the person's choice while it's offered, else a connected one. */
export function pickGateway(options: GatewayChoice[], chosen: string | null, fallback: string) {
  if (chosen && options.some((g) => g.key === chosen)) return chosen;
  return (options.find((g) => g.key === fallback && g.connected) ?? options.find((g) => g.connected) ?? options.find((g) => g.key === fallback) ?? options[0])?.key ?? "razorpay";
}

/** "Collect with", and why a gateway they use isn't in the list for this currency. */
export function CollectWith({ gateways, options, picked, chosen, currency, onPick }: { gateways: GatewayChoice[]; options: GatewayChoice[]; picked: string; chosen: string | null; currency: string; onPick: (key: string) => void }) {
  const left = gateways.find((g) => g.currencies && !g.currencies.includes(currency) && (g.connected || g.key === chosen));
  return (
    <>
      <SelectField label="Collect with" name="provider" value={picked} onChange={(e) => onPick(e.target.value)}>
        {options.map((g) => (
          <option key={g.key} value={g.key}>
            {g.label}
            {g.connected ? "" : " (not connected yet)"}
          </option>
        ))}
      </SelectField>
      {left ? (
        <p data-gateway-currency-note className="-mt-2 text-xs text-muted">
          {left.label} isn&apos;t listed because it can&apos;t take {currency}. It takes {left.currencies!.join(", ")}.
        </p>
      ) : null}
    </>
  );
}
