import type { UserTx } from "@asr/db";
import { AdsError, buildAdsReport, listAgencyMetaLinks, mapLimit, metaConnectionStatus, type MetaClient } from "./meta-ads";
import { configFromAccount, listAgencyMetaAdAccounts, metaAccountClient } from "./meta-ad-accounts";
import { appRoas, metaAppResultsMany, metaClientState, type MetaAppResults, type MetaClientState } from "./meta-ads-agency";
import { combineAdsReports, type AdsReport, type DateSelection, type ResultType } from "./meta-ads-metrics";
import { listSubAccounts } from "./tenancy";

/**
 * The agency's all-clients summary (docs/META_ADS.md "All clients"): for one date range, every client account's
 * Meta spend and results (all its linked ad accounts, one line per currency) next to the leads, sales and revenue
 * recorded in the app, with ROAS from real orders. Amounts in different currencies are never added together.
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Fetch = typeof fetch;

/** One currency's Meta numbers. */
export type AgencyAdsCurrency = {
  currency: string;
  spend: number;
  results: number;
  costPerResult: number | null;
  impressions: number;
  /** What the results count, when every account in the group counts the same thing. */
  resultType: ResultType;
};

export type AgencyAdsClient = {
  subAccountId: string;
  name: string;
  state: MetaClientState;
  accounts: { id: string; name: string }[];
  /** Most spend first. */
  meta: AgencyAdsCurrency[];
  /** Ad accounts Meta refused (expired token, no access, rate limit). */
  errors: { name: string; error: string }[];
  app: MetaAppResults;
  /** Meta spend in the orders' currency (null when nothing was spent in it). */
  spendForOrders: number | null;
  /** The app's revenue from ads ÷ that spend, and on all revenue. */
  roasFromAds: number | null;
  roas: number | null;
  /** Leads from ads ÷ that spend. */
  costPerLeadFromAds: number | null;
};

export type AgencyAdsSummary = {
  range: { since: string; until: string };
  /** Client accounts with at least one ad account the person can see, most spend first. */
  clients: AgencyAdsClient[];
  /** Client accounts with no ad account linked (or none the person can see). */
  unlinked: { subAccountId: string; name: string }[];
  /** Meta across every client, one line per currency. */
  meta: AgencyAdsCurrency[];
  /** The app across every client: leads, and sales and revenue per orders' currency with ROAS against that currency's spend. */
  app: {
    leads: number;
    leadsFromAds: number;
    byCurrency: { currency: string; sales: number; salesFromAds: number; revenue: number; revenueFromAds: number; spend: number | null; roasFromAds: number | null; roas: number | null }[];
  };
};

const currencyLine = (g: ReturnType<typeof combineAdsReports>[number]): AgencyAdsCurrency => ({
  currency: g.currency,
  spend: g.report.totals.spend,
  results: g.report.totals.results,
  costPerResult: g.report.totals.costPerResult,
  impressions: g.report.totals.impressions,
  resultType: g.report.resultType,
});

/** Puts the reports and the app's numbers together (no I/O, tested on its own). */
export function summarizeAgencyAds(
  input: { subAccountId: string; name: string; state?: MetaClientState; accounts: { id: string; name: string }[]; reports: AdsReport[]; errors: { name: string; error: string }[]; app: MetaAppResults }[],
  range: { since: string; until: string },
  unlinked: { subAccountId: string; name: string }[] = [],
): AgencyAdsSummary {
  const clients = input.map((c): AgencyAdsClient => {
    const groups = combineAdsReports(c.reports);
    const forOrders = groups.find((g) => g.currency === c.app.currency.toUpperCase());
    const spend = forOrders ? forOrders.report.totals.spend : null;
    return {
      subAccountId: c.subAccountId,
      name: c.name,
      state: c.state ?? "linked",
      accounts: c.accounts,
      meta: groups.map(currencyLine),
      errors: c.errors,
      app: c.app,
      spendForOrders: spend,
      roasFromAds: appRoas(c.app.revenueFromAds, spend, c.app.currency, c.app.currency),
      roas: appRoas(c.app.revenue, spend, c.app.currency, c.app.currency),
      costPerLeadFromAds: spend && c.app.leadsFromAds ? spend / c.app.leadsFromAds : null,
    };
  });
  // Most spend first: the biggest currency line of each client (clients without spend last, by name).
  const top = (c: AgencyAdsClient) => c.meta[0]?.spend ?? 0;
  clients.sort((a, b) => top(b) - top(a) || a.name.localeCompare(b.name));

  const meta = combineAdsReports(input.flatMap((c) => c.reports)).map(currencyLine);
  const byCurrency = new Map<string, AgencyAdsSummary["app"]["byCurrency"][number]>();
  for (const c of clients) {
    if (!c.app.sales && !c.app.revenue && c.spendForOrders == null) continue;
    const cur = c.app.currency.toUpperCase();
    const e = byCurrency.get(cur) ?? { currency: cur, sales: 0, salesFromAds: 0, revenue: 0, revenueFromAds: 0, spend: null, roasFromAds: null, roas: null };
    e.sales += c.app.sales;
    e.salesFromAds += c.app.salesFromAds;
    e.revenue += c.app.revenue;
    e.revenueFromAds += c.app.revenueFromAds;
    if (c.spendForOrders != null) e.spend = (e.spend ?? 0) + c.spendForOrders;
    byCurrency.set(cur, e);
  }
  for (const e of byCurrency.values()) {
    e.roasFromAds = appRoas(e.revenueFromAds, e.spend, e.currency, e.currency);
    e.roas = appRoas(e.revenue, e.spend, e.currency, e.currency);
  }
  return {
    range,
    clients,
    unlinked,
    meta,
    app: {
      leads: clients.reduce((s, c) => s + c.app.leads, 0),
      leadsFromAds: clients.reduce((s, c) => s + c.app.leadsFromAds, 0),
      byCurrency: [...byCurrency.values()].sort((a, b) => b.revenue - a.revenue),
    },
  };
}

/**
 * Reads the summary: the linked ad accounts, their tokens and the app's numbers in short transactions (RLS applies:
 * only client accounts where the person has Meta Ads), and Meta's reports (the light version, no campaign or ad
 * lists; cached like the dashboard's) outside them, a few ad accounts at a time.
 */
export async function agencyMetaAdsSummary(run: Run, agencyId: string, selection: DateSelection, opts: { fetch?: Fetch; concurrency?: number; now?: Date } = {}): Promise<AgencyAdsSummary> {
  const now = opts.now ?? new Date();
  const [status, subs, links, accounts] = await run((tx) => Promise.all([metaConnectionStatus(tx, agencyId), listSubAccounts(tx, agencyId), listAgencyMetaLinks(tx, agencyId), listAgencyMetaAdAccounts(tx, agencyId)]));
  const withAccounts = subs.filter((s) => accounts.some((a) => a.subAccountId === s.id));
  const pairs = [...new Set(accounts.map((a) => `${a.subAccountId}|${a.source}`))];
  const range = { since: selection.since, until: selection.until };
  const [clients, app] = await run(async (tx) => {
    const list: (MetaClient | null)[] = [];
    // One statement at a time on the transaction's connection.
    for (const p of pairs) {
      const [sub, source] = p.split("|") as [string, string];
      list.push(await metaAccountClient(tx, sub, source, opts.fetch));
    }
    return [list, await metaAppResultsMany(tx, withAccounts.map((s) => s.id), range)] as const;
  });
  const clientFor = (sub: string, source: string) => clients[pairs.indexOf(`${sub}|${source}`)] ?? null;
  const nameOf = (a: { accountName: string | null; adAccountId: string }) => a.accountName ?? a.adAccountId;

  const results = await mapLimit(accounts, opts.concurrency ?? 4, async (a): Promise<{ sub: string; report?: AdsReport; error?: string; name: string }> => {
    const client = clientFor(a.subAccountId, a.source);
    if (!client) return { sub: a.subAccountId, name: nameOf(a), error: a.source === "client" ? "The client's own Meta connection is missing." : "The agency's Meta token isn't connected." };
    try {
      return { sub: a.subAccountId, name: nameOf(a), report: await buildAdsReport(client, configFromAccount(a), selection, "team", { detail: false, now }) };
    } catch (e) {
      if (!(e instanceof AdsError)) throw e;
      return { sub: a.subAccountId, name: nameOf(a), error: e.message };
    }
  });

  const input = withAccounts.map((s) => {
    const mine = accounts.filter((a) => a.subAccountId === s.id);
    const link = links.find((l) => l.subAccountId === s.id) ?? null;
    const own = results.filter((r) => r.sub === s.id);
    return {
      subAccountId: s.id,
      name: s.name,
      state: metaClientState(link, Boolean(status), now, mine).state,
      accounts: mine.map((a) => ({ id: a.id, name: nameOf(a) })),
      reports: own.flatMap((r) => (r.report ? [r.report] : [])),
      errors: own.flatMap((r) => (r.error ? [{ name: r.name, error: r.error }] : [])),
      app: app.get(s.id)!,
    };
  });
  const unlinked = subs.filter((s) => !withAccounts.includes(s)).map((s) => ({ subAccountId: s.id, name: s.name }));
  return summarizeAgencyAds(input, range, unlinked);
}
