"use client";

import type { AdAccountSummary, CustomConversion } from "@asr/core";
import { RESULT_MODES, type ResultType } from "@asr/core/meta-ads-metrics";
import { Loader2, RefreshCw } from "lucide-react";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Button, Card, CardBody, CardHeader, Field, Input, Label, Select } from "@/components/ui";
import { adAccountsAction, customConversionsAction, removeClientTokenAction, saveClientTokenAction, saveLinkAction, unlinkAction } from "./actions";

type Link = { adAccountId: string | null; accountName: string | null; resultType: string; resultEvents: string[]; campaignFilter: string | null; tokenHint: string | null } | null;

export function MetaSettings({ subAccountId, link, agencyConnected, agencyMember }: { subAccountId: string; link: Link; agencyConnected: boolean; agencyMember: boolean }) {
  const [accounts, setAccounts] = useState<AdAccountSummary[] | null>(null);
  const [conversions, setConversions] = useState<CustomConversion[]>([]);
  const [accountId, setAccountId] = useState(link?.adAccountId ?? "");
  const [mode, setMode] = useState<ResultType>((link?.resultType as ResultType) ?? "auto");
  const [events, setEvents] = useState<string[]>(link?.resultEvents?.length ? link.resultEvents : ["standard"]);
  const [filter, setFilter] = useState(link?.campaignFilter ?? "");
  const [pending, start] = useTransition();
  const ownToken = !!link?.tokenHint;
  const canPick = ownToken || (agencyMember && agencyConnected);

  const loadConversions = (id: string) =>
    void customConversionsAction(subAccountId, id).then((r) => (r.ok ? setConversions(r.data) : setConversions([])));
  const loadAccounts = () =>
    start(async () => {
      const r = await adAccountsAction(subAccountId);
      if (!r.ok) return void toast.error(r.error);
      setAccounts(r.data);
      if (accountId) loadConversions(accountId);
    });
  const save = () =>
    start(async () => {
      const acc = accounts?.find((a) => a.id === accountId);
      const r = await saveLinkAction(subAccountId, { adAccountId: accountId, accountName: acc?.name ?? link?.accountName ?? "", resultType: mode, resultEvents: events, campaignFilter: filter });
      if (!r.ok) return void toast.error(r.error);
      toast.success("Saved. The dashboard now shows this ad account.");
    });

  return (
    <div className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Meta connection" description="Read-only: the dashboard only reads ad results. Nothing is ever changed in your ad account." />
        <CardBody className="space-y-3 text-sm">
          {ownToken ? (
            <>
              <p className="text-ink">Using your own Meta token (ending {link!.tokenHint}).</p>
              <ActionForm action={removeClientTokenAction.bind(null, subAccountId)}>
                <SubmitButton variant="ghost" size="sm" className="text-danger">{agencyConnected ? "Disconnect (use the agency's connection)" : "Disconnect"}</SubmitButton>
              </ActionForm>
            </>
          ) : (
            <>
              <p className="text-muted">{agencyConnected ? "Using your agency's Meta connection." : "Your agency hasn't connected Meta yet."} You can connect your own instead:</p>
              <ActionForm action={saveClientTokenAction.bind(null, subAccountId)} className="space-y-2">
                <Field label="System user access token" name="token" type="password" required autoComplete="off" hint="ads_read permission" />
                <p className="text-xs text-muted">
                  Meta Business Settings → System users → Add (Employee) → Assign assets: your ad account (View performance) → Generate new token with the ads_read permission. Free; nothing is billed through us.
                </p>
                <SubmitButton size="sm">Check and connect</SubmitButton>
              </ActionForm>
            </>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Ad account" description={link?.adAccountId ? `Showing ${link.accountName ?? link.adAccountId}` : "Pick the ad account this dashboard shows."} />
        <CardBody className="space-y-4 text-sm">
          {!canPick ? (
            <p className="text-muted">{link?.adAccountId ? "Your agency manages this link." : "Connect your own Meta token, or ask your agency to link your ad account."}</p>
          ) : accounts === null ? (
            <Button variant="secondary" size="sm" onClick={loadAccounts} disabled={pending}>
              {pending ? <Loader2 className="animate-spin" /> : <RefreshCw />} {link?.adAccountId ? "Change ad account or results" : "Choose ad account"}
            </Button>
          ) : (
            <>
              <div>
                <Label htmlFor="meta-acc">Ad account</Label>
                <Select
                  id="meta-acc"
                  value={accountId}
                  onChange={(e) => {
                    setAccountId(e.target.value);
                    if (e.target.value) loadConversions(e.target.value);
                  }}
                >
                  <option value="">Choose…</option>
                  {accounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name}{a.business ? ` · ${a.business}` : ""}{a.active ? "" : " (inactive)"}
                    </option>
                  ))}
                </Select>
              </div>
              <div>
                <Label>What counts as a result</Label>
                <div className="space-y-1.5">
                  {RESULT_MODES.map((m) => (
                    <label key={m.id} className="flex items-start gap-2">
                      <input type="radio" name="meta-mode" className="mt-1" checked={mode === m.id} onChange={() => setMode(m.id)} />
                      <span>
                        <span className="font-medium text-ink">{m.label}</span>
                        <span className="block text-xs text-muted">{m.note}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </div>
              {mode !== "auto" ? (
                <div className="space-y-1">
                  <Label>Count these events</Label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" checked={events.includes("standard")} onChange={(e) => setEvents(e.target.checked ? [...events, "standard"] : events.filter((x) => x !== "standard"))} />
                    {mode === "schedule" ? "Schedule (standard event)" : "Purchase (standard event)"}
                  </label>
                  {conversions.map((c) => (
                    <label key={c.id} className="flex items-center gap-2">
                      <input type="checkbox" checked={events.includes(`cc:${c.id}`)} onChange={(e) => setEvents(e.target.checked ? [...events, `cc:${c.id}`] : events.filter((x) => x !== `cc:${c.id}`))} />
                      {c.name} <span className="text-xs text-muted">(custom conversion)</span>
                    </label>
                  ))}
                </div>
              ) : null}
              <div>
                <Label htmlFor="meta-filter" hint="optional">Only campaigns whose name contains</Label>
                <Input id="meta-filter" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="e.g. Dr Mehta" />
              </div>
              <div className="flex gap-2">
                <Button size="sm" onClick={save} disabled={pending || !accountId}>Save</Button>
                <Button size="sm" variant="ghost" onClick={() => setAccounts(null)}>Cancel</Button>
              </div>
            </>
          )}
          {link?.adAccountId && canPick ? (
            <ActionForm action={unlinkAction.bind(null, subAccountId)}>
              <SubmitButton variant="ghost" size="sm" className="text-danger">Unlink ad account</SubmitButton>
            </ActionForm>
          ) : null}
        </CardBody>
      </Card>
    </div>
  );
}
