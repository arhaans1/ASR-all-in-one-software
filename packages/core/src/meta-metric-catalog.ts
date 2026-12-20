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
import { evalFormula, parseFormula, type FormulaNode } from "./meta-formula";
import { formatAdMoney, formatCount, formatPercent, formatRoas } from "./meta-ads-metrics";

export const META_METRIC_CATEGORIES = {
  delivery: "Delivery",
  engagement: "Engagement",
  video: "Video",
  meta_conversions: "Meta conversions",
  crm: "CRM & Revenue",
  unit: "Unit economics",
  custom: "Custom metrics",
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
  /** Adds to cart Meta reports. */
  metaAddToCart: number;
  video: { plays3s: number; p25: number; p50: number; p75: number; p100: number; thruplay: number };
  /** The CRM's results from Meta ads (by the attribution model); every value in minor units. */
  crm: MetaCrmInput;
};

/**
 * The CRM's results from Meta ads. Leads, bookings, shows and sales are counted when they happened in the range; won
 * deals when they were won in it; new, open and lost deals and stages are the deals added in the range (where those
 * deals are now). Values in the CRM currency, minor units.
 */
export type MetaCrmInput = {
  leads: number;
  booked: number;
  showed: number;
  /** Appointments that took place in the range and were marked no-show. */
  noShows: number;
  sales: number;
  customers: number;
  revenue: number;
  wonDeals: number;
  wonValue: number;
  /** Deals added in the range, and of those the ones still open and the ones lost (or abandoned). */
  newDeals: number;
  newDealValue: number;
  openDeals: number;
  openValue: number;
  lostDeals: number;
  lostValue: number;
  /** Deals added in the range that reached each pipeline stage (or a later one, or were won), by stage key. */
  stages?: Record<string, { deals: number; value: number }>;
};

export const emptyMetaCrm = (): MetaCrmInput => ({ leads: 0, booked: 0, showed: 0, noShows: 0, sales: 0, customers: 0, revenue: 0, wonDeals: 0, wonValue: 0, newDeals: 0, newDealValue: 0, openDeals: 0, openValue: 0, lostDeals: 0, lostValue: 0 });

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
  def("meta_add_to_cart", "Meta add to carts", "meta_conversions", "count", "Adds to cart Meta reports", (m) => m.metaAddToCart),
  def("cost_per_add_to_cart", "Cost per add to cart", "meta_conversions", "money", "Spend ÷ Meta add to carts", (m) => per(m.spend, m.metaAddToCart), true),
  def("meta_aov", "Meta AOV", "meta_conversions", "money", "Meta purchase value ÷ Meta purchases", (m) => per(m.metaPurchaseValue, m.metaPurchases)),
  // CRM & Revenue (the app's own records from Meta ads, by first or last touch)
  def("crm_leads", "CRM leads", "crm", "count", "New contacts from Meta ads", (m) => m.crm.leads),
  def("booked", "Booked", "crm", "count", "Appointments booked from Meta ads", (m) => m.crm.booked),
  def("showed", "Showed", "crm", "count", "Appointments from Meta ads marked showed", (m) => m.crm.showed),
  def("show_rate", "Show rate", "crm", "percent", "Showed ÷ booked", (m) => pct(m.crm.showed, m.crm.booked)),
  def("no_shows", "No-shows", "crm", "count", "Appointments from Meta ads marked no-show", (m) => m.crm.noShows, true),
  def("no_show_rate", "No-show rate", "crm", "percent", "No-shows ÷ (showed + no-shows)", (m) => pct(m.crm.noShows, m.crm.showed + m.crm.noShows), true),
  def("sales", "Sales", "crm", "count", "Paid orders from Meta ads", (m) => m.crm.sales),
  def("customers", "Customers", "crm", "count", "Paying customers from Meta ads", (m) => m.crm.customers),
  def("revenue", "Revenue", "crm", "crm_money", "Paid orders from Meta ads, before refunds", (m) => m.crm.revenue),
  def("aov", "AOV", "crm", "crm_money", "Average order value: revenue ÷ sales", (m) => per(m.crm.revenue, m.crm.sales)),
  def("new_deals", "New deals", "crm", "count", "Deals added for contacts from Meta ads", (m) => m.crm.newDeals),
  def("new_deal_value", "New deal value", "crm", "crm_money", "Those deals' value", (m) => m.crm.newDealValue),
  def("open_deals", "Open deals", "crm", "count", "New deals still open", (m) => m.crm.openDeals),
  def("open_value", "Open deal value", "crm", "crm_money", "New deals still open: their value", (m) => m.crm.openValue),
  def("lost_deals", "Lost deals", "crm", "count", "New deals lost or abandoned", (m) => m.crm.lostDeals, true),
  def("lost_value", "Lost deal value", "crm", "crm_money", "New deals lost or abandoned: their value", (m) => m.crm.lostValue, true),
  def("won_deals", "Won deals", "crm", "count", "Deals won from Meta ads", (m) => m.crm.wonDeals),
  def("won_value", "Won value", "crm", "crm_money", "Won deals' value from Meta ads", (m) => m.crm.wonValue),
  def("avg_deal_value", "Average deal value", "crm", "crm_money", "Won value ÷ won deals", (m) => per(m.crm.wonValue, m.crm.wonDeals)),
  def("close_rate", "Close rate", "crm", "percent", "Won deals ÷ appointments showed", (m) => pct(m.crm.wonDeals, m.crm.showed)),
  // Unit economics (Meta's spend ÷ the CRM's results)
  def("cpl", "CPL", "unit", "money", "Spend ÷ CRM leads", (m) => per(m.spend, m.crm.leads), true),
  def("cost_per_booking", "Cost per booking", "unit", "money", "Spend ÷ appointments booked", (m) => per(m.spend, m.crm.booked), true),
  def("cost_per_show", "Cost per show", "unit", "money", "Spend ÷ appointments showed", (m) => per(m.spend, m.crm.showed), true),
  def("cac", "CAC", "unit", "money", "Spend ÷ paying customers", (m) => per(m.spend, m.crm.customers), true),
  def("true_roas", "True ROAS", "unit", "roas", "CRM revenue ÷ spend (same currency only)", (m) => (sameCurrency(m) && m.spend > 0 ? m.crm.revenue / 100 / m.spend : null)),
];

const BY_ID = new Map(META_METRICS.map((d) => [d.id, d]));
export const META_METRIC_IDS = META_METRICS.map((d) => d.id);
export const metaMetric = (id: string): MetaMetricDef | undefined => BY_ID.get(id);

/** A custom metric's id (its key): `cm_` and 6 to 16 lowercase letters or digits. */
export const CUSTOM_METRIC_KEY = /^cm_[a-z0-9]{6,16}$/;
export const isCustomMetricKey = (v: unknown): v is string => typeof v === "string" && CUSTOM_METRIC_KEY.test(v);

/**
 * Catalog ids and custom metric keys only, each once, in the given order, at most `max`. A custom key is kept even when
 * the person can't see that metric (it may be someone else's): pages skip what they can't show.
 */
export function cleanMetricIds(ids: readonly unknown[] | null | undefined, max = 40): string[] {
  const out: string[] = [];
  for (const id of ids ?? []) if (typeof id === "string" && (BY_ID.has(id) || isCustomMetricKey(id)) && !out.includes(id)) out.push(id);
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
  return formatMetricDef(BY_ID.get(id), value, m);
}

export function formatMetricDef(d: MetaMetricDef | undefined, value: number | null, m: Pick<MetaMetricInput, "currency" | "crmCurrency">): string {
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

// ── Custom metrics ────────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * A custom formula metric (docs/META_ADS.md "Custom metrics"), saved per client account for the person or the team
 * (meta_ads_custom_metrics). Its formula uses catalog ids and pipeline stage variables (`stage_<key>` deals,
 * `stage_<key>_value` their value), never other custom metrics. In a formula, percentages are fractions (25% is 0.25)
 * and every amount is in major units (₹5,000 is 5000), so numbers typed in mean what they say; the result is in the
 * chosen format: money (Meta's currency), crm_money (the CRM's), percent (a fraction, shown ×100), roas, count or decimal.
 */
export type MetaCustomMetric = {
  /** Its id in views, columns and the address: `cm_…`. */
  key: string;
  name: string;
  formula: string;
  format: MetaMetricFormat;
  lowerIsBetter: boolean;
  description: string;
};

export const META_METRIC_FORMATS: Record<MetaMetricFormat, string> = {
  money: "Money (ad account currency)",
  crm_money: "Money (CRM currency)",
  count: "Count",
  percent: "Percent",
  decimal: "Decimal",
  roas: "ROAS (×)",
};
export const isMetaMetricFormat = (v: unknown): v is MetaMetricFormat => typeof v === "string" && v in META_METRIC_FORMATS;

/** A pipeline stage's variables: deals added in the range that reached it, and their value. */
export const STAGE_VARIABLE = /^stage_([0-9a-f]{8})(_value)?$/;
export const stageKey = (stageId: string) => stageId.replace(/-/g, "").slice(0, 8).toLowerCase();

/** What a formula variable is worth: the metric's value, percentages as fractions, CRM money in major units. */
export function formulaVariable(id: string, m: MetaMetricInput): { value: number | null; money: "meta" | "crm" | null } {
  const stage = STAGE_VARIABLE.exec(id);
  if (stage) {
    const s = m.crm.stages?.[stage[1]!];
    return stage[2] ? { value: (s?.value ?? 0) / 100, money: "crm" } : { value: s?.deals ?? 0, money: null };
  }
  const d = BY_ID.get(id);
  if (!d) return { value: null, money: null };
  const v = metricValue(id, m);
  if (v == null) return { value: null, money: null };
  if (d.format === "percent") return { value: v / 100, money: null };
  if (d.format === "crm_money") return { value: v / 100, money: "crm" };
  return { value: v, money: d.format === "money" ? "meta" : null };
}

export type FormulaCheck = { ok: true; node: FormulaNode; vars: string[] } | { ok: false; error: string };

/** Parses a formula and checks every name in it is a catalog metric or a stage variable. */
export function checkFormula(formula: string): FormulaCheck {
  const parsed = parseFormula(formula);
  if (!parsed.ok) return parsed;
  const custom = parsed.vars.find((v) => v.startsWith("cm_"));
  if (custom) return { ok: false, error: `“${custom}” is a custom metric: a formula can only use the catalog's metrics` };
  const unknown = parsed.vars.find((v) => !BY_ID.has(v) && !STAGE_VARIABLE.test(v));
  if (unknown) return { ok: false, error: `“${unknown}” isn't a metric. Use ids like meta_add_to_cart, booked, aov or a stage's variable` };
  return parsed;
}

/** Works a formula out for an account's totals or one row; null when it can't be (no value, ÷ 0, mixed currencies). */
export function evalCustomMetric(c: Pick<MetaCustomMetric, "formula" | "format">, m: MetaMetricInput, checked?: FormulaCheck): number | null {
  const parsed = checked ?? checkFormula(c.formula);
  if (!parsed.ok) return null;
  let meta = false;
  let crm = false;
  const result = evalFormula(parsed.node, (id) => {
    const v = formulaVariable(id, m);
    if (v.money === "meta") meta = true;
    if (v.money === "crm") crm = true;
    return v.value;
  });
  // Amounts in two currencies can't be added or divided.
  if (result == null || (meta && crm && m.currency.toUpperCase() !== m.crmCurrency.toUpperCase())) return null;
  // As the catalog keeps them: percentages ×100, CRM money in minor units.
  return c.format === "percent" || c.format === "crm_money" ? result * 100 : result;
}

/** A custom metric as a catalog entry ("Custom metrics"). */
export function customMetricDef(c: MetaCustomMetric): MetaMetricDef {
  const checked = checkFormula(c.formula);
  return {
    id: c.key,
    label: c.name,
    category: "custom",
    format: c.format,
    description: c.description || c.formula,
    ...(c.lowerIsBetter ? { lowerIsBetter: true } : {}),
    value: (m) => evalCustomMetric(c, m, checked),
  };
}

/** The catalog with an account's custom metrics (the ones the person can see) added. */
export type MetricCatalog = {
  defs: readonly MetaMetricDef[];
  get: (id: string) => MetaMetricDef | undefined;
  value: (id: string, m: MetaMetricInput) => number | null;
  format: (id: string, value: number | null, m: Pick<MetaMetricInput, "currency" | "crmCurrency">) => string;
  /** Ids it can show, each once, at most `max`. */
  shown: (ids: readonly string[], max?: number) => string[];
};

export function metricCatalog(custom: readonly MetaCustomMetric[] = []): MetricCatalog {
  const extra = custom.map(customMetricDef);
  const byId = new Map<string, MetaMetricDef>([...BY_ID, ...extra.map((d) => [d.id, d] as const)]);
  const get = (id: string) => byId.get(id);
  return {
    defs: [...META_METRICS, ...extra],
    get,
    value: (id, m) => {
      const v = byId.get(id)?.value(m) ?? null;
      return v == null || !Number.isFinite(v) ? null : v;
    },
    format: (id, value, m) => formatMetricDef(byId.get(id), value, m),
    shown: (ids, max = 40) => [...new Set(ids)].filter((id) => byId.has(id)).slice(0, max),
  };
}

/** Does any of these ids need pipeline stage counts (a custom metric whose formula uses a stage variable)? */
export function needsStageCounts(ids: readonly string[], custom: readonly MetaCustomMetric[]): boolean {
  return custom.some((c) => ids.includes(c.key) && /\bstage_[0-9a-f]{8}/i.test(c.formula));
}

/** One-click leakage and lost-money templates for the custom metric builder. */
export type MetaCustomMetricTemplate = Omit<MetaCustomMetric, "key"> & { id: string };
export const META_CUSTOM_METRIC_TEMPLATES: readonly MetaCustomMetricTemplate[] = [
  {
    id: "abandoned_carts",
    name: "Abandoned carts",
    formula: "meta_add_to_cart - meta_purchases",
    format: "count",
    lowerIsBetter: true,
    description: "Add to carts that didn't become a purchase (Meta's numbers)",
  },
  {
    id: "money_lost_carts",
    name: "Money lost on abandoned carts",
    formula: "(meta_add_to_cart - meta_purchases) * aov",
    format: "crm_money",
    lowerIsBetter: true,
    description: "Abandoned carts × average order value. Put your own order value in place of aov, e.g. * 1999",
  },
  {
    id: "money_lost_no_shows",
    name: "Money lost on no-shows",
    formula: "(booked - showed) * close_rate * avg_deal_value",
    format: "crm_money",
    lowerIsBetter: true,
    description: "Booked calls that didn't show × close rate × average deal value. Or use a value per no-show, e.g. * 5000",
  },
  {
    id: "money_lost_deals",
    name: "Money lost on lost deals",
    formula: "lost_value",
    format: "crm_money",
    lowerIsBetter: true,
    description: "New deals from Meta ads that were lost or abandoned: their value",
  },
  {
    id: "unconverted_pipeline",
    name: "Unconverted pipeline value",
    formula: "open_value + lost_value",
    format: "crm_money",
    lowerIsBetter: true,
    description: "New deals from Meta ads not won (still open, e.g. proposals sent, or lost): their value",
  },
];
