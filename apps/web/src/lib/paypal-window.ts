import type { CheckoutPopup } from "@asr/core";

type Actions = { restart?: () => void };
type Buttons = { render: (el: HTMLElement) => Promise<void>; close?: () => Promise<void> | void; isEligible?: () => boolean };
export type PayPalSdk = {
  FUNDING?: { PAYPAL: string };
  Buttons?: (o: {
    fundingSource?: string;
    style?: Record<string, unknown>;
    createOrder: () => string;
    onApprove: (data: unknown, actions: Actions) => Promise<void>;
    onCancel: () => void;
    onError: (error: unknown) => void;
  }) => Buttons;
};

/** What our server says after it asked PayPal to take the approved payment. Null: it couldn't be asked. */
export type CaptureResult = { paid: boolean; declined: boolean } | null;

export const paypalScript = (p: { clientId: string; currency: string }) =>
  `https://www.paypal.com/sdk/js?${new URLSearchParams({ "client-id": p.clientId, currency: p.currency, intent: "capture", commit: "true", components: "buttons" })}`;

/**
 * PayPal's checkout: a window of ours with the business, the amount and PayPal's button, which opens PayPal's own
 * pop-up. The order was made on our server, and only our server takes the money (`capture`), after checking the order,
 * amount and currency. "paid" also when PayPal still reviews it: the return page says which it is.
 */
export async function openPayPalWindow(
  p: Extract<CheckoutPopup, { gateway: "paypal" }>,
  sdk: PayPalSdk,
  capture: () => Promise<CaptureResult>,
  color?: string,
): Promise<{ kind: "paid" | "closed" | "failed" | "unavailable" }> {
  if (!sdk.Buttons) return { kind: "unavailable" };
  const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const el = (tag: string, css: string, attrs: Record<string, string> = {}, text?: string) => {
    const e = document.createElement(tag);
    e.style.cssText = css;
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
    if (text !== undefined) e.textContent = text;
    return e;
  };
  const back = el("div", "position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:16px;background:rgb(0 0 0/.55);overflow-y:auto;pointer-events:auto", {
    role: "dialog",
    "aria-modal": "true",
    "aria-label": `Pay ${p.brand.name} with PayPal`,
    "data-paypal-window": "",
  });
  const card = el("div", "width:100%;max-width:420px;background:#fff;color:#0b0b10;border-radius:16px;overflow:hidden;font-family:system-ui,sans-serif");
  const head = el("div", `display:flex;align-items:center;gap:10px;padding:12px 16px;border-top:4px solid ${p.brand.color ?? color ?? "#0b0b10"};border-bottom:1px solid rgb(0 0 0/.08)`);
  if (p.brand.logoUrl) head.append(el("img", "height:28px;max-width:120px;object-fit:contain", { src: p.brand.logoUrl, alt: "" }));
  const close = el("button", "width:44px;height:44px;border:0;border-radius:999px;background:transparent;color:inherit;font-size:22px;line-height:1;cursor:pointer", { type: "button", "aria-label": "Close payment" }, "×") as HTMLButtonElement;
  head.append(el("p", "margin:0;flex:1;min-width:0;font-weight:600;font-size:15px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap", {}, p.brand.name), close);
  const body = el("div", "padding:20px 16px 24px;text-align:center");
  const amount = new Intl.NumberFormat("en-US", { style: "currency", currency: p.currency }).format(p.amount / 100);
  const button = el("div", "margin-top:16px;min-height:48px");
  const note = el("p", "margin:12px 0 0;font-size:14px;color:#52525b", { role: "status", "aria-live": "polite" });
  body.append(el("p", "margin:0;font-size:28px;font-weight:700", { "data-paypal-amount": "" }, amount), button, note);
  card.append(head, body);
  back.append(card);

  return new Promise((resolve) => {
    let failed = false;
    let busy = false;
    let over = false;
    const overflow = document.documentElement.style.overflow;
    const end = (kind: "paid" | "closed" | "failed" | "unavailable") => {
      if (over) return;
      over = true;
      document.removeEventListener("keydown", onKey, true);
      try {
        void Promise.resolve(buttons.close?.()).catch(() => undefined);
      } catch {
        // PayPal's button was already gone.
      }
      back.remove();
      document.documentElement.style.overflow = overflow;
      before?.focus();
      resolve({ kind });
    };
    // While our server takes the payment the window stays: closing it then would look like nothing was paid.
    const leave = () => {
      if (!busy) end(failed ? "failed" : "closed");
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        leave();
      } else if (e.key === "Tab") {
        // Keeps the keyboard in the window (PayPal's button is a frame inside it).
        const stops = [close, ...button.querySelectorAll<HTMLElement>("iframe,button,[tabindex]")];
        const at = stops.indexOf(document.activeElement as HTMLElement);
        if (e.shiftKey ? at <= 0 : at === stops.length - 1) {
          e.preventDefault();
          stops[e.shiftKey ? stops.length - 1 : 0]!.focus();
        }
      }
    };
    const buttons = sdk.Buttons!({
      ...(sdk.FUNDING ? { fundingSource: sdk.FUNDING.PAYPAL } : {}),
      style: { layout: "vertical", shape: "rect", label: "pay", height: 48 },
      createOrder: () => p.orderRef,
      onApprove: async (_data, actions) => {
        busy = true;
        close.disabled = true;
        note.textContent = "Confirming your payment…";
        const r = await capture();
        busy = false;
        close.disabled = false;
        if (r?.declined && !r.paid) {
          failed = true;
          note.textContent = "PayPal declined that payment method. Pick another one in PayPal, or try again.";
          actions.restart?.();
          return;
        }
        // Paid, still being reviewed, or our server couldn't be asked: the return page asks PayPal and says which.
        end("paid");
      },
      onCancel: () => {
        note.textContent = "You closed PayPal before paying. You can try again.";
      },
      onError: () => {
        if (busy) return;
        failed = true;
        note.textContent = "PayPal had a problem. You can try again, or close this and use PayPal's page.";
      },
    });
    if (buttons.isEligible && !buttons.isEligible()) return end("unavailable");
    document.addEventListener("keydown", onKey, true);
    close.addEventListener("click", leave);
    document.documentElement.style.overflow = "hidden";
    document.body.append(back);
    close.focus();
    buttons.render(button).catch(() => end("unavailable"));
  });
}
