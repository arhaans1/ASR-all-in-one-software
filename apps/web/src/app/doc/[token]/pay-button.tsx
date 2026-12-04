"use client";

import { useActionState } from "react";
import { payAction, type RespondState } from "./actions";

/** "Pay ₹X online": opens the account's Razorpay payment page for this document. */
export function PayButton({ token, label }: { token: string; label: string }) {
  const [state, action, pending] = useActionState<RespondState, FormData>(payAction.bind(null, token), null);
  return (
    <form action={action} className="space-y-2">
      <button disabled={pending} className="w-full rounded-lg bg-neutral-900 px-4 py-3 text-sm font-semibold text-white disabled:opacity-60 sm:w-auto">
        {pending ? "Opening payment page…" : label}
      </button>
      {state?.error ? <p className="text-sm text-red-600" role="alert">{state.error}</p> : null}
    </form>
  );
}
