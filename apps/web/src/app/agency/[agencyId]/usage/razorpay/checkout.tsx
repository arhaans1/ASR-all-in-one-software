"use client";

import { IntentLink as Link } from "@/components/intent-link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui";
import { openRazorpayCheckout, type RazorpayOptions } from "@/lib/razorpay-checkout";

export function RazorpayAgencyCheckout({ options, fallback, backHref }: { options: RazorpayOptions; fallback: string | null; backHref: string }) {
  const [state, setState] = useState<"opening" | "closed" | "failed">("opening");
  const opened = useRef(false);
  const open = useCallback(async () => {
    setState("opening");
    const ok = await openRazorpayCheckout(options, () => setState("closed"));
    if (!ok) setState("failed");
  }, [options]);
  useEffect(() => {
    if (opened.current) return;
    opened.current = true;
    void open();
  }, [open]);
  return (
    <div className="space-y-4 text-sm">
      {state === "failed" && <p className="text-red-600">Razorpay's checkout couldn't load.{fallback ? " You can pay on Razorpay's page instead." : " Please try again."}</p>}
      {state === "closed" && <p className="text-[var(--muted)]">Checkout closed. You haven't been charged.</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="button" onClick={() => void open()} disabled={state === "opening"}>
          {state === "opening" ? "Opening checkout…" : "Pay now"}
        </Button>
        {state === "failed" && fallback && (
          <a href={fallback} className="inline-flex items-center rounded-lg border px-3 py-2">
            Pay on Razorpay
          </a>
        )}
        <Link href={backHref} className="inline-flex items-center px-3 py-2 text-[var(--muted)]">
          Back
        </Link>
      </div>
    </div>
  );
}
