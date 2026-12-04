"use client";

import { GST_STATES } from "@asr/core/gst-states";
import { useActionState } from "react";
import { submitBillingDetailsAction, type BillingFormState } from "./actions";

type Values = { companyName: string; gstin: string; pan: string; address: string; stateCode: string; email: string; phone: string };

const input = "mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-neutral-500 focus:outline-none aria-[invalid=true]:border-red-500";

export function BillingForm({ token, values }: { token: string; values: Values }) {
  const [state, action, pending] = useActionState<BillingFormState, FormData>(submitBillingDetailsAction.bind(null, token), null);
  if (state?.done) {
    return (
      <div className="space-y-2" role="status">
        <h2 className="text-lg font-semibold">Thank you!</h2>
        <p className="text-sm text-neutral-600">Your billing details are saved. They&apos;ll be used on your invoices.</p>
      </div>
    );
  }
  const err = (k: string) => state?.fieldErrors?.[k];
  const row = (k: keyof Values, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => (
    <div>
      <label htmlFor={`b-${k}`} className="text-sm font-medium">{label}</label>
      <input id={`b-${k}`} name={k} defaultValue={values[k]} aria-invalid={Boolean(err(k))} aria-describedby={err(k) ? `b-${k}-err` : undefined} className={input} {...props} />
      {err(k) ? <p id={`b-${k}-err`} className="mt-1 text-xs text-red-600">{err(k)}</p> : null}
    </div>
  );
  return (
    <form action={action} className="space-y-4">
      {row("companyName", "Company or billing name", { required: true, maxLength: 200, autoComplete: "organization" })}
      <div className="grid gap-4 sm:grid-cols-2">
        {row("gstin", "GSTIN (if registered)", { maxLength: 15, autoCapitalize: "characters", placeholder: "22AAAAA0000A1Z5" })}
        {row("pan", "PAN (optional)", { maxLength: 10, autoCapitalize: "characters", placeholder: "ABCDE1234F" })}
      </div>
      <div>
        <label htmlFor="b-address" className="text-sm font-medium">Billing address</label>
        <textarea id="b-address" name="address" rows={3} required maxLength={500} defaultValue={values.address} aria-invalid={Boolean(err("address"))} className={input} autoComplete="street-address" />
        {err("address") ? <p className="mt-1 text-xs text-red-600">{err("address")}</p> : null}
      </div>
      <div>
        <label htmlFor="b-stateCode" className="text-sm font-medium">State</label>
        <select id="b-stateCode" name="stateCode" defaultValue={values.stateCode} aria-invalid={Boolean(err("stateCode"))} className={input}>
          <option value="">Choose your state</option>
          {Object.entries(GST_STATES).map(([code, name]) => (
            <option key={code} value={code}>{name}</option>
          ))}
        </select>
        <p className="mt-1 text-xs text-neutral-500">With a GSTIN, the state comes from it.</p>
        {err("stateCode") ? <p className="mt-1 text-xs text-red-600">{err("stateCode")}</p> : null}
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        {row("email", "Billing email", { type: "email", maxLength: 200, autoComplete: "email" })}
        {row("phone", "Phone", { type: "tel", maxLength: 40, autoComplete: "tel" })}
      </div>
      {state?.error ? <p className="text-sm text-red-600" role="alert">{state.error}</p> : null}
      <button disabled={pending} className="w-full rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-neutral-800 disabled:opacity-60">
        {pending ? "Saving…" : "Save my billing details"}
      </button>
    </form>
  );
}
