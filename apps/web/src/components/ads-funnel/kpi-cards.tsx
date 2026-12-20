import { adsFunnelInput, ATTRIBUTION_MODELS, formatAdMoney, formatCount, formatMoney, formatRange, formatRoas, metricCatalog, STANDARD_VIEW, type AdsFunnel, type AttributionModel, type MetaCustomMetric } from "@asr/core";
import { StatTile } from "@/components/charts";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { AdsTouchToggle } from "./controls";

const ago = (d: Date) => {
  const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60_000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/**
 * The Meta Ads Overview's KPI cards (docs/META_ADS.md "Metrics, cards and columns"): the view's cards, in its order, from
 * the metric catalog. Meta's numbers are the spend group the costs use (spend read live from Meta when the dashboard just
 * did); the CRM's are those from Meta ads by the attribution model, with the account's totals under them. Spend in
 * another currency is named, never added in.
 */
export function AdsKpiCards({
  funnel,
  cards,
  touch,
  range,
  syncedAt,
  live = false,
  syncErrors = [],
  viewName,
  custom = [],
}: {
  funnel: AdsFunnel;
  /** Metric ids from the catalog (or custom metrics' keys), in order. */
  cards: string[];
  /** The person's custom metrics on this account. */
  custom?: readonly MetaCustomMetric[];
  touch: AttributionModel;
  range: { since: string; until: string };
  syncedAt: Date | null;
  live?: boolean;
  syncErrors?: string[];
  /** The view the cards come from. */
  viewName?: string;
}) {
  const m = adsFunnelInput(funnel);
  const { crm, spend } = funnel;
  const catalog = metricCatalog(custom);
  const ids = catalog.shown(cards.length ? cards : STANDARD_VIEW.cards, 16);
  const money = (minor: number) => formatMoney(minor, crm.currency);
  const hint = (id: string): string => {
    switch (id) {
      case "spend":
        return funnel.otherSpend.length
          ? `Also ${funnel.otherSpend.map((g) => formatAdMoney(g.spend, g.currency)).join(", ")} (not added: other currency)`
          : live
            ? "Meta, read just now"
            : syncedAt
              ? `Meta · updated ${ago(syncedAt)}`
              : "Meta · waiting for the first sync";
      case "crm_leads":
        return `${formatCount(crm.leads)} in all · Meta reports ${formatCount(spend?.metaLeads ?? 0)}`;
      case "booked":
        return `${formatCount(crm.booked)} in all`;
      case "showed":
        return `${formatCount(crm.showed)} in all`;
      case "sales":
        return `${formatCount(crm.sales)} in all · Meta reports ${formatCount(spend?.metaPurchases ?? 0)}`;
      case "revenue":
        return `${money(crm.revenue)} in all, before refunds`;
      case "won_deals":
        return `${formatCount(crm.wonDeals)} in all · ${money(crm.wonValueFromAds)}`;
      case "won_value":
        return `${money(crm.wonValue)} in all`;
      case "true_roas":
        return funnel.roasAll != null
          ? `${formatRoas(funnel.roasAll)} on all revenue`
          : spend && spend.currency.toUpperCase() !== crm.currency.toUpperCase()
            ? `Orders are in ${crm.currency}, ads spend in ${spend.currency}`
            : "No Meta spend to compare";
      case "cac":
        return `Spend ÷ ${formatCount(crm.customersFromAds)} paying ${crm.customersFromAds === 1 ? "customer" : "customers"} from Meta ads`;
      default: {
        const d = catalog.get(id);
        return d?.category === "custom" ? `Custom: ${d.description}` : (d?.description ?? "");
      }
    }
  };
  return (
    <Card data-ads-funnel="" data-kpi-cards="">
      <CardHeader
        title="Ads to revenue"
        description={`${viewName ? `${viewName} · ` : ""}Meta's numbers next to the leads, appointments and sales recorded here${range.since ? `, ${formatRange(range.since, range.until)}` : ""}. CRM numbers are those from Meta ads by the ${ATTRIBUTION_MODELS[touch].toLowerCase()}: ${touch === "first" ? "the first ad click the tracker saw" : "the latest one"} (fbclid or a Facebook / Instagram UTM source).`}
        actions={<AdsTouchToggle touch={touch} />}
      />
      <CardBody>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
          {ids.map((id) => (
            <div key={id} data-kpi-card={id}>
              <StatTile label={catalog.get(id)!.label} value={catalog.format(id, catalog.value(id, m), m)} hint={hint(id)} />
            </div>
          ))}
        </div>
        {syncErrors.length ? <p className="mt-3 text-xs text-warning">Meta&apos;s daily numbers couldn&apos;t be updated: {syncErrors[0]}</p> : null}
      </CardBody>
    </Card>
  );
}
