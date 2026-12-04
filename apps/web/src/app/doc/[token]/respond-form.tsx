"use client";

import { useActionState, useState } from "react";
import { SignaturePad } from "@/components/forms/signature-pad";
import { respondAction, type RespondState } from "./actions";

const input = "mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:border-neutral-500 focus:outline-none";

/** Accept (with a typed name and drawn signature when it needs signing) or decline. */
export function RespondForm({ token, kind, requiresSignature, defaultName }: { token: string; kind: string; requiresSignature: boolean; defaultName: string }) {
  const [state, action, pending] = useActionState<RespondState, FormData>(respondAction.bind(null, token), null);
  const [signature, setSignature] = useState("");
  const [declining, setDeclining] = useState(false);
  if (state?.status) {
    return (
      <div role="status">
        <h2 className="text-lg font-semibold">{state.status === "declined" ? "Thanks for letting us know." : state.status === "signed" ? "Signed. Thank you!" : "Accepted. Thank you!"}</h2>
        <p className="mt-1 text-sm text-neutral-600">{state.status === "declined" ? "We've passed your answer to the team." : "The team has been told. Reload the page to see your copy."}</p>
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
        <button disabled={pending || (requiresSignature && !signature)} className="rounded-lg bg-neutral-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
          {pending ? "Saving…" : requiresSignature ? "Sign" : "Accept"}
        </button>
        <button type="button" onClick={() => setDeclining(true)} className="rounded-lg border border-neutral-300 px-4 py-2.5 text-sm font-medium">Decline</button>
      </div>
    </form>
  );
}
