import { ATTRIBUTION_MODELS, formatAdMoney, formatCount, formatMoney, formatRange, formatRoas, type AdsFunnel, type AttributionModel } from "@asr/core";
import { StatTile } from "@/components/charts";
import { Card, CardBody, CardHeader } from "@/components/ui";
import { AdsTouchToggle } from "./controls";

const ago = (d: Date) => {
  const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60_000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/**
 * The unified Meta + CRM strip (docs/META_ADS.md "Ads to revenue"): spend, leads, appointments and sales side by side
 * for the same dates, whatever an ad account's result setting is, with the costs and true ROAS worked out from them.
 * Spend in another currency than the orders' is shown on its own, never added in.
 */
export function AdsFunnelStrip({
  funnel,
  touch,
  range,
  syncedAt,
  live = false,
  syncErrors = [],
  noAccounts = false,
}: {
  funnel: AdsFunnel;
  touch: AttributionModel;
  range: { since: string; until: string };
  /** When Meta's stored daily numbers were last refreshed (null: not yet). */
  syncedAt: Date | null;
  /** Spend read live from Meta just now (the Meta Ads dashboard), not from the stored days. */
  live?: boolean;
  syncErrors?: string[];
  /** No Meta ad account is linked (or the viewer can't see one). */
  noAccounts?: boolean;
}) {
  const { crm, spend } = funnel;
  const cur = spend?.currency ?? crm.currency;
  const fromAds = (n: number) => `${formatCount(n)} from Meta ads`;
  const spendHint = funnel.otherSpend.length
    ? `Also ${funnel.otherSpend.map((g) => formatAdMoney(g.spend, g.currency)).join(", ")} (not added: other currency)`
    : live
      ? "Meta, read just now"
      : noAccounts && !spend
        ? "No Meta ad account linked"
      : syncedAt
        ? `Meta · updated ${ago(syncedAt)}`
        : "Meta · waiting for the first sync";
  const roasHint =
    funnel.roasAll != null
      ? `${formatRoas(funnel.roasAll)} on all revenue`
      : spend && spend.currency.toUpperCase() !== crm.currency.toUpperCase()
        ? `Orders are in ${crm.currency}, ads spend in ${spend.currency}`
        : "No Meta spend to compare";
  return (
    <Card data-ads-funnel="">
      <CardHeader
        title="Ads to revenue"
        description={`Meta's spend next to the leads, appointments and sales recorded here${range.since ? `, ${formatRange(range.since, range.until)}` : ""}. “From Meta ads” uses the ${ATTRIBUTION_MODELS[touch].toLowerCase()}: ${touch === "first" ? "the first ad click the tracker saw" : "the latest one"} (fbclid or a Facebook / Instagram UTM source).`}
        actions={<AdsTouchToggle touch={touch} />}
      />
      <CardBody>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
          <StatTile label="Ad spend" value={formatAdMoney(spend?.spend ?? 0, cur)} hint={spendHint} />
          <StatTile label="Leads" value={formatCount(crm.leads)} hint={`${fromAds(crm.leadsFromAds)} · Meta reports ${formatCount(spend?.metaLeads ?? 0)}`} />
          <StatTile label="Appointments" value={formatCount(crm.booked)} hint={`${fromAds(crm.bookedFromAds)} · ${formatCount(crm.showed)} showed`} />
          <StatTile label="Sales" value={formatCount(crm.sales)} hint={`${fromAds(crm.salesFromAds)} · Meta reports ${formatCount(spend?.metaPurchases ?? 0)}`} />
          <StatTile label="Revenue" value={formatMoney(crm.revenue, crm.currency)} hint={`${formatMoney(crm.revenueFromAds, crm.currency)} from Meta ads, before refunds`} />
          <StatTile label="Cost per lead" value={formatAdMoney(funnel.costPerLead, cur)} hint={funnel.costPerMetaLead != null ? `${formatAdMoney(funnel.costPerMetaLead, cur)} per lead Meta reports` : "Spend ÷ leads from Meta ads"} />
          <StatTile label="Cost per booking" value={formatAdMoney(funnel.costPerBooking, cur)} hint="Spend ÷ appointments from Meta ads" />
          <StatTile label="CAC" value={formatAdMoney(funnel.cac, cur)} hint={`Spend ÷ ${formatCount(crm.customersFromAds)} paying ${crm.customersFromAds === 1 ? "customer" : "customers"} from Meta ads`} />
          <StatTile label="True ROAS" value={formatRoas(funnel.trueRoas)} hint={roasHint} />
          <StatTile label="Won deals" value={formatCount(crm.wonDeals)} hint={`${formatMoney(crm.wonValue, crm.currency)} · ${fromAds(crm.wonDealsFromAds)}`} />
        </div>
        {syncErrors.length ? <p className="mt-3 text-xs text-warning">Meta's daily numbers couldn't be updated: {syncErrors[0]}</p> : null}
      </CardBody>
    </Card>
  );
}
