import { EMAIL_GROUPS, emailGroup, emailRate, emailReport, dateRangeQuery, pickedDates, type EmailGroup } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { DailyBars, StatTile } from "@/components/charts";
import { PillTabs } from "@/components/pill-tabs";
import { PrintReportButton } from "@/components/print-report-button";
import { DateRangePicker } from "@/components/date-range-picker";
import { Card, CardBody, CardHeader, EmptyState, PageHeader, table } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Email report" };
const num = (v: number) => v.toLocaleString("en-IN");
const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);
const dayLabel = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });

/** Emails sent, delivered, opened, clicked, bounced and unsubscribes (docs/REPORTING.md "Emails"), by source, email or day. */
export default async function EmailReportPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch & { by?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const group = emailGroup(sp.by);
  const load = startReport(subAccountId, sp, (range) => asUser((tx) => emailReport(tx, subAccountId, range, { group })));
  await requireModule(subAccountId, "reporting");
  const { data: r, dates } = await load();
  const base = `/s/${subAccountId}/reporting/emails`;
  const href = (by: EmailGroup) => `${base}?${dateRangeQuery(dates)}&by=${by}`;
  const t = r.totals;
  return (
    <>
      <PageHeader
        title="Emails"
        description="Every email this account sent: delivered, opened, clicked, bounced and unsubscribes."
        eyebrow={<Link href={`/s/${subAccountId}/reporting`} className="hover:text-ink">← Reporting</Link>}
        actions={<div className="flex flex-wrap items-center gap-2"><DateRangePicker value={pickedDates(dates)} /><PrintReportButton /></div>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <PillTabs label="Group by" tabs={(Object.keys(EMAIL_GROUPS) as EmailGroup[]).map((g) => ({ href: href(g), label: EMAIL_GROUPS[g], on: g === group }))} />
        <a href={`${base}/export?${dateRangeQuery(dates)}&by=${group}`} className="ml-auto text-sm font-medium text-brand hover:underline">
          Download CSV
        </a>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-email-totals="">
        <StatTile label="Emails sent" value={num(t.sent)} hint={t.failed ? `${num(t.failed)} couldn't be sent` : undefined} />
        <StatTile label="Open rate" value={pct(emailRate(t.opened, t))} hint={`${num(t.opened)} opened of ${num(t.delivered)} delivered`} />
        <StatTile label="Click rate" value={pct(emailRate(t.clicked, t))} hint={`${num(t.clicked)} clicked`} />
        <StatTile label="Bounced" value={num(t.bounced)} hint={`${num(t.unsubscribed)} unsubscribed`} />
      </div>
      <Card className="mt-6">
        <CardHeader title="Emails sent per day" />
        <CardBody>
          <DailyBars points={r.byDay} format={num} label="Emails sent per day" />
        </CardBody>
      </Card>

      <Card className="mt-6" data-email-report="">
        <CardHeader
          title={`By ${EMAIL_GROUPS[group].toLowerCase()}`}
          description="Open and click rates are out of delivered emails. Emails sent from your own mailbox or mail server aren't tracked, so they show as sent only. An unsubscribe counts against the last email the contact got before it."
        />
        <CardBody className="p-0">
          {r.rows.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No emails in this range">Emails from automations, broadcasts and the inbox show here.</EmptyState>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>{EMAIL_GROUPS[group]}</th>
                    <th className={`${table.th} text-right`}>Sent</th>
                    <th className={`${table.th} text-right`}>Delivered</th>
                    <th className={`${table.th} text-right`}>Opened</th>
                    <th className={`${table.th} text-right`}>Clicked</th>
                    <th className={`${table.th} text-right`}>Bounced</th>
                    <th className={`${table.th} text-right`}>Failed</th>
                    <th className={`${table.th} text-right`}>Unsubscribed</th>
                  </tr>
                </thead>
                <tbody>
                  {r.rows.map((x) => (
                    <tr key={x.key} className={table.row} data-row={x.label}>
                      <td className={`${table.td} font-medium text-ink`}>
                        {group === "day" ? dayLabel.format(new Date(`${x.label}T00:00:00Z`)) : x.label}
                        {x.detail ? <span className="block text-xs font-normal text-muted">{x.detail}</span> : null}
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.sent)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.delivered)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>
                        {num(x.opened)} <span className="text-xs text-muted">{pct(emailRate(x.opened, x))}</span>
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>
                        {num(x.clicked)} <span className="text-xs text-muted">{pct(emailRate(x.clicked, x))}</span>
                      </td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.bounced)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.failed)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.unsubscribed)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardBody>
      </Card>
    </>
  );
}
