"use client";

import type { NotetakerAccess } from "@asr/core/meetings-client";
import { useState } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, CardHeader, Input } from "@/components/ui";
import { saveNotetakerAccountsAction } from "./actions";

/** Which accounts can use the meeting notetaker (docs/NOTETAKER.md "Who may use it"). All start off. */
export function NotetakerCard({ agencyId, data }: { agencyId: string; data: NotetakerAccess }) {
  // Only what was changed here: everything else shows what's saved.
  const [picks, setPicks] = useState<Record<string, boolean>>({});
  const [q, setQ] = useState("");
  const on = (a: NotetakerAccess["accounts"][number]) => picks[a.id] ?? a.enabled;
  const changes = data.accounts.filter((a) => on(a) !== a.enabled).map((a) => ({ id: a.id, enabled: on(a) }));
  const shown = data.accounts.filter((a) => a.name.toLowerCase().includes(q.trim().toLowerCase()));
  return (
    <Card id="notetaker">
      <CardHeader
        title="Meeting notetaker"
        description="Choose which accounts can record, transcribe and sum up Google Meet calls. Every account starts switched off, new ones too."
      />
      <CardBody>
        {data.agencyEnabled ? null : (
          <p className="mb-4 rounded-lg bg-surface-muted px-3 py-2 text-sm text-ink" data-notetaker-agency="off">
            The notetaker isn&apos;t turned on for your agency. Ask support to turn it on; then you can pick accounts here.
          </p>
        )}
        <ActionForm action={saveNotetakerAccountsAction.bind(null, agencyId)} className="space-y-4" guardUnsaved>
          <input type="hidden" name="changes" value={JSON.stringify(changes)} />
          {data.accounts.length > 8 ? <Input type="search" aria-label="Search accounts for the notetaker" placeholder="Search accounts" value={q} onChange={(e) => setQ(e.target.value)} /> : null}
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
                    aria-label={`Notetaker for ${a.name}`}
                    checked={data.agencyEnabled && on(a)}
                    disabled={!data.agencyEnabled}
                    onChange={(e) => setPicks((p) => ({ ...p, [a.id]: e.target.checked }))}
                    className="size-4 shrink-0 accent-brand"
                  />
                </label>
              </li>
            ))}
            {shown.length ? null : <li className="px-3 py-4 text-center text-sm text-muted">{data.accounts.length ? "No accounts match." : "No accounts yet."}</li>}
          </ul>
          <p className="text-xs text-muted">
            Meetings you schedule with clients in the Client Hub count under your own workspace: they&apos;re recorded while its switch is on, whatever the client&apos;s says. Switching an account off stops
            recordings going on now and cancels planned ones; recordings already made stay.
          </p>
          <SubmitButton disabled={!changes.length}>Save</SubmitButton>
        </ActionForm>
      </CardBody>
    </Card>
  );
}
