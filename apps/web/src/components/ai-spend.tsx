import { JOB_KIND_LABELS, JOB_LABELS, type getSpend, type JobKind, type JobType } from "@asr/core";
import { AlertTriangle, Download } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { DailyBars, RankedBars, StatTile } from "./charts";
import { Badge, Card, CardHeader, table } from "./ui";
import { UsageMeter } from "./usage-meter";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

/** AI spend (docs/AI-GENERATORS.md, PR D): month-to-date vs cap, by account, project, person, model and job. */
type Spend = Awaited<ReturnType<typeof getSpend>>;
export const usd = (n: number) => `$${n.toFixed(n !== 0 && n < 1 ? 3 : 2)}`;

/** The months to pick from (India time), newest first. */
export function recentMonths(count = 6) {
  const now = new Date(Date.now() + 5.5 * 3600_000);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    return d.toISOString().slice(0, 7);
  });
}
export const monthLabel = (m: string) => new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${m}-01T00:00:00Z`));
export const previousMonth = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y!, mo! - 2, 1)).toISOString().slice(0, 7);
};

/** Every day of the month so far, with zero-spend days filled in. */
function daily(month: string, rows: { day: string; cost: number }[]) {
  const [y, m] = month.split("-").map(Number);
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const days = new Date(Date.UTC(y!, m!, 0)).getUTCDate();
  const out: { day: string; value: number }[] = [];
  for (let d = 1; d <= days; d++) {
    const day = `${month}-${String(d).padStart(2, "0")}`;
    if (day > today) break;
    out.push({ day, value: rows.find((r) => r.day === day)?.cost ?? 0 });
  }
  return out;
}

export function MonthPicker({ months, month, href }: { months: string[]; month: string; href: (m: string) => string }) {
  return (
    <nav className="flex flex-wrap gap-1 text-sm" aria-label="Month">
      {months.map((m) => (
        <Link key={m} href={href(m)} className={`rounded-md px-3 py-1.5 ${m === month ? "bg-action text-on-action" : "text-muted hover:bg-surface-muted"}`}>
          {monthLabel(m)}
        </Link>
      ))}
    </nav>
  );
}

export function BudgetBanner({ items }: { items: { name: string; spend: number; cap: number }[] }) {
  if (!items.length) return null;
  const stopped = items.filter((i) => i.spend >= i.cap);
  return (
    <div role="status" className={`mb-4 flex items-start gap-2 rounded-lg border px-4 py-3 text-sm ${stopped.length ? "border-danger/40 bg-danger/5 text-danger" : "border-warning/40 bg-warning/5 text-ink"}`}>
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <p>
        {stopped.length ? <strong>New AI jobs are stopped</strong> : <strong>Over 80% of the monthly AI budget</strong>}:{" "}
        {items.map((i) => `${i.name} (${usd(i.spend)} of ${usd(i.cap)})`).join(", ")}. {stopped.length ? "Raise the cap to continue." : "New jobs stop at 100%."}
      </p>
    </div>
  );
}

export function SpendDashboard({
  spend,
  month,
  previousTotal,
  cap,
  csvHref,
  jobHref,
  showAccounts,
  settingsHref,
}: {
  spend: Spend;
  month: string;
  previousTotal: number;
  /** One client account: its cap (null: no cap). */
  cap?: number | null;
  csvHref: string;
  jobHref: (subAccountId: string, jobId: string) => string;
  showAccounts: boolean;
  settingsHref?: string;
}) {
  const calls = spend.bySubAccount.reduce((a, r) => a + r.calls, 0);
  const images = spend.byModel.reduce((a, r) => a + r.images, 0);
  const capped = spend.bySubAccount.filter((r) => r.cap !== null);
  const unpriced = [...new Set(spend.byModel.filter((r) => r.unpriced > 0).map((r) => r.model))];
  return (
    <div className="space-y-6">
      {unpriced.length ? (
        <div role="status" className="flex items-start gap-2 rounded-lg border border-warning/40 bg-warning/5 px-4 py-3 text-sm text-ink">
          <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
          <p>
            <strong>No price for {unpriced.join(", ")}</strong>: its calls are counted at $0, so this spend and the budget caps leave them out.{" "}
            {settingsHref ? <Link href={settingsHref} className="font-medium text-brand hover:underline">Add a price in AI settings → Prices</Link> : "An agency admin can add a price in AI settings → Prices."}
          </p>
        </div>
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatTile label={`Spend, ${monthLabel(month)}`} value={usd(spend.total)} previous={previousTotal} current={spend.total} hint="India time, real provider prices" />
        <StatTile label="AI calls" value={calls.toLocaleString("en-IN")} />
        <StatTile label="Images made" value={images.toLocaleString("en-IN")} />
        <StatTile label="Jobs with spend" value={spend.topJobs.length >= 25 ? "25+" : String(spend.topJobs.length)} />
      </div>
      {cap !== undefined ? (
        <Card className="p-5">
          <UsageMeter label="Monthly AI budget" used={spend.total} limit={cap} format={usd} hint={cap === null ? "No cap set. The agency owner can set one in Agency → AI settings." : "Warning at 80%; new jobs stop at 100%."} />
        </Card>
      ) : null}
      <Card>
        <CardHeader
          title="Spend per day"
          actions={
            <a href={csvHref} className="inline-flex items-center gap-1 text-xs font-medium text-brand hover:underline">
              <Download className="size-3.5" /> Download CSV
            </a>
          }
        />
        <div className="p-5">
          <DailyBars points={daily(month, spend.byDay)} format={usd} label="AI spend per day" />
        </div>
      </Card>
      {showAccounts ? (
        <Card>
          <CardHeader title="By client account" description={settingsHref ? <Link href={settingsHref} className="text-brand hover:underline">Change caps in AI settings</Link> : undefined} />
          <div className="space-y-4 p-5">
            {spend.bySubAccount.length === 0 ? <p className="text-sm text-muted">No AI spend this month.</p> : null}
            {spend.bySubAccount.map((r) => (
              <UsageMeter key={r.sub_account_id} label={r.name} used={r.cost} limit={r.cap} format={usd} hint={`${r.calls} calls${r.cap === null ? "" : r.cost >= r.cap ? " · new jobs stopped" : r.cost >= r.cap * 0.8 ? " · over 80%" : ""}`} />
            ))}
            {capped.length < spend.bySubAccount.length ? <p className="text-xs text-muted">Accounts without a cap show “unlimited”.</p> : null}
          </div>
        </Card>
      ) : null}
      <div className="grid gap-6 lg:grid-cols-2">
        <Card>
          <CardHeader title="By project (funnel)" />
          <div className="p-5">
            <RankedBars rows={spend.byProject.map((r) => ({ label: `${r.name ?? "No funnel"}${showAccounts ? ` · ${r.account}` : ""}`, value: r.cost, note: `${r.calls} calls` }))} format={usd} />
          </div>
        </Card>
        <Card>
          <CardHeader title="By person" description="Usage is charged to whoever started the job." />
          <div className="p-5">
            <RankedBars rows={spend.byUser.map((r) => ({ label: r.name ?? "Removed user", value: r.cost, note: `${r.calls} calls` }))} format={usd} />
          </div>
        </Card>
      </div>
      <Card>
        <CardHeader title="Most expensive jobs" />
        {spend.topJobs.length === 0 ? (
          <p className="p-5 text-sm text-muted">No jobs this month.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Job</th>
                  {showAccounts ? <th className={table.th}>Account</th> : null}
                  <th className={table.th}>Status</th>
                  <th className={`${table.th} text-right`}>Calls</th>
                  <th className={`${table.th} text-right`}>Cost</th>
                </tr>
              </thead>
              <tbody>
                {spend.topJobs.map((j) => (
                  <tr key={j.job_id} className={table.row}>
                    <td className={table.td}>
                      <Link href={jobHref(j.sub_account_id, j.job_id)} className="font-medium text-ink hover:underline">
                        {JOB_KIND_LABELS[j.kind as JobKind] ?? j.kind}
                      </Link>{" "}
                      <span className="text-xs text-muted">{new Date(j.created_at).toLocaleDateString("en-IN", { timeZone: DEFAULT_TIME_ZONE })}</span>
                    </td>
                    {showAccounts ? <td className={table.td}>{j.account}</td> : null}
                    <td className={table.td}>
                      <Badge tone={j.status === "failed" ? "danger" : j.status === "completed" || j.status === "needs_review" ? "success" : "neutral"}>{j.status.replace("_", " ")}</Badge>
                    </td>
                    <td className={`${table.td} text-right tabular-nums`}>{j.calls}</td>
                    <td className={`${table.td} text-right tabular-nums`}>{usd(j.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card>
        <CardHeader title="By model" />
        <div className="overflow-x-auto">
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Model</th>
                <th className={table.th}>Used for</th>
                <th className={`${table.th} text-right`}>Calls</th>
                <th className={`${table.th} text-right`}>Images</th>
                <th className={`${table.th} text-right`}>Cost</th>
              </tr>
            </thead>
            <tbody>
              {spend.byModel.map((r) => (
                <tr key={`${r.provider}-${r.model}-${r.job_type}`} className={table.row}>
                  <td className={table.td}>
                    {r.provider} <span className="font-mono text-xs">{r.model}</span>
                  </td>
                  <td className={table.td}>{JOB_LABELS[r.job_type as JobType] ?? r.job_type}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{r.calls}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{r.images}</td>
                  <td className={`${table.td} text-right tabular-nums`}>
                    {usd(r.cost)}
                    {r.unpriced ? <span className="block text-xs text-warning">No price: not tracked</span> : null}
                  </td>
                </tr>
              ))}
              {spend.byModel.length === 0 ? (
                <tr>
                  <td className={table.td} colSpan={5}>
                    <span className="text-muted">No calls this month.</span>
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
