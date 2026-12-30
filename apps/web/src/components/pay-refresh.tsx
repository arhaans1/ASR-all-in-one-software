"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Looks again every few seconds while a payment is being confirmed (for about a minute; then the buyer refreshes). */
export function PayRefresh() {
  const router = useRouter();
  useEffect(() => {
    let left = 10;
    const timer = setInterval(() => {
      if (left-- > 0) router.refresh();
      else clearInterval(timer);
    }, 6000);
    return () => clearInterval(timer);
  }, [router]);
  return <p className="mt-3 text-sm text-black/50">Checking with PayPal…</p>;
}
