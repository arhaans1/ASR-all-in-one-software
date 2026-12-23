import { communityPendingPosts, contacts, type UserTx } from "@asr/db";
import { and, eq, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { reportWindow, type ReportRange } from "./report-window";

// Engagement analytics, the upgrade funnel and the moderation queue (docs/COMMUNITY.md "Engagement analytics",
// "Moderation queue"). Read as the team member (RLS: Community); the team's own portal profiles never earn, so they're
// never counted.

export type EngagementAnalytics = {
  days: number;
  since: string;
  /** Members with any points in the period, and the points given (net of take-backs). */
  activeMembers: number;
  points: number;
  checkins: number;
  badgesAwarded: number;
  rsvps: number;
  attended: number;
  challengeJoins: number;
  challengeCompletions: number;
  /** Members on a 7-day-or-longer activity streak today. */
  onStreak: number;
  daily: { day: string; active: number; points: number }[];
  byRule: { rule: string; points: number; members: number }[];
  topMembers: { contactId: string; name: string; points: number }[];
};

const span = (days: number) => Math.min(Math.max(Math.round(days) || 30, 1), 365);

/** A portal's engagement over the last `days` days, or a first and last day (the account's clock). */
export async function engagementAnalytics(tx: UserTx, subAccountId: string, opts: { portalId?: string; days?: number; range?: ReportRange } = {}): Promise<EngagementAnalytics> {
  const portalId = opts.portalId ?? subAccountId;
  const { days, tz, firstDay, lastDay } = reportWindow(subAccountId, opts.range ?? span(opts.days ?? 30));
  const inDays = (day: SQL) => sql`${day} >= ${firstDay} and ${day} <= ${lastDay}`;
  const [head] = await tx.execute<Record<string, number | string>>(sql`
    select ${firstDay}::text as since,
      (select count(distinct l.contact_id) from public.community_points_ledger l
        where l.sub_account_id = ${subAccountId} and l.portal_id = ${portalId} and ${inDays(sql`l.day`)} and l.points > 0)::int as active,
      coalesce((select sum(l.points) from public.community_points_ledger l
        where l.sub_account_id = ${subAccountId} and l.portal_id = ${portalId} and ${inDays(sql`l.day`)}), 0)::int as points,
      (select count(*) from public.community_checkins c where c.sub_account_id = ${subAccountId} and c.portal_id = ${portalId} and ${inDays(sql`c.day`)})::int as checkins,
      (select count(*) from public.community_member_badges b where b.sub_account_id = ${subAccountId} and b.portal_id = ${portalId}
        and ${inDays(sql`(b.created_at at time zone ${tz})::date`)})::int as badges,
      (select count(*) from public.community_event_rsvps r join public.community_events ev on ev.id = r.event_id
        join public.communities cm on cm.id = ev.community_id
        where r.sub_account_id = ${subAccountId} and cm.portal_id = ${portalId} and ${inDays(sql`(r.created_at at time zone ${tz})::date`)})::int as rsvps,
      (select count(*) from public.community_event_attendance a join public.community_events ev on ev.id = a.event_id
        join public.communities cm on cm.id = ev.community_id
        where a.sub_account_id = ${subAccountId} and cm.portal_id = ${portalId} and a.seconds >= 120
          and ${inDays(sql`(a.first_seen at time zone ${tz})::date`)})::int as attended,
      (select count(*) from public.community_challenge_members m join public.community_challenges ch on ch.id = m.challenge_id
        where m.sub_account_id = ${subAccountId} and ch.portal_id = ${portalId} and ${inDays(sql`(m.created_at at time zone ${tz})::date`)})::int as joins,
      (select count(*) from public.community_challenge_members m join public.community_challenges ch on ch.id = m.challenge_id
        where m.sub_account_id = ${subAccountId} and ch.portal_id = ${portalId} and m.completed_at is not null
          and ${inDays(sql`(m.completed_at at time zone ${tz})::date`)})::int as completions,
      (select count(*) from public.community_member_streaks s where s.sub_account_id = ${subAccountId} and s.portal_id = ${portalId}
        and s.kind = 'activity' and s.current >= 7 and s.last_day >= (now() at time zone ${tz})::date - 1)::int as streaks`);
  const daily = await tx.execute<{ day: string; active: number; points: number }>(sql`
    select d.day::date::text as day,
      (select count(distinct x.contact_id) from public.community_points_daily x
        where x.sub_account_id = ${subAccountId} and x.portal_id = ${portalId} and x.day = d.day::date and x.points > 0)::int as active,
      coalesce((select sum(x.points) from public.community_points_daily x
        where x.sub_account_id = ${subAccountId} and x.portal_id = ${portalId} and x.day = d.day::date), 0)::int as points
    from generate_series(${firstDay}, ${lastDay}, interval '1 day') as d(day)
    order by d.day`);
  const byRule = await tx.execute<{ rule: string; points: number; members: number }>(sql`
    select l.rule_key as rule, sum(l.points)::int as points, count(distinct l.contact_id)::int as members
    from public.community_points_ledger l
    where l.sub_account_id = ${subAccountId} and l.portal_id = ${portalId} and ${inDays(sql`l.day`)}
    group by l.rule_key having sum(l.points) <> 0 order by 2 desc`);
  const top = await tx.execute<{ contact_id: string; name: string; points: number }>(sql`
    select x.contact_id, coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Member') as name, x.points::int as points
    from (select d.contact_id, sum(d.points) as points from public.community_points_daily d
          where d.sub_account_id = ${subAccountId} and d.portal_id = ${portalId} and ${inDays(sql`d.day`)}
          group by d.contact_id having sum(d.points) > 0 order by 2 desc limit 10) x
    join public.contacts c on c.id = x.contact_id
    order by x.points desc`);
  const n = (k: string) => Number(head?.[k] ?? 0);
  return {
    days,
    since: String(head?.since ?? ""),
    activeMembers: n("active"),
    points: n("points"),
    checkins: n("checkins"),
    badgesAwarded: n("badges"),
    rsvps: n("rsvps"),
    attended: n("attended"),
    challengeJoins: n("joins"),
    challengeCompletions: n("completions"),
    onStreak: n("streaks"),
    daily: [...daily].map((d) => ({ day: d.day, active: Number(d.active), points: Number(d.points) })),
    byRule: [...byRule].map((r) => ({ rule: r.rule, points: Number(r.points), members: Number(r.members) })),
    topMembers: [...top].map((t) => ({ contactId: t.contact_id, name: t.name, points: Number(t.points) })),
  };
}

export const FUNNEL_STEPS = ["locked_view", "upgrade_view", "checkout_start", "purchase"] as const;
export type FunnelStep = (typeof FUNNEL_STEPS)[number];
export const FUNNEL_STEP_LABELS: Record<FunnelStep, string> = {
  locked_view: "Saw something locked",
  upgrade_view: "Opened an upgrade page",
  checkout_start: "Started checkout",
  purchase: "Bought a tier",
};

export type UpgradeFunnel = {
  days: number;
  steps: { step: FunnelStep; label: string; members: number; events: number; rate: number | null }[];
  byTier: { tierId: string | null; tier: string; upgradeViews: number; checkouts: number; purchases: number }[];
};

/** The upgrade funnel over the last `days` days: distinct members at each step, and the share of the step before. */
export async function upgradeFunnelAnalytics(tx: UserTx, subAccountId: string, opts: { portalId?: string; days?: number; range?: ReportRange } = {}): Promise<UpgradeFunnel> {
  const portalId = opts.portalId ?? subAccountId;
  const { days, since, until } = reportWindow(subAccountId, opts.range ?? span(opts.days ?? 30));
  const rows = await tx.execute<{ step: FunnelStep; members: number; events: number }>(sql`
    select f.step, count(distinct f.contact_id)::int as members, count(*)::int as events
    from public.community_funnel_events f
    where f.sub_account_id = ${subAccountId} and f.portal_id = ${portalId} and f.created_at >= ${since} and f.created_at < ${until}
    group by f.step`);
  const tiers = await tx.execute<{ tier_id: string | null; tier: string; upgrade_views: number; checkouts: number; purchases: number }>(sql`
    select f.tier_id, coalesce(t.name, 'Any tier') as tier,
      count(distinct f.contact_id) filter (where f.step = 'upgrade_view')::int as upgrade_views,
      count(distinct f.contact_id) filter (where f.step = 'checkout_start')::int as checkouts,
      count(distinct f.contact_id) filter (where f.step = 'purchase')::int as purchases
    from public.community_funnel_events f left join public.community_tiers t on t.id = f.tier_id
    where f.sub_account_id = ${subAccountId} and f.portal_id = ${portalId} and f.created_at >= ${since} and f.created_at < ${until}
    group by f.tier_id, t.name order by 5 desc, 3 desc`);
  const steps = FUNNEL_STEPS.map((step, i) => {
    const r = [...rows].find((x) => x.step === step);
    const prev = i > 0 ? [...rows].find((x) => x.step === FUNNEL_STEPS[i - 1]) : null;
    const members = Number(r?.members ?? 0);
    return {
      step,
      label: FUNNEL_STEP_LABELS[step],
      members,
      events: Number(r?.events ?? 0),
      rate: i === 0 ? null : prev && Number(prev.members) > 0 ? members / Number(prev.members) : null,
    };
  });
  return {
    days,
    steps,
    byTier: [...tiers].map((t) => ({
      tierId: t.tier_id,
      tier: t.tier,
      upgradeViews: Number(t.upgrade_views),
      checkouts: Number(t.checkouts),
      purchases: Number(t.purchases),
    })),
  };
}

/**
 * A step toward an upgrade, from the portal's server after the signed student session (withService; never from the
 * browser). 'purchase' is recorded by the database when a payment gives a tier. Repeats within a minute are dropped.
 */
export async function recordFunnelEvent(tx: UserTx, subAccountId: string, contactId: string | null, step: Exclude<FunnelStep, "purchase">, opts: { tierId?: string | null; ref?: string | null } = {}) {
  if (!FUNNEL_STEPS.includes(step) || step === ("purchase" as FunnelStep)) return;
  const tierId = opts.tierId && z.uuid().safeParse(opts.tierId).success ? opts.tierId : null;
  await tx.execute(sql`select app.record_funnel_event(${subAccountId}, ${contactId}::uuid, ${step}, ${tierId}::uuid, ${opts.ref ? opts.ref.slice(0, 200) : null})`);
}

// ── Moderation queue ────────────────────────────────────────────────────────────────────────────────────────────

export type ModerationItem =
  | { kind: "pending_post"; id: string; communityId: string; communityName: string; title: string | null; body: string; imageUrl: string | null; author: string; at: Date }
  | { kind: "report"; id: string; at: Date | null; target: string | null; reason: string | null; status: string | null; raw: Record<string, unknown> };

/**
 * Everything waiting for the team in one list: members' posts waiting for approval and, once community reports exist
 * (they're added by another part of the community work), open reports. Oldest first.
 */
export async function moderationQueue(tx: UserTx, subAccountId: string, opts: { portalId?: string; limit?: number } = {}) {
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const pending = await tx
    .select({
      id: communityPendingPosts.id,
      communityId: communityPendingPosts.communityId,
      communityName: sql<string>`(select cm.name from public.communities cm where cm.id = ${communityPendingPosts.communityId})`,
      title: communityPendingPosts.title,
      body: communityPendingPosts.body,
      imageUrl: communityPendingPosts.imageUrl,
      at: communityPendingPosts.createdAt,
      author: sql<string>`coalesce((select nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), '') from ${contacts} c where c.id = ${communityPendingPosts.authorContactId}), 'Member')`,
    })
    .from(communityPendingPosts)
    .where(
      and(
        eq(communityPendingPosts.subAccountId, subAccountId),
        opts.portalId ? sql`exists (select 1 from public.communities cm where cm.id = ${communityPendingPosts.communityId} and cm.portal_id = ${opts.portalId})` : undefined,
      ),
    )
    .orderBy(communityPendingPosts.createdAt)
    .limit(limit);
  const items: ModerationItem[] = pending.map((p) => ({ kind: "pending_post", ...p }));
  // Reports: read only when the table is there (to_regclass), through its own row-level security.
  const [has] = await tx.execute<{ t: string | null }>(sql`select to_regclass('public.community_reports')::text as t`);
  if (has?.t) {
    const reports = await tx.execute<{ r: Record<string, unknown> }>(
      sql`select to_jsonb(r) as r from public.community_reports r where r.sub_account_id = ${subAccountId} limit ${limit}`,
    );
    for (const { r } of reports) {
      const status = typeof r.status === "string" ? r.status : null;
      if (status && !["open", "pending", "new"].includes(status)) continue;
      if (opts.portalId && typeof r.portal_id === "string" && r.portal_id !== opts.portalId) continue;
      items.push({
        kind: "report",
        id: String(r.id ?? ""),
        at: typeof r.created_at === "string" ? new Date(r.created_at) : null,
        target: String(r.post_id ?? r.comment_id ?? r.target_id ?? r.contact_id ?? "") || null,
        reason: typeof r.reason === "string" ? r.reason : typeof r.note === "string" ? r.note : null,
        status,
        raw: r,
      });
    }
  }
  return items.sort((a, b) => (a.at?.getTime() ?? 0) - (b.at?.getTime() ?? 0)).slice(0, limit);
}

// ── The admin's pickers ─────────────────────────────────────────────────────────────────────────────────────────

export type EngagementPickers = {
  members: { id: string; name: string }[];
  channels: { id: string; name: string; community: string }[];
  events: {
    id: string;
    title: string;
    startsAt: Date;
    community: string;
    joinType: string;
    youtubeUrl: string | null;
    coverUrl: string | null;
    rsvpEnabled: boolean;
    rsvpLimit: number | null;
    replayUrl: string | null;
    replayChannelId: string | null;
    seriesLabel: string | null;
    repeat: string | null;
  }[];
};

/**
 * What the Engagement admin picks from, in one portal (as the person, RLS): its members (active in any of its
 * communities, team contacts left out), its channels (for the replay) and its events (newest first).
 */
export async function engagementPickers(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<EngagementPickers> {
  const members = await tx.execute<{ id: string; name: string }>(sql`
    select c.id, coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Member') as name
    from public.contacts c
    where c.sub_account_id = ${subAccountId} and c.team_user_id is null
      and exists (select 1 from public.community_members m join public.communities x on x.id = m.community_id
        where m.contact_id = c.id and m.status = 'active' and x.portal_id = ${portalId})
    order by 2 limit 500`);
  const channels = await tx.execute<{ id: string; name: string; community: string }>(sql`
    select ch.id, ch.name, x.name as community from public.community_channels ch join public.communities x on x.id = ch.community_id
    where ch.sub_account_id = ${subAccountId} and x.portal_id = ${portalId}
    order by x.kind = 'general' desc, x.name, ch.position limit 300`);
  const events = await tx.execute<{
    id: string; title: string; starts_at: string; community: string; join_type: string; youtube_url: string | null; cover_url: string | null;
    rsvp_enabled: boolean; rsvp_limit: number | null; replay_url: string | null; replay_channel_id: string | null; series_label: string | null; repeat: string | null;
  }>(sql`
    select e.id, e.title, e.starts_at, x.name as community, e.join_type, e.youtube_url, e.cover_url, e.rsvp_enabled, e.rsvp_limit, e.replay_url,
      e.replay_channel_id, e.series_label, e.repeat
    from public.community_events e join public.communities x on x.id = e.community_id
    where e.sub_account_id = ${subAccountId} and x.portal_id = ${portalId}
    order by e.starts_at desc limit 100`);
  return {
    members: [...members],
    channels: [...channels],
    events: [...events].map((e) => ({
      id: e.id,
      title: e.title,
      startsAt: new Date(e.starts_at),
      community: e.community,
      joinType: e.join_type,
      youtubeUrl: e.youtube_url,
      coverUrl: e.cover_url,
      rsvpEnabled: e.rsvp_enabled,
      rsvpLimit: e.rsvp_limit,
      replayUrl: e.replay_url,
      replayChannelId: e.replay_channel_id,
      seriesLabel: e.series_label,
      repeat: e.repeat,
    })),
  };
}
