import type { CheckoutPopup } from "@asr/core";
import { forgetDetails } from "./checkout-details";
import { openPayPalWindow, paypalScript, type CaptureResult, type PayPalSdk } from "./paypal-window";
import { openStripeWindow } from "./stripe-window";

/**
 * Opens a one-time payment's own window on top of our page (docs/PAYMENTS.md "Checkout pop-ups"): Razorpay Standard
 * Checkout, Stripe Embedded Checkout, Cashfree's modal, PayU Bolt, Instamojo's or PayPal's. What the window says is only a hint:
 * the server asks the gateway before anything counts as paid. When a window can't open (its script is blocked or fails,
 * or the gateway refuses), the buyer goes on to the gateway's payment page (`url`) by itself.
 */

/** What /api/pay, bookings, offers and documents answer. Without `popup`: only a page to go to. */
export type StartedPayment = { orderId?: string; url: string; popup?: CheckoutPopup | null; returnUrl?: string; pageUrl?: string };
export type GatewayName = CheckoutPopup["gateway"];
export type PayOutcome = "leaving" | "closed" | "failed";
type WindowResult = { kind: "paid"; params?: Record<string, string> } | { kind: "closed" | "failed" | "unavailable" | "leaving" };

export const GATEWAY_NAMES: Record<GatewayName, string> = { razorpay: "Razorpay", stripe: "Stripe", cashfree: "Cashfree", payu: "PayU", instamojo: "Instamojo", paypal: "PayPal" };

/** Told to our own pop-ups (page/popup-dialog.tsx), which let go of the keyboard and clicks while a gateway's window is open. */
export const GATEWAY_WINDOW_EVENT = "asr:gateway-window";
const tell = (open: boolean) => window.dispatchEvent(new CustomEvent(GATEWAY_WINDOW_EVENT, { detail: { open } }));

const SCRIPTS = {
  razorpay: "https://checkout.razorpay.com/v1/checkout.js",
  stripe: "https://js.stripe.com/v3/",
  cashfree: "https://sdk.cashfree.com/js/v3/cashfree.js",
  payuTest: "https://jssdk-uat.payu.in/bolt/bolt.min.js",
  payuLive: "https://jssdk.payu.in/bolt/bolt.min.js",
  instamojo: "https://js.instamojo.com/v1/checkout.js",
} as const;
const SCRIPT_TIMEOUT_MS = 10_000;
const loading = new Map<string, Promise<boolean>>();

/** Loads a gateway's script once. False when it's blocked, fails or takes too long (a later try starts again). */
function loadScript(src: string): Promise<boolean> {
  const had = loading.get(src);
  if (had) return had;
  const p = new Promise<boolean>((resolve) => {
    const s = document.createElement("script");
    const end = (ok: boolean) => {
      clearTimeout(timer);
      if (!ok) {
        loading.delete(src);
        s.remove();
      }
      resolve(ok);
    };
    const timer = setTimeout(() => end(false), SCRIPT_TIMEOUT_MS);
    s.src = src;
    s.async = true;
    s.onload = () => end(true);
    s.onerror = () => end(false);
    document.head.appendChild(s);
  });
  loading.set(src, p);
  return p;
}

/** Starts loading a gateway's script while the buyer fills in the form, so its window opens at once. */
export function warmGateway(gateway: string | undefined) {
  if (gateway === "razorpay" || gateway === "cashfree" || gateway === "instamojo") void loadScript(SCRIPTS[gateway]);
}

/** Apps' own browsers, where Razorpay asks to be sent back by a redirect instead of a callback in the page. */
export const isInAppBrowser = (ua: string) => /Instagram|FBAN|FBAV|FB_IAB|FBIOS|Messenger|MicroMessenger|LinkedInApp|Snapchat|Pinterest|Twitter|\bLine\/|; wv\)/i.test(ua);

/** The page the buyer is on, to come back to after a failed payment elsewhere (without an earlier failure's mark). */
function thisPage() {
  const u = new URL(window.location.href);
  u.searchParams.delete(PAY_FAILED_PARAM);
  u.hash = "";
  return u.toString();
}
/** Added to the checkout's address when a payment made elsewhere (a redirect) didn't go through. */
export const PAY_FAILED_PARAM = "asr_pay";

function withParams(url: string, params: Record<string, string>) {
  const u = new URL(url, window.location.href);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v);
  return u.toString();
}

// ── The windows ─────────────────────────────────────────────────────────────────────

type Win = Window & {
  Razorpay?: new (o: Record<string, unknown>) => { open: () => void; on: (e: string, fn: () => void) => void };
  Cashfree?: (o: { mode: string }) => { checkout: (o: Record<string, unknown>) => Promise<{ error?: { message?: string }; redirect?: boolean; paymentDetails?: unknown } | undefined> };
  bolt?: { launch: (data: Record<string, string>, handlers: { responseHandler: (b: { response?: { txnStatus?: string } }) => void; catchException: (b: unknown) => void }) => void };
  Instamojo?: { configure: (o: Record<string, unknown>) => void; open: (url: string) => void; close?: () => void };
};

async function razorpayWindow(p: Extract<CheckoutPopup, { gateway: "razorpay" }>, color?: string): Promise<WindowResult> {
  const w = window as Win;
  if (!w.Razorpay && !(await loadScript(SCRIPTS.razorpay))) return { kind: "unavailable" };
  const Razorpay = w.Razorpay;
  if (!Razorpay) return { kind: "unavailable" };
  const { callback_url, ...options } = p.options;
  return new Promise((resolve) => {
    let failed = false;
    const rzp = new Razorpay({
      ...options,
      ...(options.theme || !color ? {} : { theme: { color } }),
      ...(isInAppBrowser(navigator.userAgent)
        ? { redirect: true, callback_url: withParams(callback_url, { page: thisPage() }) }
        : { handler: (r: Record<string, string>) => resolve({ kind: "paid", params: Object.fromEntries(["razorpay_payment_id", "razorpay_order_id", "razorpay_signature"].map((k) => [k, String(r?.[k] ?? "")])) }) }),
      modal: { escape: true, backdropclose: false, ondismiss: () => resolve({ kind: failed ? "failed" : "closed" }) },
    });
    // Razorpay offers another try in its own window; this only words what we say if the buyer closes it.
    rzp.on("payment.failed", () => (failed = true));
    rzp.open();
  });
}

async function cashfreeWindow(p: Extract<CheckoutPopup, { gateway: "cashfree" }>): Promise<WindowResult> {
  const w = window as Win;
  if (!w.Cashfree && !(await loadScript(SCRIPTS.cashfree))) return { kind: "unavailable" };
  if (!w.Cashfree) return { kind: "unavailable" };
  const r = await w.Cashfree({ mode: p.mode }).checkout({ paymentSessionId: p.sessionId, redirectTarget: "_modal" });
  if (r?.redirect) return { kind: "leaving" };
  if (r?.paymentDetails) return { kind: "paid" };
  return { kind: /clos|cancel|abort|drop/i.test(r?.error?.message ?? "closed") ? "closed" : "failed" };
}

async function payuWindow(p: Extract<CheckoutPopup, { gateway: "payu" }>): Promise<WindowResult> {
  const w = window as Win;
  if (!w.bolt && !(await loadScript(p.mode === "test" ? SCRIPTS.payuTest : SCRIPTS.payuLive))) return { kind: "unavailable" };
  const bolt = w.bolt;
  if (!bolt) return { kind: "unavailable" };
  return new Promise((resolve) => {
    bolt.launch(p.fields, {
      responseHandler: (b) => {
        const s = String(b?.response?.txnStatus ?? "").toUpperCase();
        resolve({ kind: s === "SUCCESS" ? "paid" : s === "CANCEL" || s === "CANCELLED" ? "closed" : "failed" });
      },
      catchException: () => resolve({ kind: "unavailable" }),
    });
  });
}

async function instamojoWindow(p: Extract<CheckoutPopup, { gateway: "instamojo" }>): Promise<WindowResult> {
  const w = window as Win;
  if (!w.Instamojo && !(await loadScript(SCRIPTS.instamojo))) return { kind: "unavailable" };
  const Instamojo = w.Instamojo;
  if (!Instamojo) return { kind: "unavailable" };
  return new Promise((resolve) => {
    Instamojo.configure({
      handlers: {
        onSuccess: () => resolve({ kind: "paid" }),
        onFailure: () => {
          resolve({ kind: "failed" });
          Instamojo.close?.();
        },
        onClose: () => resolve({ kind: "closed" }),
      },
    });
    Instamojo.open(p.url);
  });
}

/** Phones, where PayPal's pop-up is a new tab the buyer can lose: they pay on PayPal's page instead. */
const isPhone = (ua: string) => /Android|iPhone|iPad|iPod|Mobile/i.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);

async function paypalWindow(p: Extract<CheckoutPopup, { gateway: "paypal" }>, orderId: string, color?: string): Promise<WindowResult> {
  if (isPhone(navigator.userAgent) || isInAppBrowser(navigator.userAgent)) return { kind: "unavailable" };
  // PayPal's script is made for one client id and currency.
  const src = paypalScript(p);
  const w = window as { paypal?: PayPalSdk };
  if (paypalLoaded !== src || !w.paypal) {
    if (paypalLoaded && paypalLoaded !== src) delete w.paypal;
    loading.delete(src);
    if (!(await loadScript(src))) return { kind: "unavailable" };
    paypalLoaded = src;
  }
  if (!w.paypal) return { kind: "unavailable" };
  return openPayPalWindow(p, w.paypal, () => askServer(orderId), color);
}
let paypalLoaded: string | null = null;

async function openWindow(p: CheckoutPopup, orderId: string, color?: string): Promise<WindowResult> {
  try {
    if (p.gateway === "razorpay") return await razorpayWindow(p, color);
    if (p.gateway === "cashfree") return await cashfreeWindow(p);
    if (p.gateway === "payu") return await payuWindow(p);
    if (p.gateway === "instamojo") return await instamojoWindow(p);
    if (p.gateway === "paypal") return await paypalWindow(p, orderId, color);
    if (!(window as { Stripe?: unknown }).Stripe && !(await loadScript(SCRIPTS.stripe))) return { kind: "unavailable" };
    return await openStripeWindow(p, color);
  } catch {
    return { kind: "unavailable" };
  }
}

// ── Paying ──────────────────────────────────────────────────────────────────────────

/** The payment page, remembering where to come back to if it's cancelled. */
export const paymentPageHref = (p: StartedPayment) => (p.popup && p.url.includes("/api/pay/fallback/") ? withParams(p.url, { page: thisPage() }) : p.url);

/** Whether the same payment can be opened again after its window was closed. */
export const canReopen = (p: StartedPayment) => !!p.popup;

/**
 * PayU takes a transaction id once, and PayPal's orders lapse after a few hours: another try asks the server for the
 * order's payment again (a new id if needed).
 */
const opened = new WeakSet<StartedPayment>();
async function forThisTry(p: StartedPayment): Promise<StartedPayment> {
  if (p.popup?.gateway !== "payu" && p.popup?.gateway !== "paypal") return p;
  if (!opened.has(p)) {
    opened.add(p);
    return p;
  }
  try {
    const res = await fetch(`/api/pay/again/${p.orderId}`, { method: "POST" });
    const popup = res.ok ? ((await res.json()) as { popup?: CheckoutPopup | null }).popup : null;
    return popup ? { ...p, popup } : p;
  } catch {
    return p;
  }
}

/** In a frame on another page: a payment needs the whole window (UPI apps and bank pages don't open from frames). */
function leaveFrame(p: StartedPayment): boolean {
  if (window.top === window || !p.pageUrl) return false;
  try {
    window.top!.location.href = p.pageUrl;
    // Some sites block that without an error: the payment page opens in the frame instead.
    setTimeout(() => (window.location.href = p.url), 3000);
  } catch {
    window.location.href = p.url;
  }
  return true;
}

/** Has our server ask the gateway about the order (and, for PayPal, take a payment the buyer approved). */
async function askServer(orderId: string): Promise<CaptureResult> {
  try {
    const res = await fetch(`/api/pay/status/${orderId}`, { method: "POST" });
    if (!res.ok) return null;
    const r = (await res.json()) as { paid?: boolean; declined?: boolean };
    return { paid: r.paid === true, declined: r.declined === true };
  } catch {
    return null;
  }
}

/** Whether the gateway says the order was paid after all (paid in a UPI app, then the window was closed). */
const wasPaid = async (orderId: string) => (await askServer(orderId))?.paid === true;

/**
 * Takes a started payment to its end: "leaving" when the browser is on its way to another page (paid, or the payment page),
 * "closed" or "failed" when the buyer is back on this one and can try again.
 */
export async function pay(started: StartedPayment, opts: { color?: string } = {}): Promise<PayOutcome> {
  if (!started.popup || !started.orderId || !started.returnUrl) {
    window.location.href = started.url;
    return "leaving";
  }
  if (leaveFrame(started)) return "leaving";
  const p = await forThisTry(started);
  tell(true);
  let r: WindowResult;
  try {
    r = await openWindow(p.popup!, p.orderId!, opts.color);
  } finally {
    tell(false);
  }
  if (r.kind === "leaving") return "leaving";
  if (r.kind === "unavailable") {
    window.location.href = paymentPageHref(p);
    return "leaving";
  }
  if (r.kind === "paid") {
    forgetDetails();
    window.location.href = withParams(p.returnUrl!, r.params ?? {});
    return "leaving";
  }
  if (await wasPaid(p.orderId!)) {
    forgetDetails();
    window.location.href = p.returnUrl!;
    return "leaving";
  }
  return r.kind;
}

/** What to tell the buyer who is back on our page. */
export const payMessage = (outcome: PayOutcome) =>
  outcome === "failed" ? "The payment didn't go through. You can try again." : "You closed the payment window before paying. Your details are still here, so you can try again.";
