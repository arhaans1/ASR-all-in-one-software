import type { CheckoutPopup } from "@asr/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { detailsToRestore, saveDetails } from "@/lib/checkout-details";
import { isInAppBrowser, pay, payMessage, paymentPageHref, type StartedPayment } from "@/lib/checkout-popup";
import { GATEWAY_SETUP } from "@/app/s/[subAccountId]/payments/gateway-setup";

// The browser's side of the checkout pop-ups (docs/PAYMENTS.md "Checkout pop-ups"), with a made-up window and fake scripts.
const APP = "https://pay.clinic.example";
const ORDER = "0b0b0b0b-0000-4000-8000-000000000001";
const razorpay: CheckoutPopup = {
  gateway: "razorpay",
  options: { key: "rzp_test_1", order_id: "order_1", amount: 49900, currency: "INR", name: "Yoga Studio", description: "Course", prefill: { name: "Asha", email: "a@b.test", contact: "+919876543210" }, notes: {}, retry: { enabled: true }, callback_url: `${APP}/api/pay/razorpay/order/${ORDER}` } as never,
};
const started = (popup: CheckoutPopup): StartedPayment => ({ orderId: ORDER, url: `${APP}/api/pay/fallback/${ORDER}`, popup, returnUrl: `${APP}/pay/return?order=${ORDER}`, pageUrl: `${APP}/pay/order/${ORDER}` });

type Fake = Record<string, unknown> & { location: { href: string } };
let win: Fake;
let scripts: string[];
/** What the page's <script> tags do: load (and set what the real script sets) or fail. */
let onScript: (src: string) => boolean;
let paidLater = false;

beforeEach(() => {
  scripts = [];
  paidLater = false;
  onScript = () => false;
  win = { location: { href: `${APP}/offer?utm_source=ig&asr_pay=failed#order` }, dispatchEvent: () => true };
  win.top = win;
  vi.stubGlobal("window", win);
  vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile Safari/537.36" });
  vi.stubGlobal("document", {
    createElement: () => ({ remove() {} }),
    head: {
      appendChild(s: { src: string; onload: () => void; onerror: () => void }) {
        scripts.push(s.src);
        queueMicrotask(() => (onScript(s.src) ? s.onload() : s.onerror()));
      },
    },
  });
  vi.stubGlobal("fetch", async (url: string) => (url.startsWith("/api/pay/status/") ? Response.json({ paid: paidLater }) : new Response(null, { status: 404 })));
});
afterEach(() => vi.unstubAllGlobals());

type RzpOptions = { handler?: (r: Record<string, string>) => void; redirect?: boolean; callback_url?: string; modal: { ondismiss: () => void } };
function fakeRazorpay(act: (o: RzpOptions, failed: () => void) => void) {
  const load = () => {
    win.Razorpay = function (this: Record<string, unknown>, o: RzpOptions) {
      let failed = () => {};
      this.on = (_: string, fn: () => void) => (failed = fn);
      this.open = () => act(o, () => failed());
    };
    return true;
  };
  // The page loads the script once: after the first test it's there already.
  if (scriptLoaded) load();
  onScript = () => (scriptLoaded = load());
}
let scriptLoaded = false;

describe("paying in a gateway's window", () => {
  it("a blocked or broken script goes to the payment page by itself, remembering the page", async () => {
    for (const p of [razorpay, { gateway: "cashfree", mode: "production", sessionId: "s" }, { gateway: "payu", mode: "live", fields: {} }, { gateway: "instamojo", url: "https://instamojo.com/@x/1" }, { gateway: "stripe", publishableKey: "pk_live_1", clientSecret: "cs", brand: { name: "Y" } }] as CheckoutPopup[]) {
      win.location.href = `${APP}/offer?utm_source=ig&asr_pay=failed#order`;
      expect(await pay(started(p))).toBe("leaving");
      const to = new URL(win.location.href);
      expect(to.pathname).toBe(`/api/pay/fallback/${ORDER}`);
      expect(to.searchParams.get("page")).toBe(`${APP}/offer?utm_source=ig`);
    }
    expect(scripts.map((s) => new URL(s).host)).toEqual(["checkout.razorpay.com", "sdk.cashfree.com", "jssdk.payu.in", "js.instamojo.com", "js.stripe.com"]);
  });

  it("paid: on to the return page with the signed answer; no redirect option in ordinary browsers", async () => {
    let seen: RzpOptions | null = null;
    fakeRazorpay((o) => {
      seen = o;
      o.handler!({ razorpay_payment_id: "pay_1", razorpay_order_id: "order_1", razorpay_signature: "sig" });
    });
    expect(await pay(started(razorpay))).toBe("leaving");
    expect(win.location.href).toBe(`${APP}/pay/return?order=${ORDER}&razorpay_payment_id=pay_1&razorpay_order_id=order_1&razorpay_signature=sig`);
    expect(seen!.redirect).toBeUndefined();
  });

  it("closed or failed: stays on the page, unless the payment went through after all", async () => {
    const here = win.location.href;
    fakeRazorpay((o) => o.modal.ondismiss());
    expect(await pay(started(razorpay))).toBe("closed");
    fakeRazorpay((o, failed) => (failed(), o.modal.ondismiss()));
    expect(await pay(started(razorpay))).toBe("failed");
    expect(win.location.href).toBe(here);
    paidLater = true;
    expect(await pay(started(razorpay))).toBe("leaving");
    expect(win.location.href).toBe(`${APP}/pay/return?order=${ORDER}`);
  });

  it("in Instagram's and Facebook's browsers Razorpay sends the page back by itself", async () => {
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile/15E148 Instagram 350.0" });
    let seen: RzpOptions | null = null;
    fakeRazorpay((o) => ((seen = o), o.modal.ondismiss()));
    await pay(started(razorpay));
    expect(seen).toMatchObject({ redirect: true });
    expect(seen!.handler).toBeUndefined();
    const back = new URL(seen!.callback_url!);
    expect(back.pathname).toBe(`/api/pay/razorpay/order/${ORDER}`);
    expect(back.searchParams.get("page")).toBe(`${APP}/offer?utm_source=ig`);
  });

  it("in a frame on another page, the whole window goes to the payment's own page", async () => {
    const top = { location: { href: "https://blog.example/" } };
    win.top = top;
    expect(await pay(started(razorpay))).toBe("leaving");
    expect(top.location.href).toBe(`${APP}/pay/order/${ORDER}`);
    expect(scripts).toEqual([]);
  });

  it("PayPal: the page's button on a computer; phones and apps' browsers go straight to PayPal's page", async () => {
    const paypal: CheckoutPopup = { gateway: "paypal", clientId: "AYclient", orderRef: "PPORDER1", currency: "USD", amount: 4999, brand: { name: "Yoga Studio" } };
    const agents = ["Mozilla/5.0 (Linux; Android 15) Chrome/140 Mobile Safari/537.36", "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) Mobile/15E148 Instagram 350.0", "Mozilla/5.0 (iPhone) [FBAN/FBIOS;FBAV/480]"];
    for (const userAgent of agents) {
      win.location.href = `${APP}/offer`;
      vi.stubGlobal("navigator", { userAgent, maxTouchPoints: 5 });
      expect(await pay(started(paypal))).toBe("leaving");
      expect(new URL(win.location.href).pathname).toBe(`/api/pay/fallback/${ORDER}`);
    }
    expect(scripts).toEqual([]);
    // A computer loads PayPal's script for this client id and currency; blocked, it goes to PayPal's page too.
    win.location.href = `${APP}/offer`;
    vi.stubGlobal("navigator", { userAgent: "Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537.36", maxTouchPoints: 0 });
    expect(await pay(started(paypal))).toBe("leaving");
    expect(new URL(win.location.href).pathname).toBe(`/api/pay/fallback/${ORDER}`);
    const src = new URL(scripts[0]!);
    expect(src.host).toBe("www.paypal.com");
    expect(Object.fromEntries(src.searchParams)).toMatchObject({ "client-id": "AYclient", currency: "USD", intent: "capture" });
  });

  it("without a window (an older answer): straight to the page, as before", async () => {
    expect(await pay({ url: "https://rzp.io/i/x" })).toBe("leaving");
    expect(win.location.href).toBe("https://rzp.io/i/x");
    expect(paymentPageHref({ url: "https://rzp.io/i/x" })).toBe("https://rzp.io/i/x");
    expect(payMessage("closed")).toContain("details are still here");
  });

  it("knows apps' own browsers", () => {
    for (const ua of ["... Instagram 350.0.0", "... [FBAN/FBIOS;FBAV/480]", "Mozilla/5.0 (Linux; Android 15; Pixel; wv) Chrome/140"]) expect(isInAppBrowser(ua)).toBe(true);
    for (const ua of ["Mozilla/5.0 (iPhone) Version/18.0 Safari/604.1", "Mozilla/5.0 (Windows NT 10.0) Chrome/140 Safari/537.36"]) expect(isInAppBrowser(ua)).toBe(false);
  });
});

it("every gateway's settings say how it opens and what to change there", () => {
  for (const g of Object.values(GATEWAY_SETUP)) expect(g.popup.how.length).toBeGreaterThan(20);
  const razorpaySteps = JSON.stringify(GATEWAY_SETUP.razorpay);
  for (const event of ["order.paid", "payment.captured", "payment_link.paid"]) expect(razorpaySteps).toContain(event);
  expect(JSON.stringify(GATEWAY_SETUP.stripe)).toMatch(/publishable/i);
});

describe("what the buyer typed", () => {
  const typed = { from: "", name: "Asha", email: "a@b.test", phone: "98765 43210", bump: true, coupon: "TEN", quantity: 2 };
  it("comes back after a payment that didn't go through, never after one that did", async () => {
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", new Proxy({ getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) }, { ownKeys: () => [...kept.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) }));
    vi.stubGlobal("window", { location: { origin: APP } });
    let paid = false;
    vi.stubGlobal("fetch", async () => Response.json({ paid }));
    saveDetails("p1", { ...typed, orderId: ORDER });
    expect(await detailsToRestore("p1", "")).toMatchObject(typed);
    expect(await detailsToRestore("p1", "another-form")).toBeNull();
    expect(await detailsToRestore("p2", "")).toBeNull();
    paid = true;
    expect(await detailsToRestore("p1", "")).toBeNull();
    expect(kept.size).toBe(0);
  });
});
