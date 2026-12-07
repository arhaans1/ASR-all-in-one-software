import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { ReportDays } from "./reports";

/**
 * The conversation report (docs/REPORTING.md "Conversations"; GHL's conversation reporting): a client account's
 * messages over the last 7, 30 or 90 days, received and sent, with how fast the first reply came, grouped by channel or
 * by who sent them. Read-only, as the signed-in person (RLS): without the Conversations module there is nothing to count.
 * Internal notes, scheduled and cancelled messages aren't messages that went anywhere and aren't counted.
 */

export const CONVERSATION_GROUPS = { channel: "Channel", sender: "Sent by" } as const;
export type ConversationGroup = keyof typeof CONVERSATION_GROUPS;
export const conversationGroup = (v: unknown): ConversationGroup => z.enum(["channel", "sender"]).catch("channel").parse(v);

const CHANNEL_LABELS: Record<string, string> = {
  email: "Email",
  whatsapp: "WhatsApp (API)",
  whatsapp_qr: "WhatsApp (QR)",
  chat: "Website chat",
  facebook: "Facebook",
  instagram: "Instagram",
};
/** Senders that aren't a team member. */
export const SENDER_LABELS = { ai: "AI replies", mailbox: "Sent from the mailbox", automation: "Automations", other: "Broadcasts and other" } as const;

export type ConversationCounts = {
  received: number;
  sent: number;
  /** Conversations with a message in the range. */
  conversations: number;
  /** Messages from the contact that waited for an answer (the first after one of ours, or the very first). */
  waiting: number;
  /** Of those, answered (by anyone) and the median seconds to that first reply. */
  answered: number;
  medianReplySeconds: number | null;
};
export type ConversationRow = ConversationCounts & { label: string };
export type ConversationReport = { days: ReportDays; group: ConversationGroup; rows: ConversationRow[]; totals: ConversationCounts };

const n = (v: unknown) => Number(v ?? 0);
const secs = (v: unknown) => (v == null ? null : Math.round(Number(v)));

export async function conversationReport(tx: UserTx, subAccountId: string, days: ReportDays, opts: { group?: ConversationGroup } = {}): Promise<ConversationReport> {
  const group = opts.group ?? "channel";
  const tz = sql`coalesce((select nullif(timezone, '') from sub_accounts where id = ${subAccountId}), 'Asia/Kolkata')`;
  const since = sql`(((now() at time zone ${tz})::date - (${days} - 1))::timestamp at time zone ${tz})`;
  // Who an outbound message is from: a team member, the AI, the mailbox itself, an automation, or anything else.
  const sender = sql`case when m.sent_by is not null then m.sent_by::text when m.origin = 'ai' then 'ai' when m.origin = 'mailbox' then 'mailbox' when m.workflow_id is not null then 'automation' else 'other' end`;
  const rows = await tx.execute<Record<string, unknown>>(sql`
    with m as (
      select m.id, m.conversation_id, m.direction, m.channel, m.created_at, ${sender} as sender,
        lag(m.direction) over (partition by m.conversation_id order by m.created_at, m.id) as prev_dir
      from messages m
      where m.sub_account_id = ${subAccountId} and m.direction in ('inbound', 'outbound')
        and m.status not in ('scheduled', 'cancelled')
        -- A little earlier too, so a message just inside the range knows what came before it.
        and m.created_at >= ${since} - interval '30 days'
    ),
    inrange as (select * from m where created_at >= ${since}),
    -- Each message from the contact that waited for an answer, and the first reply after it.
    waits as (
      select i.channel, r.sender as replier, extract(epoch from r.created_at - i.created_at) as secs
      from inrange i
      left join lateral (
        select o.created_at, o.sender from m o
        where o.conversation_id = i.conversation_id and o.direction = 'outbound' and (o.created_at, o.id) > (i.created_at, i.id)
        order by o.created_at, o.id limit 1
      ) r on true
      where i.direction = 'inbound' and i.prev_dir is distinct from 'inbound'
    ),
    volume as (
      select ${group === "channel" ? sql`channel` : sql`case when direction = 'outbound' then sender else '' end`} as key,
        count(*) filter (where direction = 'inbound') as received,
        count(*) filter (where direction = 'outbound') as sent,
        count(distinct conversation_id) as conversations
      from inrange group by 1
    ),
    replies as (
      select ${group === "channel" ? sql`channel` : sql`coalesce(replier, '')`} as key,
        count(*) as waiting, count(secs) as answered,
        percentile_cont(0.5) within group (order by secs) as median
      from waits group by 1
    )
    select coalesce(v.key, r.key) as key, coalesce(v.received, 0) as received, coalesce(v.sent, 0) as sent,
      coalesce(v.conversations, 0) as conversations, coalesce(r.waiting, 0) as waiting, coalesce(r.answered, 0) as answered, r.median,
      (select coalesce(nullif(btrim(p.full_name), ''), p.email) from profiles p where p.id::text = coalesce(v.key, r.key)) as person
    from volume v full join replies r on r.key = v.key
    order by coalesce(v.received, 0) + coalesce(v.sent, 0) desc, 1`);

  const label = (key: unknown, person: unknown) => {
    if (group === "channel") return CHANNEL_LABELS[String(key)] ?? String(key);
    if (key == null || key === "") return "From contacts";
    return (SENDER_LABELS as Record<string, string>)[String(key)] ?? (person ? String(person) : "Former team member");
  };
  const list: ConversationRow[] = rows.map((r) => ({
    label: label(r.key, r.person),
    received: n(r.received),
    sent: n(r.sent),
    conversations: n(r.conversations),
    waiting: n(r.waiting),
    answered: n(r.answered),
    medianReplySeconds: secs(r.median),
  }));

  // Totals over the whole account (a median doesn't add up across groups, so it's worked out once more).
  const [t] = await tx.execute<Record<string, unknown>>(sql`
    with m as (
      select m.id, m.conversation_id, m.direction, m.created_at,
        lag(m.direction) over (partition by m.conversation_id order by m.created_at, m.id) as prev_dir
      from messages m
      where m.sub_account_id = ${subAccountId} and m.direction in ('inbound', 'outbound') and m.status not in ('scheduled', 'cancelled')
        and m.created_at >= ${since} - interval '30 days'
    ),
    inrange as (select * from m where created_at >= ${since}),
    waits as (
      select (select extract(epoch from o.created_at - i.created_at) from m o
              where o.conversation_id = i.conversation_id and o.direction = 'outbound' and (o.created_at, o.id) > (i.created_at, i.id)
              order by o.created_at, o.id limit 1) as secs
      from inrange i where i.direction = 'inbound' and i.prev_dir is distinct from 'inbound'
    )
    select (select count(*) filter (where direction = 'inbound') from inrange) as received,
      (select count(*) filter (where direction = 'outbound') from inrange) as sent,
      (select count(distinct conversation_id) from inrange) as conversations,
      (select count(*) from waits) as waiting, (select count(secs) from waits) as answered,
      (select percentile_cont(0.5) within group (order by secs) from waits) as median`);
  const totals: ConversationCounts = {
    received: n(t?.received),
    sent: n(t?.sent),
    conversations: n(t?.conversations),
    waiting: n(t?.waiting),
    answered: n(t?.answered),
    medianReplySeconds: secs(t?.median),
  };
  return { days, group, rows: list, totals };
}

/** "45 sec", "12 min", "3.5 hr", "2.1 days"; "—" with nothing to measure. */
export function replyTime(seconds: number | null): string {
  if (seconds == null) return "—";
  if (seconds < 60) return `${seconds} sec`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min`;
  if (seconds < 86_400) return `${(seconds / 3600).toFixed(1).replace(/\.0$/, "")} hr`;
  return `${(seconds / 86_400).toFixed(1).replace(/\.0$/, "")} days`;
}

/** Answered ÷ waiting: of the messages that waited for an answer, how many got one. Null when none waited. */
export const replyRate = (c: ConversationCounts) => (c.waiting ? c.answered / c.waiting : null);

/** The report as table rows for a CSV (one row per group); the route escapes the cells. */
export function conversationTable(r: ConversationReport): (string | number)[][] {
  const pct = (v: number | null) => (v == null ? "" : Math.round(v * 1000) / 10);
  return [
    [CONVERSATION_GROUPS[r.group], "Received", "Sent", "Conversations", "Waiting for a reply", "Answered", "Reply rate %", "Median first reply (minutes)"],
    ...r.rows.map((x) => [x.label, x.received, x.sent, x.conversations, x.waiting, x.answered, pct(replyRate(x)), x.medianReplySeconds == null ? "" : Math.round(x.medianReplySeconds / 6) / 10]),
  ];
}
