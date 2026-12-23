"use client";

import type { FormEvent } from "react";
import { PayNotice, usePay } from "@/components/use-pay";
import type { StartedPayment } from "@/lib/checkout-popup";

/** "Yes" (posts once; a second tap can't charge twice anyway) and "No thanks". Without scripts it's a plain form post. */
export function OfferButtons({ acceptUrl, declineUrl, yesLabel, color }: { acceptUrl: string; declineUrl: string; yesLabel: string; color: string }) {
  const { start, busy, notice, setNotice } = usePay(color);
  const accept = (e: FormEvent) => {
    e.preventDefault();
    // Asked again after a closed window: the server opens the same unpaid order again.
    void start(async () => {
      try {
        const res = await fetch(acceptUrl, { method: "POST", headers: { accept: "application/json" } });
        const body = (await res.json()) as StartedPayment & { error?: string };
        if (res.ok && body.url) return body;
        setNotice({ text: body.error ?? "Something went wrong. Please try again." });
      } catch {
        setNotice({ text: "Couldn't start the payment. Check your connection." });
      }
      return null;
    });
  };
  return (
    <form method="post" action={acceptUrl} onSubmit={accept} className="mt-6 space-y-3">
      <button
        type="submit"
        disabled={busy}
        style={{ backgroundColor: color }}
        className="w-full rounded-2xl px-5 py-4 text-lg font-bold text-white shadow-sm transition hover:opacity-90 disabled:opacity-60"
      >
        {busy ? "One moment…" : yesLabel}
      </button>
      <PayNotice notice={notice} />
      <a href={declineUrl} className="block text-center text-sm text-black/50 underline hover:text-black/70">
        No thanks, I&apos;ll skip this
      </a>
    </form>
  );
}
