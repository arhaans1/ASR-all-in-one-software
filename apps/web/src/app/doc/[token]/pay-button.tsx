"use client";

import { PayNotice, usePay } from "@/components/use-pay";
import { payAction } from "./actions";

/** "Pay ₹X online": opens the payment window of the account's gateway for this document (or its payment page). */
export function PayButton({ token, label, colors }: { token: string; label: string; colors: { background: string; color: string } }) {
  const { start, busy, notice, setNotice } = usePay();
  const click = () =>
    start(async () => {
      const r = await payAction(token).catch(() => ({ ok: false as const, error: "Couldn't start the payment. Check your connection." }));
      if (r.ok) return r.started;
      setNotice({ text: r.error });
      return null;
    });
  return (
    <div className="space-y-2">
      <button type="button" onClick={() => void click()} disabled={busy} style={colors} className="w-full rounded-lg px-5 py-3 text-sm font-semibold disabled:opacity-60 sm:w-auto">
        {busy ? "Opening payment…" : label}
      </button>
      <PayNotice notice={notice} />
    </div>
  );
}
