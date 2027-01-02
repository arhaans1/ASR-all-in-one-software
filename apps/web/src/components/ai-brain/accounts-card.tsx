"use client";

import { AI_AGENT_PRODUCTS, type AiAgentProduct } from "@asr/core/ai-brain-client";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Card, CardBody, CardHeader, Input } from "@/components/ui";
import { saveAgentAccountsAction } from "./actions";

/** Which client accounts have a product. Every account starts off. */
export function AgentAccountsCard({ agencyId, product, on: agencyOn, accounts }: { agencyId: string; product: AiAgentProduct; on: boolean; accounts: { id: string; name: string; enabled: boolean }[] }) {
  const [picks, setPicks] = useState<Record<string, boolean>>({});
  const [q, setQ] = useState("");
  const label = AI_AGENT_PRODUCTS[product].label;
  const isOn = (a: (typeof accounts)[number]) => picks[a.id] ?? a.enabled;
  const changes = accounts.filter((a) => isOn(a) !== a.enabled).map((a) => ({ id: a.id, enabled: isOn(a) }));
  const shown = accounts.filter((a) => a.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Card id={`accounts-${product}`}>
      <CardHeader title={`${label}: accounts`} description={`${AI_AGENT_PRODUCTS[product].about} Every account starts off.`} />
      <CardBody>
        {agencyOn ? null : <p className="mb-4 rounded-lg bg-surface-muted px-3 py-2 text-sm text-ink">This isn&apos;t turned on for your agency. Ask support to turn it on; then you can pick accounts here.</p>}
        <ActionForm action={saveAgentAccountsAction.bind(null, agencyId, product)} className="space-y-4" guardUnsaved>
          <input type="hidden" name="changes" value={JSON.stringify(changes)} />
          {accounts.length > 8 ? <Input type="search" aria-label={`Search accounts for ${label}`} placeholder="Search accounts" value={q} onChange={(e) => setQ(e.target.value)} /> : null}
          <ul className="max-h-80 divide-y divide-line overflow-auto rounded-lg border border-line">
            {shown.map((a) => (
              <li key={a.id}>
                <label className="flex items-center justify-between gap-3 px-3 py-2 text-sm text-ink">
                  <span className="min-w-0 break-words">{a.name}</span>
                  <input
                    type="checkbox"
                    role="switch"
                    aria-label={`${label} for ${a.name}`}
                    checked={agencyOn && isOn(a)}
                    disabled={!agencyOn}
                    onChange={(e) => setPicks((p) => ({ ...p, [a.id]: e.target.checked }))}
                    className="size-4 shrink-0 accent-brand"
                  />
                </label>
              </li>
            ))}
            {shown.length ? null : <li className="px-3 py-4 text-center text-sm text-muted">{accounts.length ? "No accounts match." : "No accounts yet."}</li>}
          </ul>
          <SubmitButton disabled={!changes.length}>Save</SubmitButton>
        </ActionForm>
      </CardBody>
    </Card>
  );
}
