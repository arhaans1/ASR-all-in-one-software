"use client";

import type { LeadCheckAccounts, LeadCheckScope } from "@asr/core";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Button, Card, CardBody, CardHeader, Input, Label, Select } from "@/components/ui";
import { saveLeadCheckAccountsAction } from "./actions";

type Check = "email" | "phone";
const CHECKS: { key: Check; label: string; setUp: string }[] = [
  { key: "email", label: "Email checking", setUp: "Save an API key under Email checking first." },
  { key: "phone", label: "Phone verification", setUp: "Save your Twilio account under Phone verification first." },
];

/** Which subaccounts use the agency's paid mailbox and phone checks (docs/FORMS.md "Which subaccounts use the paid checks"). */
export function LeadCheckAccountsCard({ agencyId, data }: { agencyId: string; data: LeadCheckAccounts }) {
  // Only what was changed here: everything else shows what's saved.
  const [scopes, setScopes] = useState<Partial<Record<Check, LeadCheckScope>>>({});
  const [picks, setPicks] = useState<Record<string, Partial<Record<Check, boolean>>>>({});
  const [q, setQ] = useState("");

  const scope = (c: Check): LeadCheckScope => scopes[c] ?? data[c]?.scope ?? "selected";
  const picked = (a: LeadCheckAccounts["accounts"][number], c: Check) => picks[a.id]?.[c] ?? a[c];
  const pick = (id: string, c: Check, on: boolean) => setPicks((p) => ({ ...p, [id]: { ...p[id], [c]: on } }));
  const shown = data.accounts.filter((a) => a.name.toLowerCase().includes(q.trim().toLowerCase()));
  const pickShown = (c: Check, on: boolean) => setPicks((p) => ({ ...p, ...Object.fromEntries(shown.map((a) => [a.id, { ...p[a.id], [c]: on }])) }));

  const changes = data.accounts.flatMap((a) => {
    const c = Object.fromEntries(CHECKS.filter(({ key }) => picked(a, key) !== a[key]).map(({ key }) => [key, picked(a, key)]));
    return Object.keys(c).length ? [{ id: a.id, ...c }] : [];
  });
  const changed = changes.length > 0 || CHECKS.some(({ key }) => data[key] && scope(key) !== data[key].scope);

  const summary = (c: Check) => {
    if (!data[c]) return "Not set up yet.";
    const n = scope(c) === "all" ? data.accounts.length : data.accounts.filter((a) => picked(a, c)).length;
    return `${data[c].enabled ? "" : "Switched off for the whole agency. When on: "}${n} of ${data.accounts.length} subaccounts.`;
  };

  return (
    <Card id="lead-check-accounts">
      <CardHeader
        title="Paid checks by subaccount"
        description="Choose which subaccounts use your paid email and phone checks. The free checks for typos, throwaway addresses and junk numbers run on every form with lead validation on, whatever you pick here."
      />
      <CardBody>
        <ActionForm action={saveLeadCheckAccountsAction.bind(null, agencyId)} className="space-y-4" guardUnsaved>
          <input type="hidden" name="changes" value={JSON.stringify(changes)} />
          <div className="grid gap-4 sm:grid-cols-2">
            {CHECKS.map(({ key, label, setUp }) => (
              <div key={key}>
                <Label htmlFor={`lc-${key}`}>{label} runs on</Label>
                <Select id={`lc-${key}`} name={`${key}Scope`} value={scope(key)} disabled={!data[key]} onChange={(e) => setScopes((s) => ({ ...s, [key]: e.target.value as LeadCheckScope }))}>
                  <option value="selected">Selected subaccounts</option>
                  <option value="all">All subaccounts, new ones too</option>
                </Select>
                <p className="mt-1 text-xs text-muted" data-lead-check-summary={key}>{data[key] ? summary(key) : setUp}</p>
              </div>
            ))}
          </div>
          {data.accounts.length > 8 ? <Input type="search" aria-label="Search subaccounts" placeholder="Search subaccounts" value={q} onChange={(e) => setQ(e.target.value)} /> : null}
          <div className="max-h-[28rem] overflow-auto rounded-lg border border-line">
            <table className="w-full text-left text-sm">
              <thead className="sticky top-0 z-10 bg-surface-muted text-xs text-muted">
                <tr>
                  <th className="px-3 py-2 font-medium">Subaccount</th>
                  {CHECKS.map(({ key, label }) => (
                    <th key={key} className="px-3 py-2 text-center font-medium">
                      {label}
                      {scope(key) === "selected" ? (
                        <span className="flex justify-center">
                          <Button type="button" variant="ghost" size="sm" aria-label={`${label}: switch on for all listed`} onClick={() => pickShown(key, true)}>All</Button>
                          <Button type="button" variant="ghost" size="sm" aria-label={`${label}: switch off for all listed`} onClick={() => pickShown(key, false)}>None</Button>
                        </span>
                      ) : null}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((a) => (
                  <tr key={a.id} className="border-t border-line">
                    <td className="px-3 py-2 text-ink">
                      {a.name} {a.kind === "internal" ? <Badge>Your workspace</Badge> : null}
                    </td>
                    {CHECKS.map(({ key, label }) => (
                      <td key={key} className="px-3 py-2 text-center">
                        <input
                          type="checkbox"
                          role="switch"
                          aria-label={`${label} for ${a.name}`}
                          checked={scope(key) === "all" || picked(a, key)}
                          disabled={scope(key) === "all"}
                          onChange={(e) => pick(a.id, key, e.target.checked)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
                {shown.length ? null : (
                  <tr>
                    <td colSpan={3} className="px-3 py-4 text-center text-muted">{data.accounts.length ? "No subaccounts match." : "No subaccounts yet."}</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-muted">New client subaccounts start switched off. Each form also has its own switch: Form settings → Lead quality.</p>
          <SubmitButton disabled={!changed}>Save</SubmitButton>
        </ActionForm>
      </CardBody>
    </Card>
  );
}
