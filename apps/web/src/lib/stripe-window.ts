import type { CheckoutPopup } from "@asr/core";

type Embedded = { mount: (el: HTMLElement) => void; destroy: () => void };
type StripeJs = {
  initEmbeddedCheckout?: (o: { clientSecret: string }) => Promise<Embedded>;
  /** The same in Stripe.js versions from 2026 on. */
  createEmbeddedCheckoutPage?: (o: { clientSecret: string }) => Promise<Embedded>;
};

/**
 * Stripe's Embedded Checkout in a window of ours (Stripe has no pop-up of its own): the business's logo and name on top,
 * Stripe's form below. Once paid, Stripe sends the page to the return URL itself, so this only ends when it's closed.
 * Not a native <dialog>: Stripe adds its bank check (3-D Secure) to the page, which a dialog's top layer would cover.
 */
export async function openStripeWindow(p: Extract<CheckoutPopup, { gateway: "stripe" }>, color?: string): Promise<{ kind: "closed" | "unavailable" }> {
  const make = (window as { Stripe?: (key: string) => StripeJs }).Stripe;
  if (!make) return { kind: "unavailable" };
  const stripe = make(p.publishableKey);
  const start = stripe.createEmbeddedCheckoutPage ?? stripe.initEmbeddedCheckout;
  if (!start) return { kind: "unavailable" };
  const checkout = await start.call(stripe, { clientSecret: p.clientSecret });

  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const el = (tag: string, css: string, attrs: Record<string, string> = {}) => {
    const e = document.createElement(tag);
    e.style.cssText = css;
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    return e;
  };
  const back = el("div", "position:fixed;inset:0;z-index:2147483000;background:rgb(0 0 0/.55);overflow-y:auto;overscroll-behavior:contain;-webkit-overflow-scrolling:touch;pointer-events:auto", {
    role: "dialog",
    "aria-modal": "true",
    "aria-label": `Pay ${p.brand.name}`,
    "data-stripe-window": "",
  });
  const card = el("div", "position:relative;margin:max(16px,env(safe-area-inset-top)) auto 24px;width:calc(100% - 24px);max-width:560px;background:#fff;color:#0b0b10;border-radius:16px;overflow:hidden;font-family:system-ui,sans-serif");
  const head = el("div", `display:flex;align-items:center;gap:10px;padding:12px 16px;border-top:4px solid ${p.brand.color ?? color ?? "#0b0b10"};border-bottom:1px solid rgb(0 0 0/.08)`);
  if (p.brand.logoUrl) head.append(el("img", "height:28px;max-width:120px;object-fit:contain", { src: p.brand.logoUrl, alt: "" }));
  const name = el("p", "margin:0;flex:1;min-width:0;font-weight:600;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap");
  name.textContent = p.brand.name;
  const close = el("button", "width:40px;height:40px;border:0;border-radius:999px;background:transparent;color:inherit;font-size:22px;line-height:1;cursor:pointer", { type: "button", "aria-label": "Close payment" });
  close.textContent = "×";
  const body = el("div", "min-height:320px;padding:8px 0");
  head.append(name, close);
  card.append(head, body);
  back.append(card);
  const overflow = document.documentElement.style.overflow;
  document.documentElement.style.overflow = "hidden";
  document.body.append(back);
  checkout.mount(body);
  close.focus();

  return new Promise((resolve) => {
    const end = () => {
      document.removeEventListener("keydown", onKey, true);
      checkout.destroy();
      back.remove();
      document.documentElement.style.overflow = overflow;
      before?.focus();
      resolve({ kind: "closed" });
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      end();
    };
    document.addEventListener("keydown", onKey, true);
    close.addEventListener("click", end);
  });
}
