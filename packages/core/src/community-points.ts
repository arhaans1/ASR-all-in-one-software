import { communityLevels, communityPointsLedger, communityPointsRules, communityPointsTotals, contacts, profiles, type UserTx } from "@asr/db";
import { and, asc, desc, eq, lt, sql } from "drizzle-orm";
import { z } from "zod";
import { LEVEL_POINTS } from "./community-levels";
import { RAIL_BOXES, railItems, type RailItem } from "./community-rail";
import type { LevelLook } from "./level-badges";
import { isPermissionDenied, UserFacingError } from "./errors";

// Community points (docs/COMMUNITY.md "Points"): a ledger per portal. Triggers and the portal's functions award and
// take back points by each portal's rules; the team changes the rules and adds manual adjustments. Points start fresh
// per portal: what members had under the old live count only keeps courses unlocked by level (see "Start fresh").

/** `portalId` left out: the account's first portal (whose id is the account's). */
export type EngagementScope = { agencyId: string; subAccountId: string; userId: string; portalId?: string };
export const portalIdOf = (s: { subAccountId: string; portalId?: string }) => s.portalId ?? s.subAccountId;

const MODERATE = "You need \"Moderate the community\" to change points, levels and badges.";
export function engagementDenied(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError(MODERATE);
  throw error;
}

/** What earns points, with the defaults a portal starts with (app.points_rule_defaults matches). */
export const POINTS_RULES = [
  { key: "post", label: "Write a post", points: 2 },
  { key: "comment", label: "Write a comment", points: 1 },
  { key: "like_received", label: "Get a like on your post or comment", points: 1 },
  { key: "lesson_completed", label: "Finish a lesson", points: 1 },
  { key: "daily_check_in", label: "Check in for the day", points: 1 },
  { key: "event_rsvp", label: "RSVP to an event", points: 1 },
  { key: "event_attended", label: "Join a live event", points: 5 },
  { key: "challenge_task_done", label: "Finish a challenge task", points: 2 },
  { key: "challenge_completed", label: "Complete a challenge", points: 10 },
  { key: "intro_post", label: "Write your introduction post", points: 5 },
  { key: "module_completed", label: "Finish a module", points: 3 },
  { key: "course_completed", label: "Finish a course", points: 10 },
  { key: "replay_watched", label: "Watch an event replay", points: 2 },
] as const;
export type PointsRuleKey = (typeof POINTS_RULES)[number]["key"];
export const POINTS_RULE_KEYS = POINTS_RULES.map((r) => r.key) as [PointsRuleKey, ...PointsRuleKey[]];

export type PointsRule = { key: PointsRuleKey; label: string; points: number; dailyCap: number | null; enabled: boolean; isDefault: boolean };

/** A portal's rules: its own over the defaults, in the defaults' order. */
export async function getPointsRules(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<PointsRule[]> {
  const rows = await tx
    .select()
    .from(communityPointsRules)
    .where(and(eq(communityPointsRules.subAccountId, subAccountId), eq(communityPointsRules.portalId, portalId)));
  return POINTS_RULES.map((d) => {
    const r = rows.find((x) => x.ruleKey === d.key);
    return r
      ? { key: d.key, label: r.label, points: r.points, dailyCap: r.dailyCap, enabled: r.enabled, isDefault: false }
      : { key: d.key, label: d.label, points: d.points, dailyCap: null, enabled: true, isDefault: true };
  });
}

const ruleInput = z.object({
  key: z.enum(POINTS_RULE_KEYS),
  label: z.string().trim().min(1, "Give the rule a label").max(60, "Keep labels under 60 characters").optional(),
  points: z.coerce.number().int("Points are whole numbers").min(0, "Points can't be negative").max(1000, "At most 1,000 points").optional(),
  /** null or 0: no daily cap. */
  dailyCap: z.union([z.coerce.number().int().min(0).max(100000), z.null()]).optional(),
  enabled: z.boolean().optional(),
});
export type PointsRuleInput = z.input<typeof ruleInput>;

/** Changes some of a portal's rules (the rest keep their values). New points apply from now on; nothing is recounted. */
export async function setPointsRules(tx: UserTx, scope: EngagementScope, input: PointsRuleInput[]) {
  const list = z.array(ruleInput).max(20).parse(input);
  const portalId = portalIdOf(scope);
  const current = await getPointsRules(tx, scope.subAccountId, portalId);
  try {
    for (const v of list) {
      const was = current.find((r) => r.key === v.key)!;
      const next = {
        label: v.label ?? was.label,
        points: v.points ?? was.points,
        dailyCap: v.dailyCap === undefined ? was.dailyCap : v.dailyCap || null,
        enabled: v.enabled ?? was.enabled,
      };
      await tx
        .insert(communityPointsRules)
        .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId, ruleKey: v.key, ...next })
        .onConflictDoUpdate({ target: [communityPointsRules.portalId, communityPointsRules.ruleKey], set: next });
    }
  } catch (error) {
    engagementDenied(error);
  }
  return getPointsRules(tx, scope.subAccountId, portalId);
}

export type PointsLogEntry = {
  id: number;
  rule: string;
  label: string;
  points: number;
  source: string;
  sourceId: string | null;
  day: string;
  at: Date;
  note: string | null;
  by: string | null;
};

/** One member's points log in a portal, newest first (25 a page, before an id). */
export async function memberPointsLog(tx: UserTx, subAccountId: string, contactId: string, opts: { portalId?: string; before?: number; limit?: number } = {}) {
  const portalId = opts.portalId ?? subAccountId;
  const rules = await getPointsRules(tx, subAccountId, portalId);
  const extra = await tx.execute<{ key: string; label: string }>(sql`
    select 'channel:' || r.channel_id::text as key, '#' || ch.name as label
    from public.community_channel_points_rules r join public.community_channels ch on ch.id = r.channel_id
    where r.sub_account_id = ${subAccountId} and r.portal_id = ${portalId}
    union all
    select 'custom:' || a.action_key, a.label from public.community_custom_point_actions a
    where a.sub_account_id = ${subAccountId} and a.portal_id = ${portalId}`);
  const rows = await tx
    .select({
      id: communityPointsLedger.id,
      rule: communityPointsLedger.ruleKey,
      points: communityPointsLedger.points,
      source: communityPointsLedger.sourceType,
      sourceId: communityPointsLedger.sourceId,
      day: communityPointsLedger.day,
      at: communityPointsLedger.createdAt,
      note: communityPointsLedger.note,
      by: profiles.fullName,
    })
    .from(communityPointsLedger)
    .leftJoin(profiles, eq(profiles.id, communityPointsLedger.createdBy))
    .where(
      and(
        eq(communityPointsLedger.subAccountId, subAccountId),
        eq(communityPointsLedger.portalId, portalId),
        eq(communityPointsLedger.contactId, contactId),
        opts.before ? lt(communityPointsLedger.id, opts.before) : undefined,
      ),
    )
    .orderBy(desc(communityPointsLedger.id))
    .limit(Math.min(Math.max(opts.limit ?? 25, 1), 100));
  const [total] = await tx
    .select({ points: communityPointsTotals.points })
    .from(communityPointsTotals)
    .where(and(eq(communityPointsTotals.portalId, portalId), eq(communityPointsTotals.contactId, contactId)));
  const entries: PointsLogEntry[] = rows.map((r) => ({
    ...r,
    label: logLabel(r.rule, rules, [...extra]),
  }));
  return { total: total?.points ?? 0, entries, nextBefore: rows.length ? rows[rows.length - 1]!.id : null };
}

/** What a ledger row's rule reads as: a rule's label, "Post in #wins" for a channel rule, a custom action's label. */
function logLabel(rule: string, rules: PointsRule[], extra: { key: string; label: string }[]) {
  if (rule === "manual") return "From the team";
  const found = rules.find((x) => x.key === rule)?.label;
  if (found) return found;
  const named = extra.find((x) => x.key === rule)?.label;
  if (rule.startsWith("channel:")) return named ? `Post in ${named}` : "Post in a channel";
  if (rule.startsWith("custom:")) return named ?? rule.slice("custom:".length).replace(/_/g, " ");
  return rule;
}

const adjustInput = z.object({
  contactId: z.uuid(),
  points: z.coerce
    .number()
    .int("Points are whole numbers")
    .min(-100000, "At most 100,000 points at a time")
    .max(100000, "At most 100,000 points at a time")
    .refine((n) => n !== 0, "Add or take away at least 1 point"),
  note: z.string().trim().max(200, "Keep the note under 200 characters").optional().default(""),
});

/** Adds (or takes away) points by hand, with a note the member sees in their log. Audited. Returns the new total. */
export async function adjustMemberPoints(tx: UserTx, scope: EngagementScope, input: z.input<typeof adjustInput>) {
  const v = adjustInput.parse(input);
  const portalId = portalIdOf(scope);
  const [c] = await tx.select({ id: contacts.id, team: contacts.teamUserId }).from(contacts).where(and(eq(contacts.id, v.contactId), eq(contacts.subAccountId, scope.subAccountId)));
  if (!c) throw new UserFacingError("That member isn't in this account.");
  if (c.team) throw new UserFacingError("The team's own profiles don't earn points.");
  try {
    await tx.insert(communityPointsLedger).values({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      portalId,
      contactId: v.contactId,
      ruleKey: "manual",
      sourceType: "manual",
      points: v.points,
      note: v.note || null,
      createdBy: scope.userId,
      day: new Date().toISOString().slice(0, 10), // the trigger sets the account's day
    });
  } catch (error) {
    if (error instanceof Error && /portal not in this account/.test(`${error.message} ${(error as { cause?: Error }).cause?.message ?? ""}`)) {
      throw new UserFacingError("That portal isn't in this account.");
    }
    engagementDenied(error);
  }
  const [t] = await tx
    .select({ points: communityPointsTotals.points })
    .from(communityPointsTotals)
    .where(and(eq(communityPointsTotals.portalId, portalId), eq(communityPointsTotals.contactId, v.contactId)));
  return { total: t?.points ?? 0 };
}

export const LEVEL_UNLOCK_MODES = ["points", "steps", "both"] as const;
export type LevelUnlockMode = (typeof LEVEL_UNLOCK_MODES)[number];
export const LEVEL_UNLOCK_MODE_LABELS: Record<LevelUnlockMode, string> = {
  points: "Points",
  steps: "Steps",
  both: "Points and steps",
};

/**
 * A portal's levels as the team sees them: its own, or the default nine. `unlockMode` other than 'points', or a
 * `requiredTierId` (a paid-programme level), makes a level "gated": points alone never reach it.
 */
export type LevelRow = {
  id: string | null;
  level: number;
  name: string;
  icon: string | null;
  minPoints: number;
  unlockMode: LevelUnlockMode;
  requiredTierId: string | null;
  /** A ready-made badge's key (LEVEL_BADGES); null: picked by the level's place. */
  badge: string | null;
  /** The team's own badge image, over the ready-made one. */
  badgeImageUrl: string | null;
  description: string | null;
  reward: string | null;
};
export const isGatedLevel = (l: Pick<LevelRow, "unlockMode" | "requiredTierId">) => l.unlockMode !== "points" || !!l.requiredTierId;
export const DEFAULT_LEVEL_NAMES = ["Newcomer", "Explorer", "Contributor", "Regular", "Insider", "Expert", "Mentor", "Champion", "Legend"] as const;

export async function getLevels(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<{ custom: boolean; levels: LevelRow[] }> {
  const rows = await tx
    .select()
    .from(communityLevels)
    .where(and(eq(communityLevels.subAccountId, subAccountId), eq(communityLevels.portalId, portalId)))
    .orderBy(asc(communityLevels.level));
  if (rows.length) {
    return {
      custom: true,
      levels: rows.map((r) => ({
        id: r.id,
        level: r.level,
        name: r.name,
        icon: r.icon,
        minPoints: r.minPoints,
        unlockMode: r.unlockMode as LevelUnlockMode,
        requiredTierId: r.requiredTierId,
        badge: r.badge,
        badgeImageUrl: r.badgeImageUrl,
        description: r.description,
        reward: r.reward,
      })),
    };
  }
  return {
    custom: false,
    levels: LEVEL_POINTS.map((p, i) => ({
      id: null,
      level: i + 1,
      name: DEFAULT_LEVEL_NAMES[i] ?? `Level ${i + 1}`,
      icon: null,
      minPoints: p,
      unlockMode: "points" as const,
      requiredTierId: null,
      badge: null,
      badgeImageUrl: null,
      description: null,
      reward: null,
    })),
  };
}

/**
 * The level points alone reach under a portal's levels, gated levels left out (the database's app.portal_level
 * matches; a member's own level can be higher through gated levels: app.member_level).
 */
export function levelOf(levels: (Pick<LevelRow, "level" | "minPoints"> & Partial<Pick<LevelRow, "unlockMode" | "requiredTierId">>)[], points: number) {
  let best = 1;
  for (const l of levels) {
    if (isGatedLevel({ unlockMode: l.unlockMode ?? "points", requiredTierId: l.requiredTierId ?? null })) continue;
    if (points >= l.minPoints && l.level > best) best = l.level;
  }
  return best;
}

// ── The portal (withService, after the signed student session) ───────────────────────────────────────────────────

export type StudentEngagement = {
  portal_id: string;
  today: string;
  /** The account's time zone (dates in the points log). */
  timezone: string;
  points: number;
  /** False for a team-only profile, which never earns points (since 1464; missing before: true). */
  earns?: boolean;
  level: number;
  level_name: string | null;
  level_icon: string | null;
  level_from: number | null;
  /** The level's badge (since 1497). */
  level_badge?: string | null;
  level_badge_image_url?: string | null;
  levels_total?: number;
  /** The very next level, however it unlocks (since 1497 with its rule, steps and tier; before, points levels only). */
  next_level: (Partial<LevelCard> & { level: number; name: string; at: number }) | null;
  this_week: number;
  /** The portal celebrates effort only (since 1493; missing before: false), with the team's note to members. */
  effort_only?: boolean;
  effort_only_notice?: string | null;
  rules: { key: string; label: string; points: number; daily_cap: number | null }[];
  streaks: Partial<Record<"activity" | "checkin", { current: number; longest: number; last_day: string | null }>>;
  checkins_enabled: boolean;
  checked_in_today: boolean;
  badges: StudentBadge[];
  team: { id: string; name: string; color: string | null; icon: string | null } | null;
  hide_name: boolean;
  celebrate: { level: { level: number; name: string; icon: string | null; badge?: string | null; badge_image_url?: string | null; reward?: string | null } | null; badges: StudentBadge[] };
};
/** One step of a level as a member sees it: done or not, what it's about and where it is in the portal. */
export type LevelCardStep = {
  kind: string;
  config: Record<string, unknown>;
  label: string | null;
  done: boolean;
  /** The module, course, lesson, channel, challenge, action or app's name. */
  name?: string;
  course_id?: string;
  lesson_id?: string | null;
  channel_id?: string;
  community_id?: string;
  general?: boolean;
  challenge_id?: string;
  app_slug?: string;
};
/** A level as one member sees it (app.member_level_card): how it unlocks and what's left. */
export type LevelCard = LevelLook & {
  description: string | null;
  reward: string | null;
  min_points: number;
  unlock_mode: LevelUnlockMode;
  points_ok: boolean;
  points_left: number;
  steps_ok: boolean;
  steps: LevelCardStep[];
  /** A paid-programme level's tier; `group_id` is the programme's Upgrade page, `product_id` its product otherwise. */
  tier: { id: string; name: string; color: string | null; held: boolean; group_id: string | null; product_id: string | null } | null;
  met: boolean;
};
export type LevelBoardPerson = { contact_id: string | null; name: string; hidden: boolean; points: number; me: boolean; avatar_url: string | null };
export type LevelBoardRow = LevelCard & { state: "finished" | "current" | "locked"; members: number; top: LevelBoardPerson[] };
export type LevelBoard = { level: number; members: number; any_points: boolean; levels: LevelBoardRow[] };

/** Every level for the Leaderboard page: the member's state on each, how many are on it and the first five. */
export async function studentLevelBoard(tx: UserTx, subAccountId: string, contactId: string): Promise<LevelBoard | null> {
  const [r] = await tx.execute<{ r: LevelBoard | null }>(sql`select app.student_level_board(${subAccountId}::uuid, ${contactId}::uuid) as r`);
  return r?.r ?? null;
}

/** The portal's level names and badges, and its right rail (docs/COMMUNITY.md "Right rail"). */
export async function portalLevelLooks(tx: UserTx, subAccountId: string): Promise<{ levels: LevelLook[]; rail: RailItem[] }> {
  const [r] = await tx.execute<{ r: { levels: LevelLook[]; rail: unknown } | null }>(sql`select app.portal_level_looks(${subAccountId}::uuid) as r`);
  return { levels: r?.r?.levels ?? [], rail: railItems(r?.r?.rail) };
}

/** The levels of the people on a page ({ contact: level }), for the badge beside their names; the team has none. */
export async function studentMemberLevels(tx: UserTx, subAccountId: string, contactIds: (string | null | undefined)[]): Promise<Record<string, number>> {
  const ids = [...new Set(contactIds.filter((c): c is string => !!c && z.uuid().safeParse(c).success))].slice(0, 500);
  if (!ids.length) return {};
  const [r] = await tx.execute<{ r: Record<string, number> | null }>(sql`select app.student_member_levels(${subAccountId}::uuid, ${`{${ids.join(",")}}`}::uuid[]) as r`);
  return r?.r ?? {};
}
export type StudentBadge = { id: string; name: string; description: string | null; icon: string | null; color: string | null; image_url: string | null; awarded_at?: string };

export async function studentEngagement(tx: UserTx, subAccountId: string, contactId: string): Promise<StudentEngagement | null> {
  const [r] = await tx.execute<{ r: StudentEngagement | null }>(sql`select app.student_engagement(${subAccountId}, ${contactId}) as r`);
  return r?.r ?? null;
}

export type StudentPointsLogEntry = { id: number; rule: string; points: number; source: string; source_id: string | null; day: string; at: string; note: string | null; label: string };
export async function studentPointsLog(tx: UserTx, subAccountId: string, contactId: string, before: number | null = null, limit = 25): Promise<StudentPointsLogEntry[]> {
  const [r] = await tx.execute<{ r: StudentPointsLogEntry[] | null }>(
    sql`select app.student_points_log(${subAccountId}, ${contactId}, ${before}::bigint, ${limit}::int) as r`,
  );
  return r?.r ?? [];
}

export type CheckinResult = { ok: boolean; reason?: "off"; new?: boolean; points?: number; streak?: number };
/**
 * A member opens an event's replay: recorded as watched (replay_watched points, once per event) and its address
 * returned; null when they can't see the event or it has no replay.
 */
export async function studentReplayOpen(tx: UserTx, subAccountId: string, contactId: string, eventId: string): Promise<string | null> {
  if (!z.uuid().safeParse(eventId).success) return null;
  const [r] = await tx.execute<{ r: string | null }>(sql`select app.student_replay_open(${subAccountId}, ${contactId}, ${eventId}) as r`);
  return r?.r ?? null;
}

export async function studentCheckin(tx: UserTx, subAccountId: string, contactId: string): Promise<CheckinResult | null> {
  const [r] = await tx.execute<{ r: CheckinResult | null }>(sql`select app.student_checkin(${subAccountId}, ${contactId}) as r`);
  return r?.r ?? null;
}

/** The celebration was shown: the level congratulated, the badges seen (each shows once). */
export async function studentCelebrated(tx: UserTx, subAccountId: string, contactId: string, level: number | null, badgeIds: string[]) {
  const ids = badgeIds.filter((b) => z.uuid().safeParse(b).success).slice(0, 50);
  await tx.execute(
    sql`select app.student_celebrated(${subAccountId}, ${contactId}, ${level}::int, ${ids.length ? sql`array[${sql.join(ids.map((b) => sql`${b}::uuid`), sql`, `)}]` : sql`null::uuid[]`})`,
  );
}

export async function studentSetBoardPrefs(tx: UserTx, subAccountId: string, contactId: string, hideName: boolean) {
  const [r] = await tx.execute<{ r: boolean }>(sql`select app.student_set_board_prefs(${subAccountId}, ${contactId}, ${hideName}) as r`);
  return r?.r ?? false;
}

// ── Leaderboard ─────────────────────────────────────────────────────────────────────────────────────────────────

export const BOARD_PERIODS = ["week", "month", "all"] as const;
export type BoardPeriod = (typeof BOARD_PERIODS)[number];
export const BOARD_FILTERS = ["group", "tier", "badge", "team"] as const;
export type BoardFilter = (typeof BOARD_FILTERS)[number];

/** ?p= on the leaderboard: week, month or all (this month when left out); the old 7d / 30d still work (as this week / this month). */
export function boardPeriod(p: string | undefined | null): BoardPeriod {
  if (p === "week" || p === "7d") return "week";
  if (p === "all") return "all";
  return "month";
}

export type BoardRow = { contact_id: string | null; name: string; hidden: boolean; points: number; rank: number; me: boolean; level: number; avatar_url: string | null };
export type Board = {
  period: BoardPeriod;
  since: string | null;
  filter: BoardFilter | null;
  filter_id: string | null;
  members: number;
  ranked: number;
  rows: BoardRow[];
  me: { points: number; rank: number | null; in_board: boolean; total: number; level: number; hide_name: boolean };
  levels: { level: number; name: string; icon: string | null; min_points: number; members: number }[];
  filters: {
    groups: { id: string; name: string }[];
    tiers: { id: string; name: string }[];
    badges: { id: string; name: string }[];
    teams: { id: string; name: string; color: string | null }[];
  };
};

/** The leaderboard for a member (the team never ranks; hidden names show as "Anonymous"). */
export async function studentBoard(
  tx: UserTx,
  subAccountId: string,
  contactId: string,
  opts: { period?: BoardPeriod; filter?: BoardFilter | null; filterId?: string | null; limit?: number } = {},
): Promise<Board | null> {
  const filter = opts.filter && BOARD_FILTERS.includes(opts.filter) && opts.filterId && z.uuid().safeParse(opts.filterId).success ? opts.filter : null;
  const [r] = await tx.execute<{ r: Board | null }>(
    sql`select app.student_board(${subAccountId}, ${contactId}, ${opts.period ?? "all"}, ${filter}, ${filter ? opts.filterId! : null}::uuid, ${opts.limit ?? 50}::int) as r`,
  );
  return r?.r ?? null;
}

/** A page of the full member list: everyone, ranked first; `rank` is null for members without points in the period. */
export type BoardPage = Omit<Board, "rows" | "levels" | "me"> & {
  q: string | null;
  limit: number;
  offset: number;
  /** How many the search found (everyone without one). */
  total: number;
  rows: (Omit<BoardRow, "rank"> & { rank: number | null })[];
  /** The member's own rank and place in the whole list, however far down. */
  me: Board["me"] & { name: string; position: number | null; avatar_url: string | null };
};
export const BOARD_PAGE_SIZE = 25;

/** The full member list for a member, searched by name and a page at a time (from 1). */
export async function studentBoardPage(
  tx: UserTx,
  subAccountId: string,
  contactId: string,
  opts: { period?: BoardPeriod; filter?: BoardFilter | null; filterId?: string | null; q?: string | null; page?: number } = {},
): Promise<BoardPage | null> {
  const filter = opts.filter && BOARD_FILTERS.includes(opts.filter) && opts.filterId && z.uuid().safeParse(opts.filterId).success ? opts.filter : null;
  const page = Math.min(Math.max(Math.floor(opts.page ?? 1) || 1, 1), 10_000);
  const [r] = await tx.execute<{ r: BoardPage | null }>(
    sql`select app.student_board_page(${subAccountId}::uuid, ${contactId}::uuid, ${opts.period ?? "all"}::text, ${filter}::text, ${filter ? opts.filterId! : null}::uuid,
      ${(opts.q ?? "").trim().slice(0, 60)}::text, ${BOARD_PAGE_SIZE}::int, ${(page - 1) * BOARD_PAGE_SIZE}::int) as r`,
  );
  return r?.r ?? null;
}

/**
 * The leaderboard as the team sees it (RLS): the same ranking as members' board (portal members only, never the
 * team), with real names and a `hidden` flag for members who hide their name from other members.
 */
export async function teamBoard(
  tx: UserTx,
  subAccountId: string,
  portalId: string = subAccountId,
  opts: { period?: string; filter?: BoardFilter; filterId?: string; limit?: number } = {},
) {
  const period = boardPeriod(opts.period);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const f = opts.filter && opts.filterId ? opts.filter : null;
  const id = f ? opts.filterId! : null;
  const rows = await tx.execute<{ contact_id: string; name: string; hidden: boolean; points: number; total: number; rank: number; avatar_url: string | null }>(sql`
    with tz as (select coalesce(nullif(s.timezone, ''), 'Asia/Kolkata') as tz from public.sub_accounts s where s.id = ${subAccountId}),
    since as (select case ${period}::text when 'week' then date_trunc('week', (now() at time zone (select tz from tz)))::date
                                    when 'month' then date_trunc('month', (now() at time zone (select tz from tz)))::date end as d),
    pts as (
      select t.contact_id, t.points from public.community_points_totals t where (select d from since) is null and t.portal_id = ${portalId}
      union all
      select d.contact_id, sum(d.points)::int from public.community_points_daily d
      where (select d from since) is not null and d.portal_id = ${portalId} and d.day >= (select d from since) group by d.contact_id),
    m as (
      select p.contact_id, p.points from pts p join public.contacts c on c.id = p.contact_id and c.team_user_id is null
      where p.points > 0 and case ${f}::text
        when 'group' then exists (select 1 from public.community_members cm where cm.community_id = ${id}::uuid and cm.contact_id = p.contact_id and cm.status = 'active')
        when 'tier' then exists (select 1 from public.community_member_tiers mt where mt.portal_id = ${portalId} and mt.tier_id = ${id}::uuid and mt.contact_id = p.contact_id and mt.status = 'active')
        when 'badge' then exists (select 1 from public.community_member_badges mb where mb.badge_id = ${id}::uuid and mb.contact_id = p.contact_id)
        when 'team' then exists (select 1 from public.community_team_members tm where tm.portal_id = ${portalId} and tm.team_id = ${id}::uuid and tm.contact_id = p.contact_id)
        else true end)
    select m.contact_id, coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Member') as name,
      coalesce(b.hide_name, false) as hidden, m.points, coalesce(t.points, 0) as total,
      (rank() over (order by m.points desc))::int as rank, mp.avatar_url
    from m join public.contacts c on c.id = m.contact_id
    left join public.community_leaderboard_prefs b on b.portal_id = ${portalId} and b.contact_id = m.contact_id
    left join public.community_points_totals t on t.portal_id = ${portalId} and t.contact_id = m.contact_id
    left join public.member_profiles mp on mp.contact_id = m.contact_id
    order by m.points desc, m.contact_id limit ${limit}`);
  // Their real levels (steps and paid-programme levels too), as members see them.
  const real = rows.length
    ? await tx.execute<{ contact_id: string; level: number }>(
        sql`select contact_id, level from app.team_member_levels(${subAccountId}::uuid, ${portalId}::uuid, ${`{${rows.map((r) => r.contact_id).join(",")}}`}::uuid[])`,
      )
    : [];
  const level = new Map([...real].map((r) => [r.contact_id, r.level]));
  return { period, filter: f, filterId: id, rows: rows.map((r) => ({ ...r, level: level.get(r.contact_id) ?? 1 })) };
}

// ── The portal's engagement settings ────────────────────────────────────────────────────────────────────────────

const widgetText = (max: number) => z.string().trim().max(max).optional();
const widgetUrl = z.union([z.string().trim().max(1000).regex(/^(https:\/\/[^\s"<>]+|\/[A-Za-z0-9/_?=&.%-]*)$/, "Use an https:// link or a page of the portal (/calendar)"), z.literal("")]).optional();
export const feedWidgetsInput = z.object({
  hero: z
    .object({
      enabled: z.boolean().optional(),
      title: widgetText(80),
      body: widgetText(300),
      imageUrl: z.union([z.string().trim().max(1000).regex(/^https:\/\/[^\s"<>]+$/, "Use an https:// image link"), z.literal("")]).optional(),
      ctaLabel: widgetText(40),
      ctaUrl: widgetUrl,
    })
    .optional(),
  countdown: z.object({ enabled: z.boolean().optional() }).optional(),
  events: z.object({ enabled: z.boolean().optional() }).optional(),
  /** The feed's right rail: its boxes in order, each shown or not (boxes left out keep the default order, shown, at the end). */
  rail: z.array(z.object({ key: z.enum(RAIL_BOXES), show: z.boolean().default(true) })).max(RAIL_BOXES.length, "Each box once").optional(),
});
export type FeedWidgetsInput = z.input<typeof feedWidgetsInput>;

export type EngagementSettings = {
  widgets: z.output<typeof feedWidgetsInput>;
  replayChannelId: string | null;
  recordingsPage: boolean;
  checkinsEnabled: boolean;
  /**
   * Effort-only mode (docs/COMMUNITY.md "Effort-only mode"): points, levels and badges reward effort only, never
   * health numbers or money results; level steps must be effort steps. Members see `effortOnlyNotice`.
   */
  effortOnlyMode: boolean;
  /** Where members share results (wins) instead, if the team picked one. */
  winsChannelId: string | null;
  effortOnlyNotice: string | null;
};

export async function getEngagementSettings(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<EngagementSettings> {
  const [row] = await tx.execute<{
    widgets: unknown;
    replay_channel_id: string | null;
    recordings_page: boolean;
    checkins_enabled: boolean;
    effort_only_mode: boolean;
    wins_channel_id: string | null;
    effort_only_notice: string | null;
  }>(sql`
    select widgets, replay_channel_id, recordings_page, checkins_enabled, effort_only_mode, wins_channel_id, effort_only_notice
    from public.community_engagement_settings
    where sub_account_id = ${subAccountId} and portal_id = ${portalId}`);
  const widgets = feedWidgetsInput.safeParse(row?.widgets ?? {});
  return {
    widgets: widgets.success ? widgets.data : {},
    replayChannelId: row?.replay_channel_id ?? null,
    recordingsPage: row?.recordings_page ?? false,
    checkinsEnabled: row?.checkins_enabled ?? true,
    effortOnlyMode: row?.effort_only_mode ?? false,
    winsChannelId: row?.wins_channel_id ?? null,
    effortOnlyNotice: row?.effort_only_notice ?? null,
  };
}

const settingsInput = z.object({
  widgets: feedWidgetsInput.optional(),
  replayChannelId: z.union([z.uuid(), z.literal(""), z.null()]).optional(),
  recordingsPage: z.boolean().optional(),
  checkinsEnabled: z.boolean().optional(),
  effortOnlyMode: z.boolean().optional(),
  winsChannelId: z.union([z.uuid(), z.literal(""), z.null()]).optional(),
  effortOnlyNotice: z.union([z.string().trim().max(2000, "Keep the note under 2,000 characters"), z.null()]).optional(),
});
export type EngagementSettingsInput = z.input<typeof settingsInput>;

/** Changes some engagement settings of a portal (widgets merge with what's there; the list of badges kept beside them stays: syncBadgeCatalog). */
export async function setEngagementSettings(tx: UserTx, scope: EngagementScope, input: EngagementSettingsInput) {
  const v = settingsInput.parse(input);
  const portalId = portalIdOf(scope);
  const now = await getEngagementSettings(tx, scope.subAccountId, portalId);
  const widgets = v.widgets
    ? {
        hero: { ...now.widgets.hero, ...v.widgets.hero },
        countdown: { ...now.widgets.countdown, ...v.widgets.countdown },
        events: { ...now.widgets.events, ...v.widgets.events },
        ...(v.widgets.rail ? { rail: railItems(v.widgets.rail) } : now.widgets.rail ? { rail: now.widgets.rail } : {}),
      }
    : now.widgets;
  const next = {
    widgets,
    replayChannelId: v.replayChannelId === undefined ? now.replayChannelId : v.replayChannelId || null,
    recordingsPage: v.recordingsPage ?? now.recordingsPage,
    checkinsEnabled: v.checkinsEnabled ?? now.checkinsEnabled,
    effortOnlyMode: v.effortOnlyMode ?? now.effortOnlyMode,
    winsChannelId: v.winsChannelId === undefined ? now.winsChannelId : v.winsChannelId || null,
    effortOnlyNotice: v.effortOnlyNotice === undefined ? now.effortOnlyNotice : v.effortOnlyNotice || null,
  };
  if (next.effortOnlyMode && !now.effortOnlyMode) {
    const blocking = await effortOnlyConflicts(tx, scope.subAccountId, portalId);
    if (blocking.length) {
      throw new UserFacingError(
        `Effort-only mode can't go on while these level steps count results, not effort: ${blocking.slice(0, 5).join("; ")}. Remove them or mark them as effort first.`,
      );
    }
  }
  try {
    await tx.execute(sql`
      insert into public.community_engagement_settings as s (agency_id, sub_account_id, portal_id, widgets, replay_channel_id, recordings_page, checkins_enabled,
        effort_only_mode, wins_channel_id, effort_only_notice)
      values (${scope.agencyId}, ${scope.subAccountId}, ${portalId}, ${JSON.stringify(next.widgets)}::jsonb, ${next.replayChannelId}::uuid, ${next.recordingsPage}, ${next.checkinsEnabled},
        ${next.effortOnlyMode}, ${next.winsChannelId}::uuid, ${next.effortOnlyNotice})
      on conflict (portal_id) do update set
        widgets = excluded.widgets || case when s.widgets ? 'badgeCatalog' then jsonb_build_object('badgeCatalog', s.widgets -> 'badgeCatalog') else '{}'::jsonb end, replay_channel_id = excluded.replay_channel_id,
        recordings_page = excluded.recordings_page, checkins_enabled = excluded.checkins_enabled,
        effort_only_mode = excluded.effort_only_mode, wins_channel_id = excluded.wins_channel_id, effort_only_notice = excluded.effort_only_notice`);
  } catch (error) {
    const text = error instanceof Error ? `${error.message} ${(error as { cause?: Error }).cause?.message ?? ""}` : "";
    if (/replay channel/i.test(text)) throw new UserFacingError("Pick a channel in this account for replays.");
    if (/wins channel/i.test(text)) throw new UserFacingError("Pick a channel of this portal for wins.");
    engagementDenied(error);
  }
  return getEngagementSettings(tx, scope.subAccountId, portalId);
}

/**
 * Level steps of a portal that would count results, not effort (each as "Level 3: <step>"): custom actions not marked
 * as effort, and steps the team marked as not effort-safe (an app event that records a number, say).
 */
export async function effortOnlyConflicts(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<string[]> {
  const rows = await tx.execute<{ level: number; label: string }>(sql`
    select l.level, coalesce(r.label, a.label, r.kind) as label
    from public.community_level_requirements r
    join public.community_levels l on l.id = r.level_id
    left join public.community_custom_point_actions a on r.kind = 'custom_action' and a.portal_id = r.portal_id and a.action_key = r.config ->> 'action_key'
    where r.sub_account_id = ${subAccountId} and r.portal_id = ${portalId}
      and (not r.effort_only_safe or (r.kind = 'custom_action' and a.is_effort_only is false))
    order by l.level, r.position`);
  return rows.map((r) => `level ${r.level}: ${r.label}`);
}
