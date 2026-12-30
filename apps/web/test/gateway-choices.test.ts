import { PAYMENT_PROVIDERS, PAYPAL_CURRENCIES, PROVIDER_KEYS } from "@asr/core";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { CollectWith, gatewayOptions, pickGateway } from "../src/app/s/[subAccountId]/payments/gateway-choices";

// "Collect with" on the product forms: which gateways are listed for a currency.
const all = (...connected: string[]) =>
  PROVIDER_KEYS.map((k) => ({ key: k, label: PAYMENT_PROVIDERS[k], connected: connected.includes(k), ...(k === "paypal" ? { currencies: PAYPAL_CURRENCIES } : {}) }));
const keys = (connected: string[], currency: string, recurring = false, own?: string) => gatewayOptions(all(...connected), { currency, recurring, own }).map((g) => g.key);

describe("Collect with", () => {
  it("lists PayPal for the currencies it takes, connected or not, and never for INR or AED", () => {
    for (const c of ["USD", "EUR", "GBP", "SGD", "AUD"]) {
      expect(keys([], c)).toEqual(["razorpay", "stripe", "paypal"]);
      expect(keys(["paypal"], c, true)).toEqual(["razorpay", "stripe", "paypal"]);
    }
    for (const c of ["INR", "AED"]) {
      expect(keys([], c)).toEqual(["razorpay", "stripe"]);
      expect(keys(["paypal"], c)).toEqual(["razorpay", "stripe"]);
      expect(keys(["paypal"], c, false, "paypal")).toEqual(["razorpay", "stripe"]);
    }
  });

  it("keeps the other gateways' rules", () => {
    expect(keys(["cashfree"], "INR")).toEqual(["razorpay", "stripe", "cashfree"]);
    expect(keys(["cashfree"], "INR", true)).toEqual(["razorpay", "stripe"]);
    expect(keys([], "INR", false, "payu")).toEqual(["razorpay", "stripe", "payu"]);
  });

  it("keeps the person's choice while it's listed, else a connected gateway", () => {
    const usd = gatewayOptions(all("paypal"), { currency: "USD", recurring: false });
    expect(pickGateway(usd, null, "razorpay")).toBe("paypal");
    expect(pickGateway(usd, "stripe", "razorpay")).toBe("stripe");
    const inr = gatewayOptions(all("stripe"), { currency: "INR", recurring: false });
    expect(pickGateway(inr, "paypal", "razorpay")).toBe("stripe");
    expect(pickGateway(gatewayOptions(all(), { currency: "INR", recurring: false }), null, "razorpay")).toBe("razorpay");
  });

  it("says when a gateway isn't connected, and why PayPal isn't listed for someone who uses it", () => {
    const render = (connected: string[], currency: string, chosen: string | null = null) => {
      const gateways = all(...connected);
      return renderToStaticMarkup(createElement(CollectWith, { gateways, options: gatewayOptions(gateways, { currency, recurring: false }), picked: "razorpay", chosen, currency, onPick: () => {} }));
    };
    expect(render([], "USD")).toContain("PayPal (not connected yet)");
    expect(render(["paypal"], "USD")).not.toContain("PayPal (not connected yet)");
    expect(render([], "INR")).not.toContain("PayPal");
    expect(render(["paypal"], "INR")).toContain("PayPal isn&#x27;t listed because it can&#x27;t take INR.");
  });
});
