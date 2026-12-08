"use client";

import type { DocumentField } from "@asr/db";
import { computeLines, DEFAULT_MAX_QTY, hasChoices, type LineChoice, type LineInput } from "@asr/core/document-math";
import { useActionState, useState } from "react";
import { SignaturePad } from "@/components/forms/signature-pad";
import { respondAction, signerRespondAction, type RespondState } from "./actions";

const input = "mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-neutral-500 focus:outline-none";

export type RespondPricing = { lines: LineInput[]; gstMode: "gst" | "non_gst"; sellerState: string | null; placeOfSupply: string | null; currency: string };

/** Accept (with a typed name and drawn signature when it needs signing, and the client's ticks and quantities) or decline. */
export function RespondForm({ token, kind, requiresSignature, defaultName, pricing, signer, fields = [] }: { token: string; kind: string; requiresSignature: boolean; defaultName: string; pricing?: RespondPricing; signer?: boolean; fields?: DocumentField[] }) {
  const [state, action, pending] = useActionState<RespondState, FormData>((signer ? signerRespondAction : respondAction).bind(null, token), null);
  const [signature, setSignature] = useState("");
  const [declining, setDeclining] = useState(false);
  const lines = pricing?.lines ?? [];
  const choosing = hasChoices(lines);
  // Per line: ticked (optional lines) and the quantity as typed (lines whose quantity the client picks).
  const [picks, setPicks] = useState(() => lines.map((l) => ({ selected: l.optional ? Boolean(l.selected) : true, qty: String(l.qty) })));
  const pick = (i: number, patch: Partial<(typeof picks)[number]>) => setPicks((ps) => ps.map((p, n) => (n === i ? { ...p, ...patch } : p)));
  const qtyOf = (l: LineInput, i: number) => {
    const q = Number(picks[i]!.qty);
    return Number.isInteger(q) && q >= 1 && q <= (l.maxQty ?? DEFAULT_MAX_QTY) ? q : null;
  };
  const badQty = lines.some((l, i) => l.qtyEditable && picks[i]!.selected && qtyOf(l, i) === null);
  const chosen = lines.map((l, i) => ({ ...l, selected: picks[i]!.selected, qty: l.qtyEditable ? (qtyOf(l, i) ?? l.qty) : l.qty }));
  const total = choosing ? computeLines(chosen, pricing!.gstMode, pricing!.sellerState, pricing!.placeOfSupply).totals.total : 0;
  const nothing = choosing && !chosen.some((l) => !l.optional || l.selected);
  const choices: LineChoice[] = lines.map((l, i) => ({ ...(l.optional ? { selected: picks[i]!.selected } : {}), ...(l.qtyEditable ? { qty: qtyOf(l, i) ?? l.qty } : {}) }));
  const money = (n: number) => new Intl.NumberFormat("en-IN", { style: "currency", currency: pricing?.currency ?? "INR" }).format(n / 100);
  if (state?.status) {
    return (
      <div role="status">
        <h2 className="text-lg font-semibold">{state.status === "declined" ? "Thanks for letting us know." : state.status === "signed" || state.status === "waiting" ? "Signed. Thank you!" : "Accepted. Thank you!"}</h2>
        <p className="mt-1 text-sm text-neutral-600">
          {state.status === "declined"
            ? "We've passed your answer to the team."
            : state.status === "waiting"
              ? "It's complete once everyone else has signed too. Reload the page to see who has."
              : "The team has been told. Reload the page to see your copy."}
        </p>
      </div>
    );
  }
  if (declining) {
    return (
      <form action={action} className="space-y-3">
        <input type="hidden" name="answer" value="decline" />
        <h2 className="text-lg font-semibold">Decline this {kind}</h2>
        <div>
          <label htmlFor="d-reason" className="text-sm font-medium">Anything you&apos;d like us to know? <span className="font-normal text-neutral-500">(optional)</span></label>
          <textarea id="d-reason" name="reason" rows={3} maxLength={1000} className={input} />
        </div>
        {state?.error ? <p className="text-sm text-red-600" role="alert">{state.error}</p> : null}
        <div className="flex gap-2">
          <button disabled={pending} className="rounded-lg bg-neutral-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-60">Decline</button>
          <button type="button" onClick={() => setDeclining(false)} className="rounded-lg border border-neutral-300 px-4 py-2 text-sm font-medium">Back</button>
        </div>
      </form>
    );
  }
  return (
    <form action={action} className="space-y-4">
      <input type="hidden" name="answer" value="accept" />
      <h2 className="text-lg font-semibold">{requiresSignature ? `Sign this ${kind}` : `Accept this ${kind}`}</h2>
      {choosing ? (
        <fieldset className="space-y-2 rounded-xl border border-neutral-200 p-4" data-line-choices="">
          <legend className="px-1 text-sm font-medium">Choose your items</legend>
          <input type="hidden" name="choices" value={JSON.stringify(choices)} />
          {lines.map((l, i) =>
            l.optional || l.qtyEditable ? (
              <div key={i} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                {l.optional ? (
                  <label className="flex items-center gap-2">
                    <input type="checkbox" className="size-4" checked={picks[i]!.selected} onChange={(e) => pick(i, { selected: e.target.checked })} />
                    <span>{l.name}</span>
                  </label>
                ) : (
                  <span>{l.name}</span>
                )}
                {l.qtyEditable ? (
                  <label className="flex items-center gap-2 text-neutral-600">
                    Quantity
                    <input
                      type="number"
                      min={1}
                      max={l.maxQty ?? DEFAULT_MAX_QTY}
                      step={1}
                      inputMode="numeric"
                      aria-label={`Quantity of ${l.name}`}
                      disabled={!picks[i]!.selected}
                      value={picks[i]!.qty}
                      onChange={(e) => pick(i, { qty: e.target.value })}
                      className="w-20 rounded-lg border border-neutral-300 px-2 py-1 text-right text-sm disabled:opacity-50"
                    />
                  </label>
                ) : null}
              </div>
            ) : null,
          )}
          <p className="flex justify-between border-t border-neutral-200 pt-2 text-sm font-semibold" aria-live="polite">
            <span>Your total{pricing!.gstMode === "gst" ? " (with GST)" : ""}</span>
            <span data-chosen-total="">{money(total)}</span>
          </p>
          {badQty ? <p className="text-sm text-red-600">Pick whole-number quantities within the limits shown.</p> : null}
          {nothing ? <p className="text-sm text-red-600">Pick at least one item.</p> : null}
        </fieldset>
      ) : null}
      {fields.length ? (
        <fieldset className="space-y-3 rounded-xl border border-neutral-200 p-4" data-client-fields="">
          <legend className="px-1 text-sm font-medium">Your details</legend>
          {fields.map((f) => (
            <ClientField key={f.id} field={f} />
          ))}
        </fieldset>
      ) : null}
      <div>
        <label htmlFor="s-name" className="text-sm font-medium">Your full name</label>
        <input id="s-name" name="name" required={requiresSignature} maxLength={120} defaultValue={defaultName} autoComplete="name" className={input} />
      </div>
      {requiresSignature ? (
        <div>
          <p id="s-sig-label" className="text-sm font-medium">Your signature</p>
          <input type="hidden" name="signature" value={signature} />
          <SignaturePad id="s-sig" value={signature} invalid={false} describedBy="s-sig-label" onChange={setSignature} />
        </div>
      ) : null}
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name="agree" className="mt-0.5 size-4" required />
        <span>I have read this {kind} and agree to it{requiresSignature ? ", and this is my signature" : ""}.</span>
      </label>
      {state?.error ? <p className="text-sm text-red-600" role="alert">{state.error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <button disabled={pending || (requiresSignature && !signature) || badQty || nothing} className="rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
          {pending ? "Saving…" : requiresSignature ? "Sign" : "Accept"}
        </button>
        <button type="button" onClick={() => setDeclining(true)} className="rounded-lg border border-neutral-300 px-4 py-2.5 text-sm font-medium">Decline</button>
      </div>
    </form>
  );
}

/** One of the document's fields for the client, sent as `field.<id>` (a ticked box sends "true"). */
function ClientField({ field: f }: { field: DocumentField }) {
  const id = `cf-${f.id}`;
  const name = `field.${f.id}`;
  const optional = f.required ? null : <span className="font-normal text-neutral-500"> (optional)</span>;
  if (f.type === "checkbox") {
    return (
      <label className="flex items-start gap-2 text-sm">
        <input type="checkbox" name={name} value="true" required={f.required} className="mt-0.5 size-4" />
        <span>{f.label}{optional}</span>
      </label>
    );
  }
  return (
    <div>
      <label htmlFor={id} className="text-sm font-medium">{f.label}{optional}</label>
      {f.type === "long_text" ? (
        <textarea id={id} name={name} rows={3} maxLength={5000} required={f.required} className={input} />
      ) : (
        <input
          id={id}
          name={name}
          required={f.required}
          className={input}
          {...(f.type === "date"
            ? { type: "date" }
            : f.type === "number"
              ? { inputMode: "decimal" as const, pattern: "-?[0-9]+([.][0-9]+)?", maxLength: 22 }
              : f.type === "initials"
                ? { maxLength: 10, autoComplete: "off", className: `${input} uppercase` }
                : { maxLength: 500 })}
        />
      )}
    </div>
  );
}
