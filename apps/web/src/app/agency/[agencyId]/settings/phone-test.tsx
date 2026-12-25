"use client";

import type { PhoneTestResult } from "@asr/core";
import { Loader2 } from "lucide-react";
import { useState, useTransition, type FormEvent } from "react";
import { Badge, Button, Input, Label } from "@/components/ui";
import { testPhoneCheckerAction } from "./actions";

const LINE_TYPES: Record<string, string> = {
  mobile: "Mobile",
  landline: "Landline",
  fixedVoip: "Fixed VoIP",
  nonFixedVoip: "Virtual / burner VoIP",
  personal: "Personal number",
  tollFree: "Toll-free",
  premium: "Premium rate",
  sharedCost: "Shared cost",
  uan: "Universal access number",
  voicemail: "Voicemail",
  pager: "Pager",
};

/** "Test a number": one live Twilio lookup with the saved account, and what the saved rules make of it. */
export function PhoneTest({ agencyId }: { agencyId: string }) {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<PhoneTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const number = String(new FormData(event.currentTarget).get("number") ?? "").trim();
    if (!number || pending) return;
    setResult(null);
    setError(null);
    start(async () => {
      const r = await testPhoneCheckerAction(agencyId, number).catch(() => ({ error: "Something went wrong. Please try again." }));
      if ("data" in r) setResult(r.data);
      else setError(r.error);
    });
  };

  return (
    <form onSubmit={submit} className="space-y-3 border-t border-line pt-5">
      <div>
        <Label htmlFor="phone-test">Test a number</Label>
        <div className="flex flex-wrap gap-2">
          <Input id="phone-test" name="number" type="tel" autoComplete="off" required maxLength={40} placeholder="+91 98111 22233" className="min-w-0 flex-1" />
          <Button type="submit" variant="secondary" disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : null}
            Test number
          </Button>
        </div>
        <p className="mt-1.5 text-xs text-muted">Uses your saved Twilio account and rules, and costs one lookup. Add the country code for numbers outside India.</p>
      </div>
      {error ? (
        <p role="alert" className="rounded-lg bg-danger/10 px-3 py-2 text-sm text-danger">
          {error}
        </p>
      ) : null}
      {result ? (
        <div role="status" data-testid="phone-test-result" className="space-y-2 rounded-lg border border-line p-3 text-sm">
          <p className="flex flex-wrap items-center gap-2 text-ink">
            <b>{result.e164}</b>
            <Badge tone={result.accepted ? "success" : "danger"}>{result.accepted ? "Accepted" : "Blocked"}</Badge>
          </p>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
            <dt className="text-muted">Number</dt>
            <dd className="text-ink">{result.valid === null ? "Not known" : result.valid ? "Valid" : "Invalid"}</dd>
            <dt className="text-muted">Line type</dt>
            <dd className="text-ink">{result.lineType ? (LINE_TYPES[result.lineType] ?? result.lineType) : `Not known${result.errorCode ? ` (Twilio error ${result.errorCode})` : ""}`}</dd>
            <dt className="text-muted">Carrier</dt>
            <dd className="text-ink">{result.carrier ?? "Not known"}</dd>
          </dl>
          {result.reason ? <p className="text-muted">Visitors see: “{result.reason}”</p> : null}
        </div>
      ) : null}
    </form>
  );
}
