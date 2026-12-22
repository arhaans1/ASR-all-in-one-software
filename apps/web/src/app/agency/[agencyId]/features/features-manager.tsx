"use client";

import { FEATURES, stateRank, type FeatureState } from "@asr/core/permissions-catalog";
import { Loader2, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import {
  deleteClientPlanAction,
  saveClientPlanAction,
  setAgencyFeatureAction,
  setPlanFeatureAction,
  setPlanSnapshotAction,
  setPlanStorageLimitAction,
  setSubAccountFeatureAction,
  setSubAccountPlanAction,
} from "@/app/permission-actions";
import { Badge, Button, Card, Input, Label, Select, table } from "@/components/ui";
import { Dialog, Sheet } from "@/components/ui/overlay";

type Entitlement = { key: string; label: string; planState: FeatureState | null; override: FeatureState | null; state: FeatureState };
type Plan = { id: string; name: string; price: number; currency: string; interval: string; accounts: number; snapshot_id: string | null; storageLimitBytes: number | null; features: Record<string, FeatureState> };
type Account = { id: string; name: string; planId: string | null; features: Record<string, FeatureState> };

const TONE: Record<FeatureState, "success" | "warning" | "neutral"> = { enabled: "success", locked: "warning", hidden: "neutral" };
const SHORT: Record<FeatureState, string> = { enabled: "On", locked: "Locked", hidden: "Hidden" };

/** A state picker that never offers more than the agency's entitlement. */
function StateSelect({ value, max, inherit, onChange, disabled, label }: { value: FeatureState | null; max: FeatureState; inherit: string; onChange: (s: FeatureState | null) => void; disabled?: boolean; label: string }) {
  return (
    <Select aria-label={label} className="h-8 w-40 py-0 text-xs" value={value ?? ""} disabled={disabled} onChange={(e) => onChange((e.target.value || null) as FeatureState | null)}>
      <option value="">{inherit}</option>
      {(["enabled", "locked", "hidden"] as FeatureState[]).map((s) => (
        <option key={s} value={s} disabled={stateRank(s) > stateRank(max)}>
          {SHORT[s]}
          {stateRank(s) > stateRank(max) ? " (above your plan)" : ""}
        </option>
      ))}
    </Select>
  );
}

export function FeaturesManager({ agencyId, entitlements, plans, accounts, snapshots, platformOwner, canManagePlans }: { agencyId: string; entitlements: Entitlement[]; plans: Plan[]; accounts: Account[]; snapshots: { id: string; name: string }[]; platformOwner: boolean; canManagePlans: boolean }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  const ent = Object.fromEntries(entitlements.map((e) => [e.key, e.state])) as Record<string, FeatureState>;
  const run = (fn: () => Promise<{ ok: true } | { ok?: false; error: string }>, done?: string) =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error);
      if (done) toast.success(done);
      router.refresh();
    });

  return (
    <div className="space-y-8">
      <Card>
        <div className="border-b border-line px-5 py-3">
          <p className="text-sm font-semibold text-ink">Your agency&apos;s plan</p>
          <p className="text-xs text-muted">{platformOwner ? "As the platform owner you can change any feature for this agency." : "What your agency can switch on for its client accounts. Set by the platform."}</p>
        </div>
        <div className={table.wrap + " rounded-none border-0"}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Feature</th>
                <th className={table.th}>Agency</th>
                {platformOwner ? <th className={table.th}>Platform setting</th> : null}
              </tr>
            </thead>
            <tbody>
              {entitlements.map((e) => (
                <tr key={e.key} className={table.row}>
                  <td className={table.td}>{e.label}</td>
                  <td className={table.td}>
                    <Badge tone={TONE[e.state]}>{SHORT[e.state]}</Badge>
                  </td>
                  {platformOwner ? (
                    <td className={table.td}>
                      <Select aria-label={`${e.label} for this agency`} className="h-8 w-44 py-0 text-xs" value={e.override ?? ""} disabled={busy} onChange={(ev) => run(() => setAgencyFeatureAction(agencyId, e.key, (ev.target.value || null) as FeatureState | null), "Saved.")}>
                        <option value="">Plan default ({SHORT[e.planState ?? "enabled"]})</option>
                        <option value="enabled">On</option>
                        <option value="locked">Locked</option>
                        <option value="hidden">Hidden</option>
                      </Select>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <ClientPlans agencyId={agencyId} plans={plans} snapshots={snapshots} ent={ent} canEdit={canManagePlans} busy={busy} run={run} />

      <Card>
        <div className="border-b border-line px-5 py-3">
          <p className="text-sm font-semibold text-ink">Client accounts</p>
          <p className="text-xs text-muted">Pick each account&apos;s plan, or change single features for one account. Never above your agency&apos;s plan.</p>
        </div>
        <ul className="divide-y divide-line">
          {accounts.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
              <span className="font-medium text-ink">{a.name}</span>
              <div className="flex items-center gap-2">
                <Select aria-label={`Plan for ${a.name}`} className="h-8 w-48 py-0 text-xs" value={a.planId ?? ""} disabled={!canManagePlans || busy} onChange={(e) => run(() => setSubAccountPlanAction(agencyId, a.id, e.target.value || null), "Plan saved.")}>
                  <option value="">No plan (everything on)</option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
                <AccountFeatures agencyId={agencyId} account={a} plan={plans.find((p) => p.id === a.planId) ?? null} ent={ent} canEdit={canManagePlans} busy={busy} run={run} />
              </div>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function ClientPlans({ agencyId, plans, snapshots, ent, canEdit, busy, run }: { agencyId: string; plans: Plan[]; snapshots: { id: string; name: string }[]; ent: Record<string, FeatureState>; canEdit: boolean; busy: boolean; run: (fn: () => Promise<{ ok: true } | { ok?: false; error: string }>, done?: string) => void }) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [price, setPrice] = useState(0);
  const [interval, setInterval] = useState<"month" | "year" | "one_time">("month");
  const [, startCreate] = useTransition();
  const router = useRouter();
  return (
    <Card>
      <div className="flex items-center justify-between gap-3 border-b border-line px-5 py-3">
        <div>
          <p className="text-sm font-semibold text-ink">Client plans</p>
          <p className="text-xs text-muted">What each plan includes for your client accounts. Features not set follow your agency&apos;s plan.</p>
        </div>
        {canEdit ? (
          <Button size="sm" onClick={() => setCreating(true)}>
            <Plus /> New plan
          </Button>
        ) : null}
      </div>
      {plans.length === 0 ? <p className="px-5 py-4 text-sm text-muted">No client plans yet.</p> : null}
      <div className="overflow-x-auto">
        {plans.length ? (
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Feature</th>
                {plans.map((p) => (
                  <th key={p.id} className={table.th}>
                    <span className="block">{p.name}</span>
                    <span className="block text-xs font-normal text-muted">
                      {p.currency === "INR" ? "₹" : p.currency + " "}
                      {p.price.toLocaleString("en-IN")} / {p.interval === "one_time" ? "once" : p.interval} · {p.accounts} accounts
                    </span>
                    {snapshots.length ? (
                      <Select aria-label={`Snapshot for ${p.name}`} className="mt-1 h-7 w-40 py-0 text-xs font-normal" value={p.snapshot_id ?? ""} disabled={!canEdit || busy} onChange={(e) => run(() => setPlanSnapshotAction(agencyId, p.id, e.target.value || null), "Saved.")}>
                        <option value="">No template</option>
                        {snapshots.map((s) => (
                          <option key={s.id} value={s.id}>
                            Loads {s.name}
                          </option>
                        ))}
                      </Select>
                    ) : null}
                    {canEdit ? (
                      <Input
                        key={p.storageLimitBytes ?? "none"}
                        aria-label={`Storage limit in GB for ${p.name}`}
                        className="mt-1 h-7 w-40 py-0 text-xs font-normal"
                        inputMode="decimal"
                        placeholder="Storage: no limit (GB)"
                        defaultValue={p.storageLimitBytes === null ? "" : String(Math.round((p.storageLimitBytes / 1024 ** 3) * 100) / 100)}
                        disabled={busy}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.currentTarget.blur();
                        }}
                        onBlur={(e) => {
                          const { value, defaultValue } = e.currentTarget;
                          if (value.trim() !== defaultValue) run(() => setPlanStorageLimitAction(agencyId, p.id, value), value.trim() ? "Storage limit saved." : "Storage limit removed.");
                        }}
                      />
                    ) : (
                      <span className="block text-xs font-normal text-muted">{p.storageLimitBytes === null ? "No storage limit" : `${Math.round((p.storageLimitBytes / 1024 ** 3) * 100) / 100} GB storage`}</span>
                    )}
                    {canEdit ? (
                      <button type="button" className="mt-1 inline-flex items-center gap-1 text-xs font-normal text-muted hover:text-danger" disabled={busy} onClick={() => {
                          if (confirm(`Delete the plan “${p.name}”? This can't be undone.`)) run(() => deleteClientPlanAction(agencyId, p.id), "Plan deleted.");
                        }}>
                        <Trash2 className="size-3" /> Delete
                      </button>
                    ) : null}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {FEATURES.map((f) => (
                <tr key={f.key} className={table.row}>
                  <td className={table.td}>{f.label}</td>
                  {plans.map((p) => (
                    <td key={p.id} className={table.td}>
                      <StateSelect label={`${f.label} in ${p.name}`} value={p.features[f.key] ?? null} max={ent[f.key] ?? "enabled"} inherit={`Agency (${SHORT[ent[f.key] ?? "enabled"]})`} disabled={!canEdit || busy} onChange={(s) => run(() => setPlanFeatureAction(agencyId, p.id, f.key, s))} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </div>
      <Dialog open={creating} onOpenChange={setCreating} title="New client plan" description="Set what it includes after creating it.">
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            startCreate(async () => {
              const res = await saveClientPlanAction(agencyId, null, { name, price, interval });
              if (!res.ok) return void toast.error(res.error);
              toast.success("Plan created.");
              setCreating(false);
              setName("");
              router.refresh();
            });
          }}
        >
          <div>
            <Label htmlFor="plan-name">Name</Label>
            <Input id="plan-name" value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="e.g. Growth" />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div>
              <Label htmlFor="plan-price">Price (₹)</Label>
              <Input id="plan-price" type="number" min={0} value={price} onChange={(e) => setPrice(Number(e.target.value) || 0)} />
            </div>
            <div>
              <Label htmlFor="plan-interval">Billed</Label>
              <Select id="plan-interval" value={interval} onChange={(e) => setInterval(e.target.value as "month")}>
                <option value="month">Monthly</option>
                <option value="year">Yearly</option>
                <option value="one_time">One time</option>
              </Select>
            </div>
          </div>
          <div className="flex justify-end">
            <Button type="submit">Create plan</Button>
          </div>
        </form>
      </Dialog>
    </Card>
  );
}

function AccountFeatures({ agencyId, account, plan, ent, canEdit, busy, run }: { agencyId: string; account: Account; plan: Plan | null; ent: Record<string, FeatureState>; canEdit: boolean; busy: boolean; run: (fn: () => Promise<{ ok: true } | { ok?: false; error: string }>, done?: string) => void }) {
  const [open, setOpen] = useState(false);
  const changed = Object.keys(account.features).length;
  return (
    <>
      <Button size="sm" variant="secondary" onClick={() => setOpen(true)}>
        <SlidersHorizontal /> Features{changed ? ` (${changed})` : ""}
      </Button>
      <Sheet open={open} onOpenChange={setOpen} title={`${account.name}: features`} description={plan ? `On the ${plan.name} plan. Changes here apply to this account only.` : "No plan: every feature your agency has is on. Changes here apply to this account only."}>
        <ul className="space-y-2">
          {FEATURES.map((f) => {
            const fromPlan = plan?.features[f.key] ?? ent[f.key] ?? "enabled";
            return (
              <li key={f.key} className="flex items-center justify-between gap-3">
                <span className="text-sm text-ink">{f.label}</span>
                <span className="flex items-center gap-2">
                  {busy ? <Loader2 className="size-3.5 animate-spin text-subtle" /> : null}
                  <StateSelect label={f.label} value={account.features[f.key] ?? null} max={ent[f.key] ?? "enabled"} inherit={`${plan ? "Plan" : "Agency"} (${SHORT[stateRank(fromPlan) > stateRank(ent[f.key] ?? "enabled") ? (ent[f.key] ?? "enabled") : fromPlan]})`} disabled={!canEdit || busy} onChange={(s) => run(() => setSubAccountFeatureAction(agencyId, account.id, f.key, s))} />
                </span>
              </li>
            );
          })}
        </ul>
        <p className="mt-4 text-xs text-muted">Locked: shown with an upgrade prompt. Hidden: gone from menus and pages.</p>
      </Sheet>
    </>
  );
}
