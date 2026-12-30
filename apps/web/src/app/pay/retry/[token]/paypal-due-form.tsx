"use client";

import { useActionState } from "react";
import type { ActionState } from "@/lib/actions";

/** Pays a failed PayPal renewal: PayPal charges the payment method in the buyer's PayPal account. */
export function PayPalDueForm({ action }: { action: (state: ActionState) => Promise<ActionState> }) {
  const [state, submit, busy] = useActionState(action, {} as ActionState);
  if (state?.message) return <p role="status" className="mt-6 text-[15px]">{state.message}</p>;
  return (
    <form action={submit} className="mt-6 space-y-3">
      <p className="text-sm text-black/60">PayPal charges the payment method in your PayPal account.</p>
      <button type="submit" disabled={busy} className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-[#0b0b10] px-6 text-sm font-semibold text-white disabled:opacity-60">
        {busy ? "Asking PayPal…" : "Pay now with PayPal"}
      </button>
      {state?.error ? <p role="alert" className="text-sm text-red-600">{state.error}</p> : null}
      <a href="https://www.paypal.com/myaccount/money" target="_blank" rel="noreferrer" className="inline-block text-sm font-medium underline underline-offset-2">
        Change your payment method in PayPal
      </a>
    </form>
  );
}
