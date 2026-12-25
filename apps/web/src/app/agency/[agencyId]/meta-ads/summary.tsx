import { agencyMetaAdsSummary, formatAdMoney, formatCount, formatMoney, formatRange, formatRoas, resultLabels, type AgencyAdsClient, type DateSelection } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { StatTile } from "@/components/charts";
import { table } from "@/components/ui";
import { asUser } from "@/lib/session";

export const SUMMARY_SORTS = ["spend", "leads", "sales", "revenue", "roas"] as const;
export type SummarySort = (typeof SUMMARY_SORTS)[number];

const sorters: Record<SummarySort, (c: AgencyAdsClient) => number> = {
  spend: (c) => c.meta[0]?.spend ?? 0,
  leads: (c) => c.app.leadsFromAds,
  sales: (c) => c.app.salesFromAds,
  revenue: (c) => c.app.revenue,
  roas: (c) => c.roasFromAds ?? -1,
};

/**
 * Every client account's Meta spend and results next to the leads, sales and revenue recorded in the app, for one
 * date range (docs/META_ADS.md "All clients"). Streamed into the page; one line per currency, never added across.
 */
export async function AllClientsSummary({ agencyId, selection, sort, clientHref, sortHref }: { agencyId: string; selection: DateSelection; sort: SummarySort; clientHref: (subAccountId: string) => string; sortHref: (sort: SummarySort) => string }) {
  const s = await agencyMetaAdsSummary((fn) => asUser((tx) => fn(tx)), agencyId, selection);
  const clients = [...s.clients].sort((a, b) => sorters[sort](b) - sorters[sort](a) || a.name.localeCompare(b.name));
  const errors = s.clients.flatMap((c) => c.errors.map((e) => ({ client: c.name, ...e })));
  const lines = (c: AgencyAdsClient, pick: (m: AgencyAdsClient["meta"][number]) => string) =>
    c.meta.length ? c.meta.map((m) => <span key={m.currency} className="block">{pick(m)}</span>) : <span className="text-subtle">—</span>;
  const Th = ({ id, children }: { id?: SummarySort; children: React.ReactNode }) => (
    <th className={`${table.th} text-right`} aria-sort={id && id === sort ? "descending" : undefined}>
      {id ? (
        <Link href={sortHref(id)} className={id === sort ? "text-ink" : "hover:text-ink"}>
          {children}
          {id === sort ? " ↓" : ""}
        </Link>
      ) : (
        children
      )}
    </th>
  );

  if (!s.clients.length) {
    return <p className="rounded-lg border border-line bg-surface p-4 text-sm text-muted">No client account has an ad account linked that you can see. Pick a client on the left to link one.</p>;
  }
  return (
    <div className="space-y-6">
      <p className="-mt-1 text-sm text-muted">
        {s.clients.length} client account{s.clients.length === 1 ? "" : "s"} · {s.range.since ? formatRange(s.range.since, s.range.until) : "Lifetime"}
        {s.meta.length > 1 ? ` · ad accounts spend in ${s.meta.length} currencies, each added up on its own` : ""}
      </p>
      {errors.length ? (
        <details className="rounded-lg bg-warning/10 p-4 text-sm text-warning">
          <summary className="cursor-pointer">
            {errors.length} ad account{errors.length === 1 ? "" : "s"} couldn't be read from Meta, so {errors.length === 1 ? "it's" : "they're"} left out
          </summary>
          <ul className="mt-2 space-y-1">
            {errors.map((e, i) => (
              <li key={i}>
                <span className="font-medium">{e.client} · {e.name}:</span> {e.error}
              </li>
            ))}
          </ul>
        </details>
      ) : null}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {s.meta.map((m) => (
          <StatTile key={m.currency} label={s.meta.length > 1 ? `Amount spent (${m.currency})` : "Amount spent"} value={formatAdMoney(m.spend, m.currency)} hint={`${formatCount(m.results)} ${resultLabels(m.resultType).plural.toLowerCase()} · ${formatAdMoney(m.costPerResult, m.currency)} each`} />
        ))}
        <StatTile label="Leads" value={formatCount(s.app.leads)} hint={`${formatCount(s.app.leadsFromAds)} from ads`} />
        {s.app.byCurrency.map((a) => (
          <StatTile key={`sales-${a.currency}`} label={s.app.byCurrency.length > 1 ? `Sales (${a.currency})` : "Sales"} value={formatMoney(a.revenue, a.currency)} hint={`${formatCount(a.sales)} orders · ${formatCount(a.salesFromAds)} from ads`} />
        ))}
        {s.app.byCurrency.map((a) => (
          <StatTile
            key={`roas-${a.currency}`}
            label={s.app.byCurrency.length > 1 ? `ROAS from ads (${a.currency})` : "ROAS from ads"}
            value={formatRoas(a.roasFromAds)}
            hint={a.roas != null ? `${formatRoas(a.roas)} on all revenue` : "No Meta spend in this currency"}
          />
        ))}
      </div>

      <div className={table.wrap}>
        <table className={`${table.table} ${table.stack}`}>
          <thead className={table.head}>
            <tr>
              <th className={table.th}>Client</th>
              <Th id="spend">Spent</Th>
              <Th>Results</Th>
              <Th id="leads">Leads from ads</Th>
              <Th>Cost per lead</Th>
              <Th id="sales">Sales from ads</Th>
              <Th id="revenue">Revenue</Th>
              <Th id="roas">ROAS from ads</Th>
            </tr>
          </thead>
          <tbody>
            {clients.map((c) => (
              <tr data-click-row="" key={c.subAccountId} className={table.row}>
                <td className={table.td} data-main="">
                  <RowLink href={clientHref(c.subAccountId)} className="font-medium text-ink hover:text-brand">
                    {c.name}
                  </RowLink>
                  <span className="block text-xs text-muted">
                    {c.accounts.length > 1 ? `${c.accounts.length} ad accounts` : c.accounts[0]?.name}
                    {c.errors.length ? <span className="text-warning"> · {c.errors.length} not read</span> : null}
                  </span>
                </td>
                <td className={`${table.td} text-right tabular-nums`} data-label="Spent">{lines(c, (m) => formatAdMoney(m.spend, m.currency))}</td>
                <td className={`${table.td} text-right tabular-nums`} data-label="Results">
                  {lines(c, (m) => `${formatCount(m.results)}${m.results ? ` · ${formatAdMoney(m.costPerResult, m.currency)}` : ""}`)}
                </td>
                <td className={`${table.td} text-right tabular-nums`} data-label="Leads from ads">
                  {formatCount(c.app.leadsFromAds)}
                  <span className="block text-xs text-muted">of {formatCount(c.app.leads)}</span>
                </td>
                <td className={`${table.td} text-right tabular-nums`} data-label="Cost per lead">{formatAdMoney(c.costPerLeadFromAds, c.app.currency)}</td>
                <td className={`${table.td} text-right tabular-nums`} data-label="Sales from ads">
                  {formatCount(c.app.salesFromAds)}
                  <span className="block text-xs text-muted">of {formatCount(c.app.sales)}</span>
                </td>
                <td className={`${table.td} text-right tabular-nums`} data-label="Revenue">
                  {formatMoney(c.app.revenue, c.app.currency)}
                  {c.app.revenueFromAds ? <span className="block text-xs text-muted">{formatMoney(c.app.revenueFromAds, c.app.currency)} from ads</span> : null}
                </td>
                <td className={`${table.td} text-right tabular-nums`} data-label="ROAS from ads">
                  {formatRoas(c.roasFromAds)}
                  {c.roas != null ? <span className="block text-xs text-muted">{formatRoas(c.roas)} all</span> : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {s.unlinked.length ? (
        <p className="text-sm text-muted">
          No ad account linked: {s.unlinked.map((u, i) => (
            <span key={u.subAccountId}>
              {i ? ", " : ""}
              <Link href={clientHref(u.subAccountId)} className="hover:text-ink">{u.name}</Link>
            </span>
          ))}
        </p>
      ) : null}
      <p className="text-xs text-subtle">
        Spend and results are from Meta (each client's own result settings). Leads, sales and revenue are recorded in this app over the same India-time dates; “from ads” means the visitor's tracking shows a Meta ad. ROAS compares revenue with the spend in the orders' currency.
      </p>
    </div>
  );
}
