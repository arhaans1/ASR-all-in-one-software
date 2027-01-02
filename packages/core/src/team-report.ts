import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { appointmentHost } from "./appointment-host";
import { reportWindow, type ReportRange } from "./report-window";

/**
 * The team report (docs/REPORTING.md "Team"; GoHighLevel's agent reporting): what each team member of a client
 * account did over a date range, in one table: messages sent, first replies to customers and how fast,
 * appointments assigned to them and how many showed, deals they own that were won (and their value) or lost, and
 * tasks they finished, plus the open tasks assigned to them that are overdue now.
 *
 * Read-only, as the signed-in person (row-level security): a module the person can't see counts nothing, and the page
 * leaves its columns out. Everyone on the account's team gets a row (zeros included); people who have left but still
 * show up in the numbers are added up as "Former team members".
 */

export type TeamCounts = {
  /** Messages they sent to contacts (internal notes, scheduled and cancelled messages aren't counted). */
  sent: number;
  /** Customers' messages that waited for an answer and got their first reply from this person, and how fast (median). */
  firstReplies: number;
  medianReplySeconds: number | null;
  /** Appointments assigned to them whose time falls in the range (up to its last day), and what happened. */
  appointments: number;
  showed: number;
  noShow: number;
  /** Deals they own: won in the range (by the day won) and their value in rupees; lost in the range (by last change). */
  dealsWon: number;
  wonValue: number;
  dealsLost: number;
  /** Tasks they marked done in the range. */
  tasksDone: number;
  /** Open tasks assigned to them that are past due right now (not limited to the range). */
  tasksOverdue: number;
};
export type TeamRow = TeamCounts & { userId: string | null; label: string };
export type TeamReport = { days: number; rows: TeamRow[]; totals: TeamCounts };

export const FORMER_MEMBERS = "Former team members";
const n = (v: unknown) => Number(v ?? 0);
const zero = (): TeamCounts => ({ sent: 0, firstReplies: 0, medianReplySeconds: null, appointments: 0, showed: 0, noShow: 0, dealsWon: 0, wonValue: 0, dealsLost: 0, tasksDone: 0, tasksOverdue: 0 });

/** Showed ÷ (showed + no-show). Null when none are marked. */
export const teamShowRate = (c: TeamCounts) => (c.showed + c.noShow ? c.showed / (c.showed + c.noShow) : null);

export async function teamReport(tx: UserTx, scope: { agencyId: string; subAccountId: string }, range: ReportRange): Promise<TeamReport> {
  const sub = scope.subAccountId;
  const { days, since, until } = reportWindow(sub, range);

  // The account's team: agency-wide members and this account's own (active memberships).
  const team = await tx.execute<{ id: string; name: string | null }>(sql`
    select distinct p.id, coalesce(nullif(btrim(p.full_name), ''), p.email) as name
    from memberships m join profiles p on p.id = m.user_id
    where m.agency_id = ${scope.agencyId} and m.status = 'active' and (m.sub_account_id = ${sub} or m.sub_account_id is null)`);

  const rows = await tx.execute<Record<string, unknown>>(sql`
    with m as (
      select m.id, m.conversation_id, m.direction, m.created_at, m.sent_by,
        lag(m.direction) over (partition by m.conversation_id order by m.created_at, m.id) as prev_dir
      from messages m
      where m.sub_account_id = ${sub} and m.direction in ('inbound', 'outbound') and m.status not in ('scheduled', 'cancelled')
        and m.created_at >= ${since} - interval '30 days'
    ),
    inrange as (select * from m where created_at >= ${since} and created_at < ${until}),
    sent as (select sent_by as uid, count(*) as sent from inrange where direction = 'outbound' and sent_by is not null group by 1),
    -- Each customer message that waited for an answer, and who sent the first reply after it.
    waits as (
      select r.sent_by as uid, extract(epoch from r.created_at - i.created_at) as secs
      from inrange i
      join lateral (
        select o.created_at, o.sent_by from m o
        where o.conversation_id = i.conversation_id and o.direction = 'outbound' and (o.created_at, o.id) > (i.created_at, i.id)
        order by o.created_at, o.id limit 1
      ) r on true
      where i.direction = 'inbound' and i.prev_dir is distinct from 'inbound' and r.sent_by is not null
    ),
    replies as (select uid, count(*) as first_replies, percentile_cont(0.5) within group (order by secs) as median from waits group by 1),
    appts as (
      select ${appointmentHost("a", "c")} as uid, count(*) as appointments,
        count(*) filter (where a.status = 'completed') as showed, count(*) filter (where a.status = 'no_show') as no_show
      from appointments a
      left join calendars c on c.id = a.calendar_id
      where a.sub_account_id = ${sub} and ${appointmentHost("a", "c")} is not null and a.status <> 'pending_payment'
        and a.starts_at >= ${since} and a.starts_at < ${until}
      group by 1
    ),
    deals as (
      select o.owner_user_id as uid,
        count(*) filter (where o.status = 'won' and o.won_at >= ${since} and o.won_at < ${until}) as won,
        coalesce(sum(o.value) filter (where o.status = 'won' and o.won_at >= ${since} and o.won_at < ${until}), 0) as won_value,
        count(*) filter (where o.status = 'lost' and o.updated_at >= ${since} and o.updated_at < ${until}) as lost
      from opportunities o
      where o.sub_account_id = ${sub} and o.owner_user_id is not null and (o.won_at >= ${since} or o.updated_at >= ${since})
      group by 1
    ),
    done as (
      select t.completed_by as uid, count(*) as done from contact_tasks t
      where t.sub_account_id = ${sub} and t.status = 'done' and t.completed_by is not null and t.completed_at >= ${since} and t.completed_at < ${until}
      group by 1
    ),
    overdue as (
      select t.assigned_user_id as uid, count(*) as overdue from contact_tasks t
      where t.sub_account_id = ${sub} and t.status = 'open' and t.assigned_user_id is not null and t.due_at < now()
      group by 1
    ),
    ids as (
      select uid from sent union select uid from replies union select uid from appts union select uid from deals
      union select uid from done union select uid from overdue
    )
    select ids.uid, coalesce(s.sent, 0) as sent, coalesce(r.first_replies, 0) as first_replies, r.median,
      coalesce(a.appointments, 0) as appointments, coalesce(a.showed, 0) as showed, coalesce(a.no_show, 0) as no_show,
      coalesce(d.won, 0) as won, coalesce(d.won_value, 0) as won_value, coalesce(d.lost, 0) as lost,
      coalesce(dn.done, 0) as done, coalesce(od.overdue, 0) as overdue
    from ids
    left join sent s on s.uid = ids.uid left join replies r on r.uid = ids.uid left join appts a on a.uid = ids.uid
    left join deals d on d.uid = ids.uid left join done dn on dn.uid = ids.uid left join overdue od on od.uid = ids.uid`);

  const counts = (r: Record<string, unknown>): TeamCounts => ({
    sent: n(r.sent),
    firstReplies: n(r.first_replies),
    medianReplySeconds: r.median == null ? null : Math.round(Number(r.median)),
    appointments: n(r.appointments),
    showed: n(r.showed),
    noShow: n(r.no_show),
    dealsWon: n(r.won),
    wonValue: n(r.won_value),
    dealsLost: n(r.lost),
    tasksDone: n(r.done),
    tasksOverdue: n(r.overdue),
  });
  const byId = new Map(rows.map((r) => [String(r.uid), counts(r)]));
  const add = (a: TeamCounts, b: TeamCounts): TeamCounts => ({
    sent: a.sent + b.sent,
    firstReplies: a.firstReplies + b.firstReplies,
    // A median doesn't add up; for "Former team members" and the totals it's worked out once more below.
    medianReplySeconds: null,
    appointments: a.appointments + b.appointments,
    showed: a.showed + b.showed,
    noShow: a.noShow + b.noShow,
    dealsWon: a.dealsWon + b.dealsWon,
    wonValue: a.wonValue + b.wonValue,
    dealsLost: a.dealsLost + b.dealsLost,
    tasksDone: a.tasksDone + b.tasksDone,
    tasksOverdue: a.tasksOverdue + b.tasksOverdue,
  });
  const activity = (c: TeamCounts) => c.sent + c.firstReplies + c.appointments + c.dealsWon + c.dealsLost + c.tasksDone + c.tasksOverdue;

  const members = new Set(team.map((t) => t.id));
  const list: TeamRow[] = team
    .map((t) => ({ userId: t.id, label: t.name ?? "Team member", ...(byId.get(t.id) ?? zero()) }))
    .sort((a, b) => activity(b) - activity(a) || a.label.localeCompare(b.label));
  const former = rows.filter((r) => !members.has(String(r.uid))).map(counts);
  const medianOf = async (ids: string[] | "all") => {
    const [x] = await tx.execute<{ median: unknown }>(sql`
      with m as (
        select m.id, m.conversation_id, m.direction, m.created_at, m.sent_by,
          lag(m.direction) over (partition by m.conversation_id order by m.created_at, m.id) as prev_dir
        from messages m
        where m.sub_account_id = ${sub} and m.direction in ('inbound', 'outbound') and m.status not in ('scheduled', 'cancelled')
          and m.created_at >= ${since} - interval '30 days'
      )
      select percentile_cont(0.5) within group (order by extract(epoch from r.created_at - i.created_at)) as median
      from m i
      join lateral (
        select o.created_at, o.sent_by from m o
        where o.conversation_id = i.conversation_id and o.direction = 'outbound' and (o.created_at, o.id) > (i.created_at, i.id)
        order by o.created_at, o.id limit 1
      ) r on true
      where i.created_at >= ${since} and i.created_at < ${until} and i.direction = 'inbound' and i.prev_dir is distinct from 'inbound' and r.sent_by is not null
        ${ids === "all" ? sql`` : sql`and not (r.sent_by = any(${`{${ids.join(",")}}`}::uuid[]))`}`);
    return x?.median == null ? null : Math.round(Number(x.median));
  };
  if (former.length) {
    const sum = former.reduce(add, zero());
    list.push({ userId: null, label: FORMER_MEMBERS, ...sum, medianReplySeconds: sum.firstReplies ? await medianOf([...members]) : null });
  }
  const totals = list.reduce<TeamCounts>((a, b) => add(a, b), zero());
  totals.medianReplySeconds = totals.firstReplies ? await medianOf("all") : null;
  return { days, rows: list, totals };
}

/** The report as table rows for a CSV (one row per team member); the route escapes the cells. */
export function teamTable(r: TeamReport): (string | number)[][] {
  const pct = (v: number | null) => (v == null ? "" : Math.round(v * 1000) / 10);
  return [
    ["Team member", "Messages sent", "First replies", "Median first reply (minutes)", "Appointments", "Showed", "No-show", "Show rate %", "Deals won", "Won value (INR)", "Deals lost", "Tasks done", "Tasks overdue now"],
    ...r.rows.map((x) => [
      x.label,
      x.sent,
      x.firstReplies,
      x.medianReplySeconds == null ? "" : Math.round(x.medianReplySeconds / 6) / 10,
      x.appointments,
      x.showed,
      x.noShow,
      pct(teamShowRate(x)),
      x.dealsWon,
      Math.round(x.wonValue * 100) / 100,
      x.dealsLost,
      x.tasksDone,
      x.tasksOverdue,
    ]),
  ];
}
