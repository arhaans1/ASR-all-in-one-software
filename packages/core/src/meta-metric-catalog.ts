/**
 * The Meta Ads metric catalog (docs/META_ADS.md "Metrics, cards and columns"): every number the Meta Ads pages can
 * show as a KPI card or a table column, Meta's stored daily numbers and the CRM's results from Meta ads alike, in six
 * categories, with how each is worked out and shown. The same definitions serve the Overview's cards (account totals),
 * the Campaigns / Ad sets / Ads tables (one row each) and the MCP tools. Built-in presets and saved views are lists of
 * these ids. Safe to import in the browser (no database).
 *
 * Money: Meta's amounts are in the ad account's currency (major units); the CRM's (revenue, won value) in the orders'
 * currency, minor units. Nothing in different currencies is added or divided: a cost or ROAS that would mix them is
 * empty (—).
 */
import { formatAdMoney, formatCount, formatPercent, formatRoas } from "./meta-ads-metrics";

export const META_METRIC_CATEGORIES = {
  delivery: "Delivery",
  engagement: "Engagement",
  video: "Video",
  meta_conversions: "Meta conversions",
  crm: "CRM & Revenue",
  unit: "Unit economics",
} as const;
export type MetaMetricCategory = keyof typeof META_METRIC_CATEGORIES;

/** money: Meta's currency; crm_money: the CRM's (minor units in, shown in major); percent; roas ("4.00x"); count; decimal. */
export type MetaMetricFormat = "money" | "crm_money" | "count" | "decimal" | "percent" | "roas";

/** What a value is worked out from: an account's totals or one campaign, ad set or ad. */
export type MetaMetricInput = {
  /** Meta's currency (spend, costs) and the CRM's (revenue, won value). */
  currency: string;
  crmCurrency: string;
  spend: number;
  impressions: number;
  /** Daily reach added up (Meta's reach over several days can't be added exactly). */
  reach: number;
  clicks: number;
  linkClicks: number;
  outboundClicks: number;
  uniqueOutboundClicks: number;
  metaLeads: number;
  metaPurchases: number;
  /** Meta's purchase value, Meta's currency (major units). */
  metaPurchaseValue: number;
  video: { plays3s: number; p25: number; p50: number; p75: number; p100: number; thruplay: number };
  /** The CRM's results from Meta ads (by the attribution model); revenue and wonValue in minor units. */
  crm: { leads: number; booked: number; showed: number; sales: number; customers: number; revenue: number; wonDeals: number; wonValue: number };
};

export type MetaMetricDef = {
  id: string;
  label: string;
  category: MetaMetricCategory;
  format: MetaMetricFormat;
  /** One line on what it is, shown under a card and in the customise panel. */
  description: string;
  /** Costs: lower is better (sorts cheapest first). */
  lowerIsBetter?: boolean;
  value: (m: MetaMetricInput) => number | null;
};

const per = (amount: number, count: number) => (amount > 0 && count > 0 ? amount / count : null);
const pct = (part: number, whole: number) => (whole > 0 ? (part / whole) * 100 : null);
const sameCurrency = (m: MetaMetricInput) => m.currency.toUpperCase() === m.crmCurrency.toUpperCase();

const def = (id: string, label: string, category: MetaMetricCategory, format: MetaMetricFormat, description: string, value: MetaMetricDef["value"], lowerIsBetter = false): MetaMetricDef => ({
  id,
  label,
  category,
  format,
  description,
  value,
  ...(lowerIsBetter ? { lowerIsBetter } : {}),
});

/** Every metric, in catalog order (category by category). */
export const META_METRICS: readonly MetaMetricDef[] = [
  // Delivery
  def("spend", "Spend", "delivery", "money", "Amount spent, as Meta reports it", (m) => m.spend),
  def("impressions", "Impressions", "delivery", "count", "Times the ads were on screen", (m) => m.impressions),
  def("reach", "Reach", "delivery", "count", "People reached, each day's added up", (m) => m.reach),
  def("frequency", "Frequency", "delivery", "decimal", "Impressions ÷ reach", (m) => (m.reach > 0 ? m.impressions / m.reach : null)),
  def("cpm", "CPM", "delivery", "money", "Spend per 1,000 impressions", (m) => (m.impressions > 0 ? (m.spend / m.impressions) * 1000 : null), true),
  // Engagement
  def("clicks", "Clicks", "engagement", "count", "All clicks on the ads", (m) => m.clicks),
  def("link_clicks", "Link clicks", "engagement", "count", "Clicks on the ads' links", (m) => m.linkClicks),
  def("outbound_clicks", "Outbound clicks", "engagement", "count", "Clicks that left Facebook or Instagram", (m) => m.outboundClicks),
  def("unique_outbound_clicks", "Unique outbound clicks", "engagement", "count", "People who clicked out, each day's added up", (m) => m.uniqueOutboundClicks),
  def("ctr", "CTR", "engagement", "percent", "Clicks ÷ impressions", (m) => pct(m.clicks, m.impressions)),
  def("unique_outbound_ctr", "Unique outbound CTR", "engagement", "percent", "Unique outbound clicks ÷ reach", (m) => pct(m.uniqueOutboundClicks, m.reach)),
  def("cpc", "CPC", "engagement", "money", "Spend per link click", (m) => per(m.spend, m.linkClicks), true),
  // Video
  def("video_3s_views", "3-second views", "video", "count", "Video plays of 3 seconds or more", (m) => m.video.plays3s),
  def("hook_rate", "Hook rate", "video", "percent", "3-second views ÷ impressions", (m) => pct(m.video.plays3s, m.impressions)),
  def("p25_rate", "25% watched", "video", "percent", "Watched to 25% ÷ 3-second views", (m) => pct(m.video.p25, m.video.plays3s)),
  def("p50_rate", "50% watched", "video", "percent", "Watched to 50% ÷ 3-second views", (m) => pct(m.video.p50, m.video.plays3s)),
  def("p75_rate", "75% watched", "video", "percent", "Watched to 75% ÷ 3-second views", (m) => pct(m.video.p75, m.video.plays3s)),
  def("p100_rate", "100% watched", "video", "percent", "Watched to the end ÷ 3-second views", (m) => pct(m.video.p100, m.video.plays3s)),
  def("thruplay_rate", "ThruPlay rate", "video", "percent", "ThruPlays (15 s or the whole video) ÷ 3-second views", (m) => pct(m.video.thruplay, m.video.plays3s)),
  // Meta conversions (what the pixel and lead forms report)
  def("meta_leads", "Meta leads", "meta_conversions", "count", "Leads Meta reports (pixel and lead forms)", (m) => m.metaLeads),
  def("cost_per_meta_lead", "Cost per Meta lead", "meta_conversions", "money", "Spend ÷ Meta leads", (m) => per(m.spend, m.metaLeads), true),
  def("meta_purchases", "Meta purchases", "meta_conversions", "count", "Purchases Meta reports", (m) => m.metaPurchases),
  def("meta_purchase_value", "Meta purchase value", "meta_conversions", "money", "Purchase value Meta reports", (m) => m.metaPurchaseValue),
  def("meta_roas", "Meta ROAS", "meta_conversions", "roas", "Meta purchase value ÷ spend", (m) => (m.spend > 0 ? m.metaPurchaseValue / m.spend : null)),
  // CRM & Revenue (the app's own records from Meta ads, by first or last touch)
  def("crm_leads", "CRM leads", "crm", "count", "New contacts from Meta ads", (m) => m.crm.leads),
  def("booked", "Booked", "crm", "count", "Appointments booked from Meta ads", (m) => m.crm.booked),
  def("showed", "Showed", "crm", "count", "Appointments from Meta ads marked showed", (m) => m.crm.showed),
  def("show_rate", "Show rate", "crm", "percent", "Showed ÷ booked", (m) => pct(m.crm.showed, m.crm.booked)),
  def("sales", "Sales", "crm", "count", "Paid orders from Meta ads", (m) => m.crm.sales),
  def("customers", "Customers", "crm", "count", "Paying customers from Meta ads", (m) => m.crm.customers),
  def("revenue", "Revenue", "crm", "crm_money", "Paid orders from Meta ads, before refunds", (m) => m.crm.revenue),
  def("won_deals", "Won deals", "crm", "count", "Deals won from Meta ads", (m) => m.crm.wonDeals),
  def("won_value", "Won value", "crm", "crm_money", "Won deals' value from Meta ads", (m) => m.crm.wonValue),
  // Unit economics (Meta's spend ÷ the CRM's results)
  def("cpl", "CPL", "unit", "money", "Spend ÷ CRM leads", (m) => per(m.spend, m.crm.leads), true),
  def("cost_per_booking", "Cost per booking", "unit", "money", "Spend ÷ appointments booked", (m) => per(m.spend, m.crm.booked), true),
  def("cac", "CAC", "unit", "money", "Spend ÷ paying customers", (m) => per(m.spend, m.crm.customers), true),
  def("true_roas", "True ROAS", "unit", "roas", "CRM revenue ÷ spend (same currency only)", (m) => (sameCurrency(m) && m.spend > 0 ? m.crm.revenue / 100 / m.spend : null)),
];

const BY_ID = new Map(META_METRICS.map((d) => [d.id, d]));
export const META_METRIC_IDS = META_METRICS.map((d) => d.id);
export const metaMetric = (id: string): MetaMetricDef | undefined => BY_ID.get(id);

/** Known ids only, each once, in the given order, at most `max`. */
export function cleanMetricIds(ids: readonly unknown[] | null | undefined, max = 40): string[] {
  const out: string[] = [];
  for (const id of ids ?? []) if (typeof id === "string" && BY_ID.has(id) && !out.includes(id)) out.push(id);
  return out.slice(0, max);
}

/** A comma list from an address (`?cards=spend,cpl`), cleaned; null when absent or nothing is left. */
export function metricIdsParam(v: string | null | undefined, max = 40): string[] | null {
  if (!v) return null;
  const ids = cleanMetricIds(v.split(",").map((s) => s.trim()), max);
  return ids.length ? ids : null;
}

export function metricValue(id: string, m: MetaMetricInput): number | null {
  const d = BY_ID.get(id);
  const v = d ? d.value(m) : null;
  return v == null || !Number.isFinite(v) ? null : v;
}

/** A value as the pages show it (— when empty). */
export function formatMetric(id: string, value: number | null, m: Pick<MetaMetricInput, "currency" | "crmCurrency">): string {
  const d = BY_ID.get(id);
  if (!d || value == null) return "—";
  switch (d.format) {
    case "money":
      return formatAdMoney(value, m.currency);
    case "crm_money":
      return formatAdMoney(value / 100, m.crmCurrency);
    case "percent":
      return formatPercent(value, d.category === "video" ? 1 : 2);
    case "roas":
      return formatRoas(value);
    case "decimal":
      return Number.isFinite(value) ? value.toFixed(2) : "—";
    default:
      return formatCount(value);
  }
}

// ── Presets ───────────────────────────────────────────────────────────────────────────────────────────────────────────

/** A set of KPI cards (Overview) and table columns (Campaigns, Ad sets, Ads). */
export type MetaViewLayout = { cards: string[]; columns: string[] };

export type MetaViewPreset = MetaViewLayout & { key: string; name: string; description: string };

export const MAX_CARDS = 16;
export const MAX_COLUMNS = 24;

/** Built-in presets, one click each. `standard` is what the pages show when nothing else is chosen. */
export const META_VIEW_PRESETS: readonly MetaViewPreset[] = [
  {
    key: "standard",
    name: "Standard",
    description: "Spend, leads, appointments, sales and what each costs",
    cards: ["spend", "crm_leads", "booked", "sales", "revenue", "cpl", "cost_per_booking", "cac", "true_roas", "won_deals"],
    columns: ["spend", "impressions", "reach", "clicks", "ctr", "unique_outbound_ctr", "cpm", "meta_leads", "crm_leads", "booked", "showed", "sales", "revenue", "cpl", "cost_per_booking", "cac", "true_roas"],
  },
  {
    key: "call_funnel",
    name: "Call funnel / Lead gen",
    description: "Leads to booked calls to shows to sales",
    cards: ["spend", "crm_leads", "cpl", "booked", "cost_per_booking", "showed", "show_rate", "sales", "cac", "true_roas"],
    columns: ["spend", "cpm", "unique_outbound_ctr", "meta_leads", "cost_per_meta_lead", "crm_leads", "cpl", "booked", "cost_per_booking", "showed", "show_rate", "sales", "revenue", "true_roas"],
  },
  {
    key: "ecommerce",
    name: "E-commerce / Low-ticket",
    description: "Purchases, revenue, CAC and ROAS (Meta's and the CRM's)",
    cards: ["spend", "revenue", "true_roas", "sales", "cac", "meta_purchases", "meta_purchase_value", "meta_roas", "cpm", "unique_outbound_ctr"],
    columns: ["spend", "impressions", "cpm", "link_clicks", "cpc", "unique_outbound_ctr", "meta_purchases", "meta_purchase_value", "meta_roas", "sales", "customers", "revenue", "cac", "true_roas"],
  },
  {
    key: "creative_testing",
    name: "Creative testing",
    description: "Hook and hold rates, click-through and cost per lead",
    cards: ["spend", "cpm", "ctr", "unique_outbound_ctr", "hook_rate", "p50_rate", "thruplay_rate", "crm_leads", "cpl", "true_roas"],
    columns: ["spend", "impressions", "cpm", "ctr", "unique_outbound_ctr", "cpc", "hook_rate", "p25_rate", "p50_rate", "p75_rate", "p100_rate", "thruplay_rate", "crm_leads", "cpl"],
  },
  {
    key: "executive",
    name: "Executive summary",
    description: "The few numbers that matter: spend, revenue, ROAS, CAC",
    cards: ["spend", "revenue", "true_roas", "cac", "sales", "crm_leads"],
    columns: ["spend", "crm_leads", "cpl", "sales", "revenue", "cac", "true_roas"],
  },
];

export const metaViewPreset = (key: string | null | undefined): MetaViewPreset | undefined => META_VIEW_PRESETS.find((p) => p.key === key);
export const STANDARD_VIEW: MetaViewPreset = META_VIEW_PRESETS[0]!;
