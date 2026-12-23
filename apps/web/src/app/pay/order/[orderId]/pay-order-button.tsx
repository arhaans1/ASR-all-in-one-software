"use client";

import { Loader2, Lock } from "lucide-react";
import { useEffect, useRef } from "react";
import { PayNotice, usePay } from "@/components/use-pay";
import type { StartedPayment } from "@/lib/checkout-popup";

/** Opens the payment window once by itself, then on tap. PayU takes a payment once, so a second try reloads the page's order. */
export function PayOrderButton({ started, label, color }: { started: StartedPayment; label: string; color: string }) {
  const { start, busy, notice } = usePay(color);
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !started.popup) return;
    opened.current = true;
    void start(async () => started);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="mt-6 space-y-3">
      <button type="button" disabled={busy} onClick={() => void start(async () => started)} style={{ backgroundColor: color }} className="inline-flex w-full items-center justify-center gap-2 rounded-full px-6 py-3 font-semibold text-white disabled:opacity-60">
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Lock className="size-4" />} {label}
      </button>
      <PayNotice notice={notice} />
    </div>
  );
}
