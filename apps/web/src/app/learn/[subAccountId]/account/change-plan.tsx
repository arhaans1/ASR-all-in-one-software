"use client";

import { useState, useTransition } from "react";
import { changeMyPlanAction } from "../actions";

export type PlanChoice = { productId: string; label: string; now: boolean };

/** "Change plan": pick another plan in the same group, then confirm (an upgrade is charged now, a downgrade starts at the next renewal). */
export function ChangePlan({ subAccountId, subscriptionId, plans, renews, color }: { subAccountId: string; subscriptionId: string; plans: PlanChoice[]; renews: string | null; color: string }) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const picked = plans.find((p) => p.productId === choice);
  if (done) return <p className="text-sm text-emerald-700">{done}</p>;
  if (!open) {
    return (
      <button type="button" onClick={() => setOpen(true)} className="rounded-xl border border-black/15 px-4 py-2 text-sm font-medium hover:bg-black/[0.03]">
        Change plan
      </button>
    );
  }
  return (
    <div className="w-full max-w-sm rounded-xl bg-black/[0.03] p-4 text-sm sm:w-auto">
      <label htmlFor={`plan-${subscriptionId}`} className="font-medium">New plan</label>
      <select
        id={`plan-${subscriptionId}`}
        value={choice}
        onChange={(e) => setChoice(e.target.value)}
        className="mt-1 w-full rounded-lg border border-black/15 bg-white px-3 py-2"
      >
        <option value="" disabled>Pick a plan</option>
        {plans.map((p) => (
          <option key={p.productId} value={p.productId}>{p.label}</option>
        ))}
      </select>
      {picked ? (
        <p className="mt-2 text-[var(--text-soft)]">
          {picked.now
            ? "Your new plan starts now. You're charged the difference for the rest of this billing period."
            : `Your new plan starts at your next renewal${renews ? ` on ${renews}` : ""}. Until then nothing changes.`}
        </p>
      ) : null}
      {error ? <p role="alert" className="mt-2 text-[var(--danger)]">{error}</p> : null}
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          disabled={pending || !picked}
          onClick={() =>
            start(async () => {
              setError(null);
              const r = await changeMyPlanAction(subAccountId, subscriptionId, choice);
              if (r?.error) setError(r.error);
              else setDone(picked?.now ? "Plan changed." : "Done. Your new plan starts at your next renewal.");
            })
          }
          className="rounded-xl px-4 py-2 font-semibold text-white disabled:opacity-60"
          style={{ backgroundColor: color }}
        >
          {pending ? "Changing…" : "Confirm"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-xl px-4 py-2 text-[var(--muted)] hover:text-black">
          Back
        </button>
      </div>
    </div>
  );
}
