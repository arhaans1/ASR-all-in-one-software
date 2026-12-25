"use client";

import { useState, useTransition } from "react";
import { cancelMySubscriptionAction } from "../actions";

/** "Cancel subscription" with a confirmation step (it ends at the end of the paid period). */
export function CancelSubscriptionButton({ subAccountId, subscriptionId, until, color }: { subAccountId: string; subscriptionId: string; until: string | null; color: string }) {
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  if (!confirming) {
    return (
      <button type="button" onClick={() => setConfirming(true)} className="rounded-xl border border-black/15 px-4 py-2 text-sm font-medium hover:bg-black/[0.03]">
        Cancel subscription
      </button>
    );
  }
  return (
    <div className="w-full max-w-sm rounded-xl bg-black/[0.03] p-4 text-sm sm:w-auto">
      <p>
        Cancel? You won&apos;t be charged again, and you keep access until {until ?? "the end of the paid period"}. After that, the courses and community that
        came with it close.
      </p>
      {error ? <p role="alert" className="mt-2 text-[var(--danger)]">{error}</p> : null}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await cancelMySubscriptionAction(subAccountId, subscriptionId);
              if (r?.error) setError(r.error);
            })
          }
          className="rounded-xl px-4 py-2 font-semibold text-white disabled:opacity-60"
          style={{ backgroundColor: color }}
        >
          {pending ? "Cancelling…" : "Yes, cancel"}
        </button>
        <button type="button" onClick={() => setConfirming(false)} className="rounded-xl px-4 py-2 text-[var(--muted)] hover:text-black">
          Keep it
        </button>
      </div>
    </div>
  );
}
