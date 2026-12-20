import { formatAdMoney, formatCount, metaFunnel, type AttributionModel, type MetaFunnelStep } from "@asr/core";
import { Filter } from "lucide-react";
import { AdsTouchToggle } from "@/components/ads-funnel/controls";
import { Card, cn, EmptyState } from "@/components/ui";
import { asUser } from "@/lib/session";
import { FunnelFilters } from "./funnel-filters";
import type { BreakdownParams } from "./view";

/**
 * The Funnel tab (docs/META_ADS.md "Funnel"): Meta's impressions and link clicks, then the CRM leads those ads brought
 * in the range and what became of them (booked, showed, deals, each stage of a pipeline, won, paid), with each step's
 * rate and drop-off. Read as the person (RLS).
 */
export async function MetaFunnelView({
  subAccountId,
  adAccountIds,
  matchedOnly,
  range,
  touch,
  params,
}: {
  subAccountId: string;
  adAccountIds: string[];
  /** One ad account picked: only leads matched to its ads count. */
  matchedOnly: boolean;
  range: { since: string; until: string };
  touch: AttributionModel;
  params: BreakdownParams;
}) {
  const f = await asUser((tx) =>
    metaFunnel(tx, subAccountId, {
      since: range.since,
      until: range.until,
      model: touch,
      adAccountIds,
      matchedOnly,
      campaignId: params.campaign,
      adsetId: params.adset,
      adId: params.ad,
      pipelineId: params.pipeline,
    }),
  );
  const money = (minor: number | null) => (minor == null ? null : formatAdMoney(minor / 100, f.crmCurrency));
  const top = { meta: Math.max(1, ...f.steps.filter((s) => s.kind === "meta").map((s) => s.count)), crm: Math.max(1, ...f.steps.filter((s) => s.kind !== "meta").map((s) => s.count)) };
  const leads = f.steps.find((s) => s.key === "leads")?.count ?? 0;
  const l = f.leakage;

  return (
    <div className="space-y-4" data-meta-funnel="">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted" data-funnel-spend="">
          {f.spend.length ? (
            f.spend.map((s, i) => (
              <span key={s.currency}>
                {i ? " · " : ""}
                <span className="font-medium text-ink tabular-nums">{formatAdMoney(s.amount, s.currency)}</span> spent{f.spend.length > 1 ? ` in ${s.currency}` : ""}
              </span>
            ))
          ) : (
            <>No spend in these dates</>
          )}
          {f.filter.ad ? ` on ${f.filter.ad.name}` : f.filter.adset ? ` on ${f.filter.adset.name}` : f.filter.campaign ? ` on ${f.filter.campaign.name}` : ""}
        </p>
        <AdsTouchToggle touch={touch} />
      </div>

      <FunnelFilters
        campaigns={f.options.campaigns}
        adsets={f.options.adsets}
        ads={f.options.ads}
        campaign={f.filter.campaign?.id ?? null}
        adset={f.filter.adset?.id ?? null}
        ad={f.filter.ad?.id ?? null}
        pipelines={f.pipelines}
        pipeline={f.pipelineId ?? "all"}
      />

      <Card className="p-0">
        <ol className="divide-y divide-line" aria-label="Funnel">
          {f.steps.map((s, i) => (
            <FunnelRow key={s.key} step={s} first={i === 0} width={s.count / (s.kind === "meta" ? top.meta : top.crm)} money={money} />
          ))}
        </ol>
      </Card>

      {leads === 0 ? (
        <EmptyState icon={Filter} title="No CRM leads from these ads yet">
          Leads show here once their tracking (UTM or Meta click id) matches these ads. Try Last touch, or wider dates.
        </EmptyState>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-funnel-leakage="">
        <Leak label="No-shows" value={formatCount(l.noShows)} hint="Booked but didn't show" />
        <Leak label="Lost deals" value={money(l.lostValue) ?? "—"} hint={`${formatCount(l.lostDeals)} deal${l.lostDeals === 1 ? "" : "s"} lost or abandoned`} />
        <Leak label="Still open" value={money(l.openValue) ?? "—"} hint={`${formatCount(l.openDeals)} open deal${l.openDeals === 1 ? "" : "s"}`} />
        <Leak label="Abandoned carts" value={formatCount(l.abandonedCarts)} hint={`${formatCount(l.addToCart)} adds to cart · ${formatCount(l.purchases)} purchases (Meta)`} />
      </div>

      <p className="text-xs text-muted">
        Starts from the people whose {f.model === "first" ? "first" : "last"} touch was a Meta ad and who became leads in these dates; what they did next counts whenever it happened.
        {f.pipelineId ? " A deal reaches a stage once it's been in that stage or a later one, or was won." : " Pick a pipeline to see its stages."}
        {f.capped ? " Very many leads: the first 20,000 are counted." : ""}
      </p>
    </div>
  );
}

function FunnelRow({ step, first, width, money }: { step: MetaFunnelStep; first: boolean; width: number; money: (minor: number | null) => string | null }) {
  const pct = Math.max(width > 0 ? 2 : 0, Math.min(100, Math.round(width * 100)));
  return (
    <li className="grid gap-2 px-4 py-3 sm:grid-cols-[11rem_minmax(0,1fr)_14rem] sm:items-center" data-funnel-step={step.key} data-count={step.count}>
      <div className="flex items-baseline justify-between gap-2 sm:block">
        <p className={cn("truncate text-sm font-medium", step.kind === "stage" ? "pl-3 text-ink" : "text-ink")} title={step.label}>
          {step.kind === "stage" ? <span className="mr-1 text-muted">↳</span> : null}
          {step.label}
        </p>
        <p className="text-lg font-semibold tabular-nums text-ink sm:text-base">{formatCount(step.count)}</p>
      </div>
      <div className="h-3 overflow-hidden rounded-full bg-surface-muted" aria-hidden>
        <div className={cn("h-full rounded-full", step.kind === "meta" ? "bg-brand/50" : step.kind === "stage" ? "bg-brand/75" : "bg-brand")} style={{ width: `${pct}%` }} />
      </div>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted sm:justify-end">
        {step.value != null ? <span className="font-medium text-ink tabular-nums" data-funnel-value="">{money(step.value)}</span> : null}
        {!first && step.rate != null ? (
          <span className="tabular-nums" data-funnel-rate="">
            {step.rate.toFixed(step.rate < 10 ? 1 : 0)}% of previous
          </span>
        ) : null}
        {!first && step.dropOff ? (
          <span className="tabular-nums text-danger" data-funnel-drop="">
            −{formatCount(step.dropOff)}
            {step.dropValue ? ` · ${money(step.dropValue)}` : ""}
          </span>
        ) : null}
      </div>
    </li>
  );
}

function Leak({ label, value, hint }: { label: string; value: string; hint: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface p-4" data-funnel-leak={label}>
      <p className="text-xs font-medium text-muted">{label}</p>
      <p className="mt-1 text-xl font-semibold tracking-tight text-ink tabular-nums">{value}</p>
      <p className="mt-0.5 text-xs text-muted">{hint}</p>
    </div>
  );
}

export function FunnelSkeleton() {
  return (
    <div className="space-y-3" aria-busy="true">
      {Array.from({ length: 7 }, (_, i) => (
        <div key={i} className="h-12 animate-pulse rounded-lg bg-surface-muted" />
      ))}
    </div>
  );
}
