import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { badgeShelf, type BadgeCatalogEntry, type ShelfBadge } from "./community-badge-view";
import { DEFAULT_LEVELS, listBadges } from "./community-badges";
import { describeLevelStep, levelStepPickers, listLevelSteps } from "./community-point-actions";
import {
  getEngagementSettings,
  getLevels,
  getPointsRules,
  isGatedLevel,
  POINTS_RULES,
  type LevelBoard,
  type LevelBoardRow,
  type LevelCard,
  type LevelRow,
  type PointsRule,
  type StudentEngagement,
  type StudentPointsLogEntry,
} from "./community-points";

// The sample member (docs/COURSES.md "Preview as member"): what "A normal member" shows before a portal has any, so the
// team can check My progress, levels, badges and points before launch. Made in memory from the portal's own levels,
// badges and rules (read as the team member, RLS). There's no contact behind it: nothing here writes, and no list,
// count or ranking can hold it.

export type SampleSetup = {
  portalId: string;
  timezone: string;
  levels: LevelRow[];
  /** Each level's steps, already in words. */
  steps: { level: number; kind: string; text: string }[];
  /** Names and colours of the tiers paid-programme levels are for. */
  tiers: { id: string; name: string; color: string | null }[];
  badges: BadgeCatalogEntry[];
  rules: PointsRule[];
  checkinsEnabled: boolean;
  effortOnly: boolean;
  effortOnlyNotice: string | null;
};
export type SampleMember = { name: string; engagement: StudentEngagement; levelBoard: LevelBoard; badges: ShelfBadge[]; log: StudentPointsLogEntry[] };

const STREAK = 7;
/** What the sample member has done, for the badges that count it. */
const DONE: Record<string, number> = { streak: STREAK, posts: 5, comments: 12, lessons: 4, challenges: 1, events: 1 };

/** A setup without a database: the default levels and rules, and the streak badges a portal starts with. */
export const DEFAULT_SAMPLE_SETUP: SampleSetup = {
  portalId: "",
  timezone: "Asia/Kolkata",
  levels: DEFAULT_LEVELS.map((l) => ({ id: null, ...l })),
  steps: [],
  tiers: [],
  badges: [
    { id: "sample-streak-7", name: "7-day streak", description: "Active 7 days in a row", icon: "flame", color: null, image_url: null, criteria: "streak", threshold: 7 },
    { id: "sample-streak-21", name: "21-day streak", description: "Active 21 days in a row", icon: "zap", color: null, image_url: null, criteria: "streak", threshold: 21 },
    { id: "sample-streak-45", name: "45-day streak", description: "Active 45 days in a row", icon: "trophy", color: null, image_url: null, criteria: "streak", threshold: 45 },
  ],
  rules: POINTS_RULES.map((r) => ({ key: r.key, label: r.label, points: r.points, dailyCap: null, enabled: true, isDefault: true })),
  checkinsEnabled: true,
  effortOnly: false,
  effortOnlyNotice: null,
};

/** The portal's own levels, badges and rules, read as the signed-in team member (RLS). Reads only. */
export async function readSampleSetup(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<SampleSetup> {
  const { levels } = await getLevels(tx, subAccountId, portalId);
  const badges = await listBadges(tx, subAccountId, portalId);
  const rules = await getPointsRules(tx, subAccountId, portalId);
  const settings = await getEngagementSettings(tx, subAccountId, portalId);
  const steps = await listLevelSteps(tx, subAccountId, portalId);
  const names: Record<string, string> = {};
  if (steps.length) {
    const p = await levelStepPickers(tx, subAccountId, portalId);
    for (const x of [...p.modules, ...p.courses, ...p.lessons, ...p.challenges, ...p.actions]) names[x.id] = x.name;
    for (const c of p.channels) names[c.id] = c.name.split("#").at(-1)!;
  }
  const tiers = await tx.execute<{ id: string; name: string; color: string | null }>(
    sql`select id, name, badge_color as color from public.community_tiers where sub_account_id = ${subAccountId} and portal_id = ${portalId}`,
  );
  const [account] = await tx.execute<{ tz: string | null }>(sql`select nullif(timezone, '') as tz from public.sub_accounts where id = ${subAccountId}`);
  return {
    portalId,
    timezone: account?.tz ?? "Asia/Kolkata",
    levels,
    steps: steps.map((s) => ({ level: s.level, kind: s.kind, text: describeLevelStep(s, names) })),
    tiers: [...tiers],
    badges: badges.filter((b) => b.enabled).map((b) => ({ id: b.id, name: b.name, description: b.description, icon: b.icon, color: b.color, image_url: b.imageUrl, criteria: b.criteria, threshold: b.threshold })),
    rules,
    checkinsEnabled: settings.checkinsEnabled,
    effortOnly: settings.effortOnlyMode,
    effortOnlyNotice: settings.effortOnlyNotice,
  };
}

/** The sample member of a portal: on an early level part-way to the next, a week's streak, some badges earned and some not. */
export function sampleMember(setup: SampleSetup, now: Date = new Date()): SampleMember {
  const levels = setup.levels.length ? setup.levels : DEFAULT_SAMPLE_SETUP.levels;
  // Level 3, or the one before the last when there are fewer, so there's always a next level to see.
  const mine = levels[Math.min(2, Math.max(0, levels.length - 2))]!;
  const floor = Math.max(0, ...levels.filter((l) => l.level <= mine.level && l.unlockMode !== "steps").map((l) => l.minPoints));
  const above = levels.filter((l) => l.level > mine.level && !isGatedLevel(l) && l.minPoints > floor).map((l) => l.minPoints);
  const points = above.length ? Math.floor((floor + Math.min(...above)) / 2) : floor + 40;

  const reached = (b: BadgeCatalogEntry) => {
    const has = b.criteria === "points" ? points : b.criteria === "level" ? mine.level : (DONE[b.criteria] ?? 0);
    return b.criteria !== "manual" && has >= (b.threshold ?? 1);
  };
  const won = new Set(setup.badges.filter(reached).map((b) => b.id));
  // At least one earned and, with two or more, one still to earn: both looks can be checked.
  if (!won.size && setup.badges[0]) won.add(setup.badges[0].id);
  if (won.size > 1 && won.size === setup.badges.length) won.delete(setup.badges.at(-1)!.id);
  const day = (ago: number) => new Date(now.getTime() - ago * 86_400_000);
  const ymd = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: setup.timezone, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
  const earned = setup.badges
    .filter((b) => won.has(b.id))
    .map((b, i) => ({ id: b.id, name: b.name, description: b.description, icon: b.icon, color: b.color, image_url: b.image_url, awarded_at: day(i).toISOString() }));

  const rules = setup.rules.filter((r) => r.enabled && r.points > 0 && (r.key !== "daily_check_in" || setup.checkinsEnabled));
  const log: StudentPointsLogEntry[] = [];
  let left = points;
  for (const [i, r] of rules.slice(0, 8).entries()) {
    if (r.points > left) continue;
    left -= r.points;
    const at = day(i % STREAK);
    log.push({ id: 1000 - i, rule: r.key, points: r.points, source: "sample", source_id: null, day: ymd(at), at: at.toISOString(), note: null, label: r.label });
  }

  const tierOf = new Map(setup.tiers.map((t) => [t.id, t]));
  const card = (l: LevelRow): LevelCard => {
    const met = l.level <= mine.level;
    const tier = l.requiredTierId ? tierOf.get(l.requiredTierId) : undefined;
    return {
      level: l.level,
      name: l.name,
      icon: l.icon,
      badge: l.badge,
      badge_image_url: l.badgeImageUrl,
      description: l.description,
      reward: l.reward,
      min_points: l.minPoints,
      unlock_mode: l.unlockMode,
      points_ok: points >= l.minPoints,
      points_left: Math.max(0, l.minPoints - points),
      steps_ok: met,
      steps: l.unlockMode === "points" ? [] : setup.steps.filter((s) => s.level === l.level).map((s) => ({ kind: s.kind, config: {}, label: s.text, done: met })),
      tier: tier ? { ...tier, held: met, group_id: null, product_id: null } : null,
      met,
    };
  };
  const board: LevelBoardRow[] = levels.map((l) => ({ ...card(l), state: l.level < mine.level ? "finished" : l.level === mine.level ? "current" : "locked", members: 0, top: [] }));
  const next = levels.find((l) => l.level > mine.level);
  const today = ymd(now);
  return {
    name: "Sample",
    engagement: {
      portal_id: setup.portalId,
      today,
      timezone: setup.timezone,
      points,
      earns: true,
      level: mine.level,
      level_name: mine.name,
      level_icon: mine.icon,
      level_from: mine.minPoints,
      level_badge: mine.badge,
      level_badge_image_url: mine.badgeImageUrl,
      levels_total: levels.length,
      next_level: next ? { ...card(next), at: Math.max(next.minPoints, points) } : null,
      this_week: log.reduce((n, e) => n + e.points, 0),
      effort_only: setup.effortOnly,
      effort_only_notice: setup.effortOnly ? setup.effortOnlyNotice : null,
      rules: rules.map((r) => ({ key: r.key, label: r.label, points: r.points, daily_cap: r.dailyCap })),
      streaks: {
        activity: { current: STREAK, longest: 12, last_day: today },
        ...(setup.checkinsEnabled ? { checkin: { current: STREAK - 2, longest: STREAK, last_day: ymd(day(1)) } } : {}),
      },
      checkins_enabled: setup.checkinsEnabled,
      checked_in_today: false,
      badges: earned,
      team: null,
      hide_name: false,
      celebrate: { level: null, badges: [] },
    },
    // Nobody is on any level: the sample member isn't counted anywhere.
    levelBoard: { level: mine.level, members: 0, any_points: false, levels: board },
    badges: badgeShelf({ enabled: setup.badges, catalog: setup.badges, earned }),
    log,
  };
}
