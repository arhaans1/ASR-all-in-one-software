import { combinedAdSpend, formatAdMoney, formatCount, formatMoney, formatRoas, type AdsFunnel, type GoogleAdsFunnel } from "@asr/core";
import { StatTile } from "@/components/charts";
import { Card, CardBody, CardHeader } from "@/components/ui";

const ago = (d: Date) => {
  const m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60_000));
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 48 * 60 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/**
 * Google Ads (with YouTube) next to the Meta strip in Reporting → Ads to revenue (docs/GOOGLE_ADS.md "Ads to revenue"):
 * Google's spend, its leads, bookings and sales by ad touch (gclid / gbraid / wbraid or a Google / YouTube UTM source),
 * and Meta + Google together. Only amounts in the orders' currency are added up; other currencies are shown apart.
 */
export function GoogleAdsStrip({ google, meta, syncedAt, syncErrors = [] }: { google: GoogleAdsFunnel; meta: AdsFunnel | null; syncedAt: Date | null; syncErrors?: string[] }) {
  const { crm, spend } = google;
  const cur = spend?.currency ?? crm.currency;
  const fromAds = (n: number) => `${formatCount(n)} from Google ads`;
  const spendHint = google.otherSpend.length
    ? `Also ${google.otherSpend.map((g) => formatAdMoney(g.cost, g.currency)).join(", ")} (not added: other currency)`
    : syncedAt
      ? `Google · updated ${ago(syncedAt)}`
      : "Google · waiting for the first sync";
  const all = meta
    ? combinedAdSpend(
        crm.currency,
        [meta.spend, ...meta.otherSpend].filter((g): g is NonNullable<typeof g> => !!g).map((g) => ({ currency: g.currency, spend: g.spend })),
        [spend, ...google.otherSpend].filter((g): g is NonNullable<typeof g> => !!g),
        { meta: meta.crm.revenueFromAds, google: crm.revenueFromAds },
      )
    : null;
  return (
    <Card data-google-ads-funnel="">
      <CardHeader title="Google Ads and YouTube" description="Google's spend (Search, Display, Performance Max, YouTube) next to the leads and sales recorded here, with the same dates and touch." />
      <CardBody>
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
          <StatTile label="Google spend" value={formatAdMoney(spend?.cost ?? 0, cur)} hint={spendHint} />
          <StatTile label="YouTube spend" value={formatAdMoney(spend?.videoCost ?? 0, cur)} hint={`${formatCount(spend?.videoViews ?? 0)} TrueView views`} />
          <StatTile label="Leads from Google" value={formatCount(crm.leadsFromAds)} hint={`Google reports ${formatCount(spend?.conversions ?? 0)} conversions`} />
          <StatTile label="Sales from Google" value={formatCount(crm.salesFromAds)} hint={`${formatMoney(crm.revenueFromAds, crm.currency)} revenue, before refunds`} />
          <StatTile label="True ROAS" value={formatRoas(google.trueRoas)} hint={spend && spend.currency.toUpperCase() !== crm.currency.toUpperCase() ? `Orders are in ${crm.currency}, Google spends in ${spend.currency}` : "Revenue from Google ads ÷ Google spend"} />
          <StatTile label="Cost per lead" value={formatAdMoney(google.costPerLead, cur)} hint="Google spend ÷ leads from Google ads" />
          <StatTile label="Cost per booking" value={formatAdMoney(google.costPerBooking, cur)} hint={`${fromAds(crm.bookedFromAds)}`} />
          <StatTile label="CAC" value={formatAdMoney(google.cac, cur)} hint={`Spend ÷ ${formatCount(crm.customersFromAds)} paying ${crm.customersFromAds === 1 ? "customer" : "customers"} from Google ads`} />
          {all ? (
            <>
              <StatTile label={`All ads spend (${all.currency})`} value={formatAdMoney(all.total, all.currency)} hint={`Meta ${formatAdMoney(all.meta, all.currency)} + Google ${formatAdMoney(all.google, all.currency)}`} />
              <StatTile label="Blended ROAS" value={formatRoas(all.blendedRoas)} hint="Revenue from Meta and Google ads ÷ their spend" />
            </>
          ) : null}
        </div>
        {syncErrors.length ? <p className="mt-3 text-xs text-warning">Google&apos;s daily numbers couldn&apos;t be updated: {syncErrors[0]}</p> : null}
      </CardBody>
    </Card>
  );
}
