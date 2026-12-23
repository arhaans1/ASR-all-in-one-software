"use client";

import { useEffect, useState } from "react";
import { GATEWAY_NAMES, pay, payMessage, paymentPageHref, type StartedPayment } from "@/lib/checkout-popup";

export type PayNoticeState = { text: string; page?: { href: string; name: string } } | null;

/**
 * A pay button's state: starts the payment, opens the gateway's window, and says what happened when the buyer is back
 * on the page. `busy` stays on while the browser is leaving for the next page.
 */
export function usePay(color?: string) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<PayNoticeState>(null);
  // Back from a payment page with the browser's Back button, which can bring the page back as it was: usable again.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => {
      if (e.persisted) setBusy(false);
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);

  /** `make` starts the payment; null: it couldn't (after saying why), "opened": it opened its own window and ends `busy`. */
  const start = async (make: () => Promise<StartedPayment | "opened" | null>) => {
    setBusy(true);
    setNotice(null);
    const p = await make();
    if (p === "opened") return;
    if (!p) return setBusy(false);
    const outcome = await pay(p, { color });
    if (outcome === "leaving") return;
    setBusy(false);
    setNotice({ text: payMessage(outcome), page: p.popup ? { href: paymentPageHref(p), name: GATEWAY_NAMES[p.popup.gateway] } : undefined });
  };
  return { start, busy, setBusy, notice, setNotice };
}

export function PayNotice({ notice }: { notice: PayNoticeState }) {
  if (!notice) return null;
  return (
    <div role="alert" data-pay-notice="" className="space-y-1 text-sm">
      <p className="text-red-600">{notice.text}</p>
      {notice.page ? (
        <p>
          <a href={notice.page.href} className="font-medium underline underline-offset-2 opacity-80">
            Window not working? Pay on {notice.page.name}&apos;s page
          </a>
        </p>
      ) : null}
    </div>
  );
}
