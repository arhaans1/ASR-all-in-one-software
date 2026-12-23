import { CONVERSATION_GROUPS, conversationGroup, conversationReport, replyRate, replyTime, dateRangeQuery, pickedDates, type ConversationGroup } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { StatTile } from "@/components/charts";
import { PillTabs } from "@/components/pill-tabs";
import { PrintReportButton } from "@/components/print-report-button";
import { DateRangePicker } from "@/components/date-range-picker";
import { Card, CardBody, CardHeader, EmptyState, PageHeader, table } from "@/components/ui";
import { startReport, type DateSearch } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";

export const metadata = { title: "Conversation report" };
const num = (v: number) => v.toLocaleString("en-IN");
const pct = (v: number | null) => (v == null ? "—" : `${(v * 100).toFixed(1)}%`);

/** Messages in and out and how fast the first reply came (docs/REPORTING.md "Conversations"), by channel or sender. */
export default async function ConversationReportPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateSearch & { by?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const group = conversationGroup(sp.by);
  const load = startReport(subAccountId, sp, (range) => asUser((tx) => conversationReport(tx, subAccountId, range, { group })));
  await requireModule(subAccountId, "reporting");
  const { data: r, dates } = await load();
  const base = `/s/${subAccountId}/reporting/conversations`;
  const href = (by: ConversationGroup) => `${base}?${dateRangeQuery(dates)}&by=${by}`;
  const t = r.totals;
  return (
    <>
      <PageHeader
        title="Conversations"
        description="Messages in and out of the inbox, and how quickly people got a first reply."
        eyebrow={<Link href={`/s/${subAccountId}/reporting`} className="hover:text-ink">← Reporting</Link>}
        actions={<div className="flex flex-wrap items-center gap-2"><DateRangePicker value={pickedDates(dates)} /><PrintReportButton /></div>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <PillTabs label="Group by" tabs={(Object.keys(CONVERSATION_GROUPS) as ConversationGroup[]).map((g) => ({ href: href(g), label: CONVERSATION_GROUPS[g], on: g === group }))} />
        <a href={`${base}/export?${dateRangeQuery(dates)}&by=${group}`} className="ml-auto text-sm font-medium text-brand hover:underline">
          Download CSV
        </a>
      </div>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-conversation-totals="">
        <StatTile label="Messages received" value={num(t.received)} hint={`${num(t.conversations)} ${t.conversations === 1 ? "conversation" : "conversations"}`} />
        <StatTile label="Messages sent" value={num(t.sent)} />
        <StatTile label="Median first reply" value={replyTime(t.medianReplySeconds)} hint={t.answered ? `over ${num(t.answered)} ${t.answered === 1 ? "reply" : "replies"}` : undefined} />
        <StatTile label="Reply rate" value={pct(replyRate(t))} hint={t.waiting ? `${num(t.waiting - t.answered)} still waiting` : undefined} />
      </div>

      <Card className="mt-6" data-conversation-report="">
        <CardHeader
          title={`By ${CONVERSATION_GROUPS[group].toLowerCase()}`}
          description={
            group === "channel"
              ? "A message waits for a reply when it's the contact's first after one of yours (or their very first). The reply is the next message sent back, by anyone."
              : "Sent messages and first replies by who sent them: team members, AI replies, automations, broadcasts. “From contacts” counts what came in, and the messages still waiting."
          }
          actions={<Link href={`/s/${subAccountId}/conversations`} className="text-sm font-medium text-brand hover:underline">Open the inbox</Link>}
        />
        <CardBody className="p-0">
          {r.rows.length === 0 ? (
            <div className="p-6">
              <EmptyState title="No messages in this range">Email, WhatsApp, website chat and Facebook / Instagram messages show here.</EmptyState>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className={table.table}>
                <thead className={table.head}>
                  <tr>
                    <th className={table.th}>{CONVERSATION_GROUPS[group]}</th>
                    <th className={`${table.th} text-right`}>Received</th>
                    <th className={`${table.th} text-right`}>Sent</th>
                    <th className={`${table.th} text-right`}>Conversations</th>
                    <th className={`${table.th} text-right`}>{group === "channel" ? "Waiting for a reply" : "First replies"}</th>
                    <th className={`${table.th} text-right`}>Reply rate</th>
                    <th className={`${table.th} text-right`}>Median first reply</th>
                  </tr>
                </thead>
                <tbody>
                  {r.rows.map((x) => (
                    <tr key={x.label} className={table.row} data-row={x.label}>
                      <td className={`${table.td} font-medium text-ink`}>{x.label}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.received)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.sent)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(x.conversations)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{num(group === "channel" ? x.waiting : x.answered)}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{group === "channel" ? pct(replyRate(x)) : "—"}</td>
                      <td className={`${table.td} text-right tabular-nums`}>{replyTime(x.medianReplySeconds)}</td>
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
