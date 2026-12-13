import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { ReportDays } from "./reports";

/**
 * The email report (docs/REPORTING.md "Emails"; GHL's email reporting): every email a client account sent in the last
 * 7, 30 or 90 days, with how many were delivered, opened and clicked, bounced or failed, and unsubscribes, grouped by
 * where they came from, by email (subject) or by day. Read-only, as the signed-in person (RLS on messages: without the
 * Conversations module there is nothing to count). Scheduled and cancelled emails haven't gone anywhere yet.
 *
 * Opens and clicks come from the built-in email's tracking (docs/AMAZON_SES.md); emails sent from the client's own
 * mailbox or SMTP server aren't tracked, so they count as sent only. An unsubscribe is put down to the last email
 * the contact got before unsubscribing. "Sent" counts emails that left (bounces included); "Failed" ones never left
 * (e.g. no sending domain, or the mail server refused them).
 */

export const EMAIL_GROUPS = { source: "Source", email: "Email", day: "Day" } as const;
export type EmailGroup = keyof typeof EMAIL_GROUPS;
export const emailGroup = (v: unknown): EmailGroup => z.enum(["source", "email", "day"]).catch("source").parse(v);

export const EMAIL_REPORT_SOURCES = { team: "Team members (inbox)", ai: "AI replies", mailbox: "Sent from the mailbox", automation: "Automations", other: "Broadcasts and other" } as const;

export type EmailCounts = { sent: number; delivered: number; opened: number; clicked: number; bounced: number; failed: number; unsubscribed: number };
export type EmailRow = EmailCounts & { key: string; label: string; detail: string | null };
export type EmailReport = { days: ReportDays; group: EmailGroup; rows: EmailRow[]; totals: EmailCounts; byDay: { day: string; value: number }[] };

const n = (v: unknown) => Number(v ?? 0);
const counts = (r: Record<string, unknown> | undefined): EmailCounts => ({
  sent: n(r?.sent),
  delivered: n(r?.delivered),
  opened: n(r?.opened),
  clicked: n(r?.clicked),
  bounced: n(r?.bounced),
  failed: n(r?.failed),
  unsubscribed: n(r?.unsubscribed),
});

/** Opened or clicked out of delivered (null with nothing delivered). */
export const emailRate = (part: number, c: EmailCounts): number | null => (c.delivered ? part / c.delivered : null);

export async function emailReport(tx: UserTx, subAccountId: string, days: ReportDays, opts: { group?: EmailGroup } = {}): Promise<EmailReport> {
  const group = opts.group ?? "source";
  const tz = sql`coalesce((select nullif(timezone, '') from sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const since = sql`(((now() at time zone ${tz})::date - (${days} - 1))::timestamp at time zone ${tz})`;
  const source = sql`case when m.sent_by is not null then 'team' when m.origin = 'ai' then 'ai' when m.origin = 'mailbox' then 'mailbox' when m.workflow_id is not null then 'automation' else 'other' end`;
  const base = sql`
    e as (
      select m.id, m.subject, m.status, m.error, m.opened_at, m.clicked_at, m.created_at, m.workflow_id, ${source} as source,
        ((m.created_at at time zone ${tz})::date)::text as day,
        c.unsubscribed_at, lead(m.created_at) over (partition by cv.contact_id order by m.created_at, m.id) as next_at
      from messages m
      join conversations cv on cv.id = m.conversation_id
      left join contacts c on c.id = cv.contact_id
      where m.sub_account_id = ${subAccountId} and m.channel = 'email' and m.direction = 'outbound'
        and m.status not in ('scheduled', 'cancelled', 'received') and m.created_at >= ${since}
    )`;
  const measures = sql`
    count(*) filter (where e.status <> 'failed' or e.error like 'Bounced:%') as sent,
    count(*) filter (where e.status in ('delivered', 'read') or e.opened_at is not null) as delivered,
    count(e.opened_at) as opened,
    count(e.clicked_at) as clicked,
    count(*) filter (where e.error like 'Bounced:%') as bounced,
    count(*) filter (where e.status = 'failed' and coalesce(e.error, '') not like 'Bounced:%') as failed,
    count(*) filter (where e.unsubscribed_at >= e.created_at and (e.next_at is null or e.unsubscribed_at < e.next_at)) as unsubscribed`;

  const keySql =
    group === "day"
      ? sql`e.day`
      : group === "email"
        ? sql`e.source || ':' || coalesce(e.workflow_id::text, '') || ':' || coalesce(nullif(btrim(e.subject), ''), '')`
        : sql`e.source`;
  const rows = await tx.execute<Record<string, unknown>>(sql`
    with ${base}
    select ${keySql} as key, min(e.source) as source, min(nullif(btrim(e.subject), '')) as subject,
      (select w.name from workflows w where w.id = min(e.workflow_id::text)::uuid) as workflow, ${measures}
    from e group by 1
    order by ${group === "day" ? sql`1 desc` : sql`count(*) desc, 1`}
    limit ${group === "email" ? 50 : 100}`);
  const [t] = await tx.execute<Record<string, unknown>>(sql`with ${base} select ${measures} from e`);
  const daily = await tx.execute<{ day: string; value: unknown }>(sql`
    with ${base}, days as (
      select (d::date)::text as day from generate_series(((now() at time zone ${tz})::date - (${days} - 1)), (now() at time zone ${tz})::date, interval '1 day') d
    )
    select days.day, count(e.id) filter (where e.status <> 'failed' or e.error like 'Bounced:%') as value from days left join e on e.day = days.day group by days.day order by days.day`);

  const sourceLabel = (s: unknown) => (EMAIL_REPORT_SOURCES as Record<string, string>)[String(s)] ?? String(s);
  const list: EmailRow[] = rows.map((r) => {
    const c = counts(r);
    if (group === "day") return { key: String(r.key), label: String(r.key), detail: null, ...c };
    if (group === "email") {
      const from = r.source === "automation" && r.workflow ? `Automation: ${String(r.workflow)}` : sourceLabel(r.source);
      return { key: String(r.key), label: r.subject ? String(r.subject) : "(no subject)", detail: from, ...c };
    }
    return { key: String(r.key), label: sourceLabel(r.key), detail: null, ...c };
  });
  return { days, group, rows: list, totals: counts(t), byDay: daily.map((d) => ({ day: d.day, value: n(d.value) })) };
}

/** The report as table rows (CSV). Rates are % of delivered. */
export function emailTable(r: EmailReport): (string | number)[][] {
  const pct = (v: number | null) => (v == null ? "" : Math.round(v * 1000) / 10);
  return [
    [EMAIL_GROUPS[r.group], ...(r.group === "email" ? ["From"] : []), "Sent", "Delivered", "Opened", "Open rate %", "Clicked", "Click rate %", "Bounced", "Failed", "Unsubscribed"],
    ...r.rows.map((x) => [x.label, ...(r.group === "email" ? [x.detail ?? ""] : []), x.sent, x.delivered, x.opened, pct(emailRate(x.opened, x)), x.clicked, pct(emailRate(x.clicked, x)), x.bounced, x.failed, x.unsubscribed]),
  ];
}

/**
 * Email events, one email at a time (docs/REPORTING.md "Email events"; MCP get_email_events): who an email went to,
 * when, whether it was delivered, opened (when), clicked (when), bounced (with the reason) or failed, for one contact,
 * one broadcast or one automation, or the whole account. Newest first. Same rules as the report: as the signed-in
 * person, so without the Conversations module (or the contact out of their scope) there's nothing; emails from the
 * client's own mailbox or mail server aren't tracked, so they never show as opened or clicked.
 */
export const EMAIL_EVENT_KINDS = ["any", "delivered", "opened", "clicked", "bounced", "failed"] as const;
export type EmailEventKind = (typeof EMAIL_EVENT_KINDS)[number];
export type EmailEvent = {
  messageId: string;
  contactId: string | null;
  contactName: string | null;
  to: string | null;
  subject: string | null;
  sentAt: string;
  status: string;
  delivered: boolean;
  openedAt: string | null;
  clickedAt: string | null;
  bounced: boolean;
  bounceReason: string | null;
  failed: boolean;
  error: string | null;
  workflowId: string | null;
  broadcastId: string | null;
};

export async function emailEvents(
  tx: UserTx,
  subAccountId: string,
  opts: { contactId?: string; broadcastId?: string; workflowId?: string; event?: EmailEventKind; days?: number; limit?: number } = {},
): Promise<{ events: EmailEvent[]; totals: Omit<EmailCounts, "unsubscribed"> }> {
  const days = Math.min(Math.max(Math.trunc(opts.days ?? 30), 1), 365);
  const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 100), 1), 500);
  const bounced = sql`coalesce(m.error, '') like 'Bounced:%'`;
  const delivered = sql`(m.status in ('delivered', 'read') or m.opened_at is not null)`;
  const failed = sql`(m.status = 'failed' and not ${bounced})`;
  const kind = opts.event ?? "any";
  const eventWhere = {
    any: sql`true`,
    delivered: sql`e.delivered`,
    opened: sql`e.opened_at is not null`,
    clicked: sql`e.clicked_at is not null`,
    bounced: sql`e.bounced`,
    failed: sql`e.failed`,
  }[kind];
  const base = sql`
    e as (
      select m.id, cv.contact_id, m.subject, m.created_at, m.status, m.opened_at, m.clicked_at, m.error, m.workflow_id,
        br.broadcast_id, br.email as recipient, ${delivered} as delivered, ${bounced} as bounced, ${failed} as failed
      from messages m
      join conversations cv on cv.id = m.conversation_id
      left join broadcast_recipients br on br.message_id = m.id and br.sub_account_id = m.sub_account_id
      where m.sub_account_id = ${subAccountId} and m.channel = 'email' and m.direction = 'outbound'
        and m.status not in ('scheduled', 'cancelled', 'received')
        and m.created_at >= now() - make_interval(days => ${days})
        ${opts.contactId ? sql`and cv.contact_id = ${opts.contactId}` : sql``}
        ${opts.workflowId ? sql`and m.workflow_id = ${opts.workflowId}` : sql``}
        ${opts.broadcastId ? sql`and br.broadcast_id = ${opts.broadcastId}` : sql``}
    )`;
  const rows = await tx.execute<Record<string, unknown>>(sql`
    with ${base}
    select e.*, nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') as contact_name, coalesce(e.recipient, c.email) as to_address
    from e left join contacts c on c.id = e.contact_id
    where ${eventWhere}
    order by e.created_at desc, e.id
    limit ${limit}`);
  const [t] = await tx.execute<Record<string, unknown>>(sql`
    with ${base}
    select count(*) filter (where not failed) as sent, count(*) filter (where delivered) as delivered, count(opened_at) as opened,
      count(clicked_at) as clicked, count(*) filter (where bounced) as bounced, count(*) filter (where failed) as failed
    from e`);
  const iso = (v: unknown) => (v == null ? null : new Date(v as string).toISOString());
  return {
    events: [...rows].map((r) => {
      const error = (r.error as string | null) ?? null;
      const isBounce = Boolean(r.bounced);
      return {
        messageId: r.id as string,
        contactId: (r.contact_id as string | null) ?? null,
        contactName: (r.contact_name as string | null) ?? null,
        to: (r.to_address as string | null) ?? null,
        subject: (r.subject as string | null) ?? null,
        sentAt: iso(r.created_at)!,
        status: r.status as string,
        delivered: Boolean(r.delivered),
        openedAt: iso(r.opened_at),
        clickedAt: iso(r.clicked_at),
        bounced: isBounce,
        bounceReason: isBounce && error ? error.replace(/^Bounced:\s*/, "") || null : null,
        failed: Boolean(r.failed),
        error: isBounce ? null : error,
        workflowId: (r.workflow_id as string | null) ?? null,
        broadcastId: (r.broadcast_id as string | null) ?? null,
      };
    }),
    totals: { sent: n(t?.sent), delivered: n(t?.delivered), opened: n(t?.opened), clicked: n(t?.clicked), bounced: n(t?.bounced), failed: n(t?.failed) },
  };
}
