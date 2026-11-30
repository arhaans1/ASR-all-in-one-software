"use client";

import { Loader2, Lock } from "lucide-react";
import { useState, type FormEvent } from "react";

const inputCls = "mt-1.5 w-full rounded-xl border border-black/15 bg-white px-3.5 py-2.5 text-[15px] outline-none focus:border-[var(--cp)] focus:ring-2 focus:ring-[var(--cp)]/25";

export function CheckoutForm({ productId, priceLabel, color }: { productId: string; priceLabel: string; color: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/pay/${productId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: fd.get("name"), email: fd.get("email"), phone: fd.get("phone") }),
      });
      const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
      if (res.ok && body.url) {
        window.location.href = body.url;
        return;
      }
      setError(body.error ?? "Couldn't start the payment. Please try again.");
    } catch {
      setError("Couldn't start the payment. Check your connection.");
    }
    setBusy(false);
  };
  return (
    <form onSubmit={submit} className="space-y-4" style={{ "--cp": color } as React.CSSProperties}>
      <label className="block text-sm font-medium">Your name<input name="name" required autoComplete="name" className={inputCls} /></label>
      <label className="block text-sm font-medium">Email<input name="email" type="email" required autoComplete="email" className={inputCls} /></label>
      <label className="block text-sm font-medium">Phone<input name="phone" type="tel" autoComplete="tel" className={inputCls} /></label>
      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
      <button type="submit" disabled={busy} className="inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 font-semibold text-white disabled:opacity-60" style={{ backgroundColor: color }}>
        {busy ? <Loader2 className="size-4 animate-spin" /> : <Lock className="size-4" />} Pay {priceLabel}
      </button>
    </form>
  );
}
