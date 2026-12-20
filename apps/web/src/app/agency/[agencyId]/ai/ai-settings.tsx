"use client";

import { DEFAULT_ROUTING, FALLBACK_MODELS, GEN_PROVIDERS, JOB_LABELS, JOB_TYPES, pickRoute, type GenProvider, type JobType } from "@asr/core/ai-gen/catalog";
import { AI_PROVIDERS } from "@asr/core/ai-providers";
import { KeyRound, Save, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge, Button, Card, Input, Select, table } from "@/components/ui";
import { removeAiKeyAction, saveAiKeyAction, setAgencyAiAction, setAiKeyModelAction, setBudgetAction, setPriceAction, setRoutingAction } from "./actions";

type Price = { provider: string; model: string; version: number; overridden: boolean; input: number; output: number; cacheRead: number; cacheWrite: number; perImage: Record<string, number>; batch: number };
const PROVIDER_LABEL: Record<GenProvider, string> = { anthropic: "Anthropic (Claude)", openai: "OpenAI", xai: "xAI (Grok)", openrouter: "OpenRouter (your own key)" };
const PRICE_FIELD = { input: "input per M tokens", output: "output per M tokens", cacheRead: "cache read per M tokens", cacheWrite: "cache write per M tokens", low: "low-quality image", medium: "medium-quality image", high: "high-quality image", batch: "batch multiplier" } as const;
const usd = (n: number) => `$${n.toFixed(2)}`;

export function AiSettings({ agencyId, keys, routing, prices, accounts }: { agencyId: string; keys: { provider: string; keyHint: string; model: string | null }[]; routing: Record<JobType, { provider: GenProvider; model: string; custom: boolean }>; prices: Price[]; accounts: { id: string; name: string; spend: number; cap: number | null; agencyAi: boolean }[] }) {
  const [busy, start] = useTransition();
  const router = useRouter();
  const run = (fn: () => Promise<{ ok: true } | { ok?: false; error: string }>, msg = "Saved.") =>
    start(async () => {
      const res = await fn();
      if (!res.ok) return void toast.error(res.error);
      toast.success(msg);
      router.refresh();
    });
  return (
    <div className="space-y-8">
      <Card>
        <div className="border-b border-line px-5 py-3">
          <p className="text-sm font-semibold text-ink">Provider keys</p>
          <p className="text-xs text-muted">
            Encrypted when saved; nobody can read them back. Client accounts you include below use these for page and funnel writing, AI replies and automations,
            unless they add their own key (client account → Settings → AI); the generators use them for every account. The model is the one client accounts use for
            single-call features. Client accounts never see your key details.
          </p>
        </div>
        <ul className="divide-y divide-line">
          {GEN_PROVIDERS.map((p) => (
            <KeyRow key={p} provider={p} label={PROVIDER_LABEL[p]} hint={keys.find((k) => k.provider === p)?.keyHint} model={keys.find((k) => k.provider === p)?.model ?? null} busy={busy} onSave={(k) => run(() => saveAiKeyAction(agencyId, p, k), "Key saved.")} onModel={(m) => run(() => setAiKeyModelAction(agencyId, p, m), "Model saved.")} onRemove={() => {
              if (confirm(`Remove your ${PROVIDER_LABEL[p]} key? AI jobs that use it stop until you add a key again.`)) run(() => removeAiKeyAction(agencyId, p), "Key removed.");
            }} />
          ))}
        </ul>
      </Card>

      <Card data-ai="client-access">
        <div className="border-b border-line px-5 py-3">
          <p className="text-sm font-semibold text-ink">Client accounts that use your AI keys</p>
          <p className="text-xs text-muted">
            Ticked accounts use your keys when they have none of their own, and your provider bills you for it. Unticked accounts don&apos;t; they can still add their own
            key.
          </p>
        </div>
        {accounts.length ? (
          <ul className="divide-y divide-line">
            {accounts.map((a) => (
              // Keyed on the saved value, so a refresh after a failed save puts the box back.
              <AgencyAiRow key={`${a.id}:${a.agencyAi}`} account={a} busy={busy} onChange={(on) => run(() => setAgencyAiAction(agencyId, a.id, on), on ? `${a.name} now uses your AI keys.` : `${a.name} no longer uses your AI keys.`)} />
            ))}
          </ul>
        ) : (
          <p className="px-5 py-3 text-sm text-muted">No client accounts yet.</p>
        )}
      </Card>

      <Card>
        <div className="border-b border-line px-5 py-3">
          <p className="text-sm font-semibold text-ink">Which model does each job</p>
        </div>
        <ul className="divide-y divide-line">
          {JOB_TYPES.map((j) => (
            <RoutingRow key={`${j}:${routing[j].provider}:${routing[j].model}:${keys.map((k) => k.provider).join(",")}`} jobType={j} label={JOB_LABELS[j]} value={routing[j]} fallback={DEFAULT_ROUTING[j]} keyed={keys.map((k) => k.provider as GenProvider)} busy={busy} onSave={(p, m) => run(() => setRoutingAction(agencyId, j, p, m))} />
          ))}
        </ul>
      </Card>

      <Card>
        <div className="border-b border-line px-5 py-3">
          <p className="text-sm font-semibold text-ink">Monthly AI budget per client account</p>
          <p className="text-xs text-muted">At 80% you get an email and a warning in the app; at 100% new jobs stop until you raise the cap. Leave empty for no cap.</p>
        </div>
        <div className={table.wrap + " rounded-none border-0"}>
          <table className={`${table.table} ${table.stack}`}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Client account</th>
                <th className={table.th}>This month</th>
                <th className={table.th}>Cap (USD)</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((a) => (
                <BudgetRow key={a.id} account={a} busy={busy} onSave={(cap) => run(() => setBudgetAction(agencyId, a.id, cap))} />
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <div className="border-b border-line px-5 py-3">
          <p className="text-sm font-semibold text-ink">Prices</p>
          <p className="text-xs text-muted">Used to log what each call costs. Changing one adds a new version for your agency; past usage keeps the price it was charged at. A model with no price is logged at $0, so AI spend and budget caps leave it out.</p>
        </div>
        <div className="overflow-x-auto">
          <table className={`${table.table} ${table.stack}`}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Model</th>
                <th className={table.th}>Input / output per M tokens</th>
                <th className={table.th}>Cache read / write</th>
                <th className={table.th}>Per image (low / medium / high)</th>
                <th className={table.th}>Batch</th>
                <th className={table.th} />
              </tr>
            </thead>
            <tbody>
              {[...prices, ...unpricedModels(prices)].map((p) => (
                <PriceRow key={`${p.provider}/${p.model}`} price={p} busy={busy} onSave={(v) => run(() => setPriceAction(agencyId, v), "New price version saved.")} />
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

function KeyRow({ provider, label, hint, model, busy, onSave, onModel, onRemove }: { provider: GenProvider; label: string; hint?: string; model: string | null; busy: boolean; onSave: (k: string) => void; onModel: (m: string | null) => void; onRemove: () => void }) {
  const [key, setKey] = useState("");
  const info = AI_PROVIDERS[provider];
  const current = model ?? info.defaultModel;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3">
      <span className="text-sm text-ink">
        {label} {hint ? <Badge tone="success">…{hint}</Badge> : <Badge tone="neutral">not set</Badge>}
      </span>
      <span className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto">
        <Input type="password" aria-label={`${label} key`} value={key} onChange={(e) => setKey(e.target.value)} placeholder={hint ? "Replace key" : "Paste key"} className="h-8 min-w-0 flex-1 sm:w-56 sm:flex-none" />
        <Button size="sm" variant="secondary" disabled={busy || key.trim().length < 10} onClick={() => (onSave(key), setKey(""))}>
          <KeyRound /> Save
        </Button>
        {hint ? (
          <Select aria-label={`${label} model for client accounts`} value={current} disabled={busy} onChange={(e) => onModel(e.target.value === info.defaultModel ? null : e.target.value)} className="h-8 w-full py-0 text-xs sm:w-48">
            {info.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
                {m.id === info.defaultModel ? " (default)" : ""}
              </option>
            ))}
            {info.models.some((m) => m.id === current) ? null : <option value={current}>{current}</option>}
          </Select>
        ) : null}
        {hint ? (
          <Button size="sm" variant="ghost" aria-label={`Remove ${label} key`} disabled={busy} onClick={onRemove}>
            <Trash2 />
          </Button>
        ) : null}
      </span>
    </li>
  );
}

function RoutingRow({ jobType, label, value, fallback, keyed, busy, onSave }: { jobType: JobType; label: string; value: { provider: GenProvider; model: string; custom: boolean }; fallback: { provider: GenProvider; model: string }; keyed: GenProvider[]; busy: boolean; onSave: (p: GenProvider, m: string) => void }) {
  const hasKey = (p: GenProvider) => keyed.includes(p);
  // What actually runs: the agency's choice, else the default, else the first provider with a key (pickRoute).
  const used = pickRoute(jobType, value.custom ? { provider: value.provider, model: value.model } : undefined, hasKey);
  const [provider, setProvider] = useState<GenProvider>(used.provider);
  const [model, setModel] = useState(used.model);
  const missing = !hasKey(used.provider);
  const swap = GEN_PROVIDERS.map((p) => ({ provider: p, model: FALLBACK_MODELS[jobType][p] })).find((r): r is { provider: GenProvider; model: string } => !!r.model && hasKey(r.provider));
  const switched = !value.custom && !missing && used.provider !== fallback.provider;
  return (
    <li className="flex flex-wrap items-center justify-between gap-3 px-5 py-3" data-job={jobType}>
      <span className="text-sm text-ink">
        {label}{" "}
        {value.custom ? null : <span className="text-xs text-muted">{switched ? `(default ${fallback.model}; you have no ${PROVIDER_LABEL[fallback.provider]} key, so ${PROVIDER_LABEL[used.provider]} is used)` : `(default: ${fallback.model})`}</span>}
        {missing ? (
          <span className="mt-1 flex flex-wrap items-center gap-2 text-xs text-warning" role="status">
            No {PROVIDER_LABEL[used.provider]} key saved: this job can&apos;t run.
            {swap ? (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => onSave(swap.provider, swap.model)}>
                Switch to {PROVIDER_LABEL[swap.provider]} ({swap.model})
              </Button>
            ) : (
              <span>Add a key above{jobType === "image" ? " (OpenAI or xAI make images)" : ""}.</span>
            )}
          </span>
        ) : null}
      </span>
      <span className="flex w-full min-w-0 flex-wrap items-center gap-2 sm:w-auto sm:flex-nowrap">
        <Select aria-label={`${label} provider`} className="h-8 w-32 py-0 text-xs sm:w-40" value={provider} onChange={(e) => setProvider(e.target.value as GenProvider)}>
          {GEN_PROVIDERS.map((p) => (
            <option key={p} value={p}>
              {PROVIDER_LABEL[p]}
              {hasKey(p) ? "" : " (no key)"}
            </option>
          ))}
        </Select>
        <Input aria-label={`${label} model`} className="h-8 min-w-0 flex-1 sm:w-56 sm:flex-none" value={model} onChange={(e) => setModel(e.target.value)} />
        <Button size="sm" variant="secondary" aria-label={`Save ${label} model`} disabled={busy || (provider === value.provider && model.trim() === value.model)} onClick={() => onSave(provider, model)}>
          <Save /> Save
        </Button>
      </span>
    </li>
  );
}

function AgencyAiRow({ account, busy, onChange }: { account: { name: string; agencyAi: boolean }; busy: boolean; onChange: (on: boolean) => void }) {
  const [on, setOn] = useState(account.agencyAi);
  return (
    <li className="flex flex-wrap items-center justify-between gap-2 px-5 py-2.5 text-sm">
      <label className="flex items-center gap-2 text-ink">
        <input
          type="checkbox"
          className="size-4 accent-brand"
          checked={on}
          disabled={busy}
          aria-label={`${account.name} uses your AI keys`}
          onChange={(e) => {
            setOn(e.target.checked);
            onChange(e.target.checked);
          }}
        />
        {account.name}
      </label>
      <Badge tone={on ? "success" : "neutral"}>{on ? "Included" : "Not included"}</Badge>
    </li>
  );
}

function BudgetRow({ account, busy, onSave }: { account: { id: string; name: string; spend: number; cap: number | null }; busy: boolean; onSave: (cap: number | null) => void }) {
  const [cap, setCap] = useState(account.cap === null ? "" : String(account.cap));
  const pct = account.cap ? (account.spend / account.cap) * 100 : null;
  return (
    <tr className={table.row}>
      <td className={table.td} data-main="">
        {account.name}
      </td>
      <td className={table.td} data-label="This month">
        {usd(account.spend)} {pct !== null && pct >= 80 ? <Badge tone={pct >= 100 ? "danger" : "warning"}>{pct >= 100 ? "stopped" : `${Math.round(pct)}%`}</Badge> : null}
      </td>
      <td className={table.td} data-label="Cap (USD)">
        <span className="inline-flex items-center gap-2">
          <Input aria-label={`Cap for ${account.name}`} type="number" min={0} step="1" className="h-8 w-28" value={cap} onChange={(e) => setCap(e.target.value)} placeholder="No cap" />
          <Button size="sm" variant="secondary" aria-label={`Save cap for ${account.name}`} disabled={busy} onClick={() => onSave(cap.trim() === "" ? null : Number(cap))}>
            <Save /> Save
          </Button>
        </span>
      </td>
    </tr>
  );
}

/** Models people can pick for their keys that have no price yet: listed empty so one can be added (version 0 = none). */
function unpricedModels(prices: Price[]): Price[] {
  const have = new Set(prices.map((p) => `${p.provider}/${p.model}`));
  return GEN_PROVIDERS.flatMap((provider) => AI_PROVIDERS[provider].models.map((m) => ({ provider, model: m.id as string })))
    .filter((m) => !have.has(`${m.provider}/${m.model}`))
    .map((m) => ({ ...m, version: 0, overridden: false, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, perImage: {}, batch: 1 }));
}

function PriceRow({ price, busy, onSave }: { price: Price; busy: boolean; onSave: (v: { provider: GenProvider; model: string; inputPerMtok: number; outputPerMtok: number; cacheReadPerMtok: number; cacheWritePerMtok: number; perImage: Record<string, number>; batchMultiplier: number }) => void }) {
  const [v, setV] = useState({ input: price.input, output: price.output, cacheRead: price.cacheRead, cacheWrite: price.cacheWrite, low: price.perImage.low ?? 0, medium: price.perImage.medium ?? 0, high: price.perImage.high ?? 0, batch: price.batch });
  const num = (k: keyof typeof v) => <Input aria-label={`${price.model}: ${PRICE_FIELD[k]}`} type="number" min={0} step="0.001" className="h-8 w-20" value={v[k]} onChange={(e) => setV({ ...v, [k]: Number(e.target.value) })} />;
  const image = Object.keys(price.perImage).length > 0;
  return (
    <tr className={table.row}>
      <td className={table.td} data-main="">
        <span className="break-all">{price.model}</span>{" "}
        {price.version ? <span className="text-xs text-muted">v{price.version}{price.overridden ? " · yours" : ""}</span> : <Badge tone="warning">No price: spend not tracked</Badge>}
      </td>
      <td className={table.td} data-label="Input / output" data-blank={image ? "" : undefined}>
        {image ? "—" : <span className="inline-flex gap-1">{num("input")}{num("output")}</span>}
      </td>
      <td className={table.td} data-label="Cache read / write" data-blank={image ? "" : undefined}>
        {image ? "—" : <span className="inline-flex gap-1">{num("cacheRead")}{num("cacheWrite")}</span>}
      </td>
      <td className={table.td} data-label="Per image" data-blank={image ? undefined : ""}>
        {image ? <span className="inline-flex gap-1">{num("low")}{num("medium")}{num("high")}</span> : "—"}
      </td>
      <td className={table.td} data-label="Batch">
        {num("batch")}
      </td>
      <td className={table.td} data-actions="">
        <Button size="sm" variant="secondary" aria-label={`Save price for ${price.model}`} disabled={busy} onClick={() => onSave({ provider: price.provider as GenProvider, model: price.model, inputPerMtok: v.input, outputPerMtok: v.output, cacheReadPerMtok: v.cacheRead, cacheWritePerMtok: v.cacheWrite, perImage: image ? { low: v.low, medium: v.medium, high: v.high } : {}, batchMultiplier: v.batch })}>
          <Save /> Save
        </Button>
      </td>
    </tr>
  );
}
