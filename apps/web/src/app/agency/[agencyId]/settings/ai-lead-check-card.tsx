"use client";

import type { AiLeadCheckAccounts } from "@asr/core";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Input, Label, Select } from "@/components/ui";
import { saveAiLeadCheckAccountsAction } from "./actions";

/** Which accounts can use the forms' AI answer check (docs/FORMS.md "Who may use it"). */
export function AiLeadCheckCard({ agencyId, data }: { agencyId: string; data: AiLeadCheckAccounts }) {
  // Only what was changed here: everything else shows what's saved.
  const [picks, setPicks] = useState<Record<string, boolean>>({});
  const [picked, setScope] = useState<AiLeadCheckAccounts["scope"] | null>(null);
  const [q, setQ] = useState("");
  const scope = picked ?? data.scope;
  const on = (a: AiLeadCheckAccounts["accounts"][number]) => picks[a.id] ?? a.ai;
  const changes = data.accounts.filter((a) => on(a) !== a.ai).map((a) => ({ id: a.id, ai: on(a) }));
  const shown = data.accounts.filter((a) => a.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Card id="ai-lead-check">
      <CardHeader
        title="AI answer check by subaccount"
        description="Choose which subaccounts can have AI read their form answers and let only good leads through. It always runs on the subaccount's own AI key, or yours where you share it with them."
      />
      <CardBody>
        {data.agencyEnabled ? null : (
          <p className="mb-4 rounded-lg bg-surface-muted px-3 py-2 text-sm text-ink" data-ai-lead-check-agency="off">
            The AI answer check isn&apos;t turned on for your agency. Ask support to turn it on; then you can pick subaccounts here.
          </p>
        )}
        <ActionForm action={saveAiLeadCheckAccountsAction.bind(null, agencyId)} className="space-y-4" guardUnsaved>
          <input type="hidden" name="changes" value={JSON.stringify(changes)} />
          <div>
            <Label htmlFor="ai-lead-check-scope">AI answer check can be used by</Label>
            <Select id="ai-lead-check-scope" name="scope" className="w-full sm:w-80" value={scope} disabled={!data.agencyEnabled} onChange={(e) => setScope(e.target.value as AiLeadCheckAccounts["scope"])}>
              <option value="selected">Selected subaccounts</option>
              <option value="all">All subaccounts, new ones too</option>
            </Select>
          </div>
          {data.accounts.length > 8 ? <Input type="search" aria-label="Search subaccounts for the AI answer check" placeholder="Search subaccounts" value={q} onChange={(e) => setQ(e.target.value)} /> : null}
          <ul className="max-h-[28rem] divide-y divide-line overflow-auto rounded-lg border border-line">
            {shown.map((a) => (
              <li key={a.id}>
                <label className="flex items-center justify-between gap-3 px-3 py-2 text-sm text-ink">
                  <span className="min-w-0 break-words">
                    {a.name} {a.kind === "internal" ? <Badge>Your workspace</Badge> : null}
                  </span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={`AI answer check for ${a.name}`}
                    checked={data.agencyEnabled && (scope === "all" || on(a))}
                    disabled={!data.agencyEnabled || scope === "all"}
                    onChange={(e) => setPicks((p) => ({ ...p, [a.id]: e.target.checked }))}
                    className="size-4 shrink-0 accent-brand"
                  />
                </label>
              </li>
            ))}
            {shown.length ? null : <li className="px-3 py-4 text-center text-sm text-muted">{data.accounts.length ? "No subaccounts match." : "No subaccounts yet."}</li>}
          </ul>
          <p className="text-xs text-muted">New client subaccounts start switched off. Each form also has its own switch: Form settings → Lead quality. While a subaccount is off, its leads go through without a check and its booking pages are open to everyone.</p>
          <SubmitButton disabled={!data.agencyEnabled || (!changes.length && scope === data.scope)}>Save</SubmitButton>
        </ActionForm>
      </CardBody>
    </Card>
  );
}
