import {
  communityBadges,
  communityLevels,
  communityMemberBadges,
  communityTeamMembers,
  communityTeams,
  contacts,
  type UserTx,
} from "@asr/db";
import { and, asc, count, eq, gt, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import {
  DEFAULT_LEVEL_NAMES,
  engagementDenied,
  getLevels,
  isGatedLevel,
  LEVEL_UNLOCK_MODES,
  portalIdOf,
  type EngagementScope,
  type LevelRow,
} from "./community-points";
import type { BadgeCatalogEntry } from "./community-badge-view";
import { LEVEL_POINTS } from "./community-levels";
import { LEVEL_BADGE_KEYS } from "./level-badges";
import { UserFacingError } from "./errors";

// Levels, badges and teams (docs/COMMUNITY.md "Levels and badges", "Teams"): per portal, managed by the team with
// "Moderate the community" (or account admins); RLS checks it, these functions turn a refusal into a plain sentence.

const icon = z.string().trim().max(40, "Keep the icon name short").optional().nullable();
const color = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^#[0-9a-f]{6}$/, "Pick a colour like #1f7a5c")
  .optional()
  .nullable();

// ── Levels ──────────────────────────────────────────────────────────────────────────────────────────────────────

export { getLevels };

const levelInput = z.object({
  level: z.coerce.number().int().min(1, "Levels start at 1").max(20, "At most 20 levels"),
  name: z.string().trim().min(1, "Name the level").max(40, "Keep names under 40 characters"),
  icon,
  minPoints: z.coerce.number().int().min(0, "Points can't be negative").max(100_000_000),
  /** How the level is reached (left out: kept, or 'points' for a new level). Level 1 is always 'points'. */
  unlockMode: z.enum(LEVEL_UNLOCK_MODES).optional(),
  /** A paid-programme level: only members holding this tier (or a higher one) reach it. null: none; left out: kept. */
  requiredTierId: z.union([z.uuid(), z.literal(""), z.null()]).optional(),
  /** How it looks and what it gives. Each: null or "" clears it; left out: kept. */
  badge: z.union([z.enum(LEVEL_BADGE_KEYS, "Pick one of the ready-made badges"), z.literal(""), z.null()]).optional(),
  badgeImageUrl: z.union([z.string().trim().max(1000).regex(/^https:\/\/[^\s"<>]+$/, "Use an https:// image link"), z.literal(""), z.null()]).optional(),
  description: z.string().trim().max(200, "Keep descriptions under 200 characters").optional().nullable(),
  reward: z.string().trim().max(120, "Keep rewards under 120 characters").optional().nullable(),
});
export type LevelInput = z.input<typeof levelInput>;

function levelProblem(error: unknown) {
  const text = error instanceof Error ? `${error.message} ${(error as { cause?: Error }).cause?.message ?? ""}` : "";
  if (/tier not in this portal/.test(text)) throw new UserFacingError("Pick a tier of this portal.");
  if (/community_levels_first_check/.test(text)) throw new UserFacingError("Level 1 is where everyone starts: it can't need steps or a tier.");
  engagementDenied(error);
}

const keep = (next: string | null | undefined, was: string | null | undefined) => (next === undefined ? (was ?? null) : next || null);

/**
 * Sets a portal's levels (1 to 20, level 1 at 0 points; among levels reached by points alone, more points for each
 * next one). Levels are kept by number, so a level's steps stay with it; levels past the list are removed (with
 * their steps). Empty: back to the default nine.
 */
export async function setLevels(tx: UserTx, scope: EngagementScope, input: LevelInput[]) {
  const list = z.array(levelInput).max(20).parse(input).sort((a, b) => a.level - b.level);
  const portalId = portalIdOf(scope);
  const { levels: current, custom } = await getLevels(tx, scope.subAccountId, portalId);
  const rows = list.map((l) => {
    const was = custom ? current.find((c) => c.level === l.level) : undefined;
    return {
      level: l.level,
      name: l.name,
      // Left out: what the level had stays (its look and reward are never wiped by a form that doesn't show them).
      icon: keep(l.icon, was?.icon),
      badge: keep(l.badge, was?.badge),
      badgeImageUrl: keep(l.badgeImageUrl, was?.badgeImageUrl),
      description: keep(l.description, was?.description),
      reward: keep(l.reward, was?.reward),
      minPoints: l.minPoints,
      unlockMode: l.level === 1 ? ("points" as const) : (l.unlockMode ?? was?.unlockMode ?? "points"),
      requiredTierId: l.level === 1 ? null : l.requiredTierId === undefined ? (was?.requiredTierId ?? null) : l.requiredTierId || null,
    };
  });
  if (rows.length) {
    if (rows[0]!.level !== 1 || rows[0]!.minPoints !== 0) throw new UserFacingError("Level 1 starts at 0 points.");
    let prev = rows[0]!;
    rows.forEach((l, i) => {
      if (l.level !== i + 1) throw new UserFacingError("Number the levels 1, 2, 3… without gaps.");
      if (i === 0 || isGatedLevel(l)) return;
      if (l.minPoints <= prev.minPoints) throw new UserFacingError(`Level ${l.level} needs more points than level ${prev.level}.`);
      prev = l;
    });
  }
  try {
    if (!rows.length) {
      await tx.delete(communityLevels).where(and(eq(communityLevels.subAccountId, scope.subAccountId), eq(communityLevels.portalId, portalId)));
    } else {
      await tx
        .delete(communityLevels)
        .where(and(eq(communityLevels.subAccountId, scope.subAccountId), eq(communityLevels.portalId, portalId), gt(communityLevels.level, rows.length)));
      for (const l of rows) {
        await tx
          .insert(communityLevels)
          .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId, ...l })
          .onConflictDoUpdate({
            target: [communityLevels.portalId, communityLevels.level],
            set: {
              name: l.name,
              icon: l.icon,
              minPoints: l.minPoints,
              unlockMode: l.unlockMode,
              requiredTierId: l.requiredTierId,
              badge: l.badge,
              badgeImageUrl: l.badgeImageUrl,
              description: l.description,
              reward: l.reward,
            },
          });
      }
    }
  } catch (error) {
    levelProblem(error);
  }
  return getLevels(tx, scope.subAccountId, portalId);
}

const toInput = (l: LevelRow): LevelInput => ({
  level: l.level,
  name: l.name,
  icon: l.icon,
  minPoints: l.minPoints,
  unlockMode: l.unlockMode,
  requiredTierId: l.requiredTierId,
  badge: l.badge,
  badgeImageUrl: l.badgeImageUrl,
  description: l.description,
  reward: l.reward,
});

/** One level added (at the end) or changed. */
export async function saveLevel(tx: UserTx, scope: EngagementScope, input: Partial<LevelInput> & { level?: number }) {
  const { levels } = await getLevels(tx, scope.subAccountId, portalIdOf(scope));
  const next = levels.map(toInput);
  const at = input.level ? next.findIndex((l) => l.level === input.level) : -1;
  if (at >= 0) {
    const was = next[at]!;
    next[at] = {
      level: was.level,
      name: input.name ?? was.name,
      icon: input.icon === undefined ? was.icon : input.icon,
      minPoints: input.minPoints === undefined ? was.minPoints : Number(input.minPoints),
      unlockMode: input.unlockMode ?? was.unlockMode,
      requiredTierId: input.requiredTierId === undefined ? was.requiredTierId : input.requiredTierId,
      badge: input.badge === undefined ? was.badge : input.badge,
      badgeImageUrl: input.badgeImageUrl === undefined ? was.badgeImageUrl : input.badgeImageUrl,
      description: input.description === undefined ? was.description : input.description,
      reward: input.reward === undefined ? was.reward : input.reward,
    };
  } else {
    if (next.length >= 20) throw new UserFacingError("At most 20 levels.");
    const last = levels[levels.length - 1]!;
    const lastPoints = Math.max(0, ...levels.filter((l) => !isGatedLevel(l)).map((l) => l.minPoints));
    next.push({
      level: last.level + 1,
      name: input.name ?? `Level ${last.level + 1}`,
      icon: input.icon ?? null,
      minPoints: input.minPoints === undefined ? lastPoints * 2 + 10 : Number(input.minPoints),
      unlockMode: input.unlockMode ?? "points",
      requiredTierId: input.requiredTierId ?? null,
      badge: input.badge ?? null,
      badgeImageUrl: input.badgeImageUrl ?? null,
      description: input.description ?? null,
      reward: input.reward ?? null,
    });
  }
  return setLevels(tx, scope, next);
}

/** Removes a level (and its steps); the ones above move down a number, keeping their own steps. Level 1 stays. */
export async function deleteLevel(tx: UserTx, scope: EngagementScope, level: number) {
  if (level === 1) throw new UserFacingError("Level 1 can't be removed.");
  const portalId = portalIdOf(scope);
  const { levels, custom } = await getLevels(tx, scope.subAccountId, portalId);
  if (!levels.some((l) => l.level === level)) throw new UserFacingError("There's no such level.");
  if (!custom) {
    const rest = levels.filter((l) => l.level !== level).map((l, i) => ({ ...toInput(l), level: i + 1 }));
    return setLevels(tx, scope, rest);
  }
  const rest = levels.filter((l) => l.level !== level);
  const prev = rest.filter((l) => l.level < level && !isGatedLevel(l)).at(-1);
  const after = rest.find((l) => l.level > level && !isGatedLevel(l));
  if (prev && after && after.minPoints <= prev.minPoints) throw new UserFacingError(`Level ${after.level} would need more points than level ${prev.level}.`);
  try {
    await tx.delete(communityLevels).where(and(eq(communityLevels.portalId, portalId), eq(communityLevels.subAccountId, scope.subAccountId), eq(communityLevels.level, level)));
    // One at a time, lowest first: each number below is free by then.
    for (const l of rest.filter((x) => x.level > level)) {
      await tx.update(communityLevels).set({ level: l.level - 1 }).where(eq(communityLevels.id, l.id!));
    }
  } catch (error) {
    levelProblem(error);
  }
  return getLevels(tx, scope.subAccountId, portalId);
}

/** The default nine, for "Reset to defaults". */
export const DEFAULT_LEVELS = LEVEL_POINTS.map((p, i) => ({ level: i + 1, name: DEFAULT_LEVEL_NAMES[i]!, icon: null, minPoints: p, unlockMode: "points" as const, requiredTierId: null, badge: null, badgeImageUrl: null, description: null, reward: null }));

// ── Badges ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const BADGE_CRITERIA = ["points", "level", "streak", "posts", "comments", "lessons", "challenges", "events", "manual"] as const;
export type BadgeCriteria = (typeof BADGE_CRITERIA)[number];
export const BADGE_CRITERIA_LABELS: Record<BadgeCriteria, string> = {
  points: "Points earned",
  level: "Level reached",
  streak: "Days in a row (streak)",
  posts: "Posts written",
  comments: "Comments written",
  lessons: "Lessons finished",
  challenges: "Challenges completed",
  events: "Live events attended",
  manual: "Given by the team",
};

const badgeInput = z
  .object({
    id: z.uuid().optional(),
    name: z.string().trim().min(1, "Name the badge").max(60, "Keep names under 60 characters"),
    description: z.string().trim().max(300, "Keep the description under 300 characters").optional().nullable(),
    icon,
    color,
    imageUrl: z
      .string()
      .trim()
      .max(1000)
      .regex(/^https:\/\/[^\s"<>]+$/, "Use an https:// image link")
      .optional()
      .nullable()
      .or(z.literal("")),
    criteria: z.enum(BADGE_CRITERIA),
    threshold: z.coerce.number().int().min(1, "At least 1").max(100_000_000).optional().nullable(),
    enabled: z.boolean().optional(),
    position: z.coerce.number().int().min(0).max(10000).optional(),
  })
  .refine((b) => b.criteria === "manual" || (b.threshold ?? 0) >= 1, { message: "Say how many it takes", path: ["threshold"] });
export type BadgeInput = z.input<typeof badgeInput>;
export type Badge = typeof communityBadges.$inferSelect & { holders: number };

export async function listBadges(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<Badge[]> {
  const rows = await tx
    .select({ badge: communityBadges, holders: count(communityMemberBadges.contactId) })
    .from(communityBadges)
    .leftJoin(communityMemberBadges, eq(communityMemberBadges.badgeId, communityBadges.id))
    .where(and(eq(communityBadges.subAccountId, subAccountId), eq(communityBadges.portalId, portalId)))
    .groupBy(communityBadges.id)
    .orderBy(asc(communityBadges.position), asc(communityBadges.createdAt));
  return rows.map((r) => ({ ...r.badge, holders: Number(r.holders) }));
}

/** How much of the settings row's 20,000 characters the list of badges below may take (the feed's widgets need the rest). */
const CATALOG_MAX = 12_000;

/**
 * Members' portal reads (app.student_*) say which badges a portal has, not how they look or how they're earned. So the
 * team's writes keep a short list of the portal's badges that are on in its engagement settings
 * (`widgets.badgeCatalog`), which members' reads do return (docs/COMMUNITY.md "Badges"; read by studentAllBadges in
 * community-badge-view.ts). Written as the person (RLS), only when something changed; someone who can't moderate the
 * community changes nothing.
 */
export async function syncBadgeCatalog(tx: UserTx, scope: { agencyId: string; subAccountId: string; portalId?: string }): Promise<boolean> {
  const portalId = scope.portalId ?? scope.subAccountId;
  const [may] = await tx.execute<{ ok: boolean }>(sql`
    select app.has_module(${scope.subAccountId}::uuid, 'community')
      and (app.can_manage_sub_account(${scope.subAccountId}::uuid) or app.can(${scope.subAccountId}::uuid, 'community.moderate')) as ok`);
  if (!may?.ok) return false;
  const badges = await listBadges(tx, scope.subAccountId, portalId);
  const catalog: BadgeCatalogEntry[] = [];
  let left = CATALOG_MAX;
  for (const b of badges.filter((x) => x.enabled)) {
    const full: BadgeCatalogEntry = { id: b.id, name: b.name, description: b.description, icon: b.icon, color: b.color, image_url: b.imageUrl, criteria: b.criteria, threshold: b.threshold };
    // Very many badges: descriptions go first, then the rest of the list (members still see those by name).
    const entry = [full, { ...full, description: null }].find((e) => JSON.stringify(e).length < left);
    if (!entry) break;
    left -= JSON.stringify(entry).length + 1;
    catalog.push(entry);
  }
  const json = JSON.stringify({ badgeCatalog: catalog });
  const rows = await tx.execute<{ portal_id: string }>(sql`
    insert into public.community_engagement_settings as s (agency_id, sub_account_id, portal_id, widgets)
    values (${scope.agencyId}, ${scope.subAccountId}, ${portalId}, ${json}::jsonb)
    on conflict (portal_id) do update set widgets = s.widgets || excluded.widgets
      where s.widgets -> 'badgeCatalog' is distinct from excluded.widgets -> 'badgeCatalog'
    returning portal_id`);
  return rows.length > 0;
}

/**
 * Adds or changes a badge. Members who already qualify get an automatic one on their next activity. How it looks
 * (description, icon, colour, picture): left out keeps what it had, null or "" clears it.
 */
export async function saveBadge(tx: UserTx, scope: EngagementScope, input: BadgeInput) {
  const v = badgeInput.parse(input);
  const values = {
    name: v.name,
    ...(v.description === undefined ? {} : { description: v.description || null }),
    ...(v.icon === undefined ? {} : { icon: v.icon || null }),
    ...(v.color === undefined ? {} : { color: v.color || null }),
    ...(v.imageUrl === undefined ? {} : { imageUrl: v.imageUrl || null }),
    criteria: v.criteria,
    threshold: v.criteria === "manual" ? null : v.threshold!,
    ...(v.enabled === undefined ? {} : { enabled: v.enabled }),
    ...(v.position === undefined ? {} : { position: v.position }),
  };
  try {
    if (v.id) {
      const [row] = await tx
        .update(communityBadges)
        .set(values)
        .where(and(eq(communityBadges.id, v.id), eq(communityBadges.subAccountId, scope.subAccountId)))
        .returning({ id: communityBadges.id, portalId: communityBadges.portalId });
      if (!row) throw new UserFacingError("That badge is gone.");
      await syncBadgeCatalog(tx, { ...scope, portalId: row.portalId });
      return row.id;
    }
    const [row] = await tx
      .insert(communityBadges)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: portalIdOf(scope), ...values })
      .returning({ id: communityBadges.id });
    await syncBadgeCatalog(tx, scope);
    return row!.id;
  } catch (error) {
    engagementDenied(error);
  }
}

export async function deleteBadge(tx: UserTx, subAccountId: string, badgeId: string) {
  try {
    const rows = await tx.delete(communityBadges).where(and(eq(communityBadges.id, badgeId), eq(communityBadges.subAccountId, subAccountId))).returning({ agencyId: communityBadges.agencyId, portalId: communityBadges.portalId });
    if (!rows.length) throw new UserFacingError("That badge is gone, or you need \"Moderate the community\".");
    await syncBadgeCatalog(tx, { subAccountId, ...rows[0]! });
  } catch (error) {
    engagementDenied(error);
  }
}

async function memberOf(tx: UserTx, subAccountId: string, contactId: string) {
  const [c] = await tx.select({ id: contacts.id, team: contacts.teamUserId }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.subAccountId, subAccountId)));
  if (!c) throw new UserFacingError("That member isn't in this account.");
  if (c.team) throw new UserFacingError("The team's own profiles don't get badges.");
}

/** Gives a badge by hand (any badge, not only "Given by the team"). The member sees it celebrated once. */
export async function awardBadge(tx: UserTx, scope: EngagementScope, badgeId: string, contactId: string) {
  await memberOf(tx, scope.subAccountId, contactId);
  const [b] = await tx.select({ portalId: communityBadges.portalId }).from(communityBadges).where(and(eq(communityBadges.id, badgeId), eq(communityBadges.subAccountId, scope.subAccountId)));
  if (!b) throw new UserFacingError("That badge is gone.");
  try {
    const rows = await tx
      .insert(communityMemberBadges)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, badgeId, contactId, portalId: b.portalId, automatic: false, awardedBy: scope.userId })
      .onConflictDoNothing()
      .returning({ id: communityMemberBadges.badgeId });
    return { awarded: rows.length > 0 };
  } catch (error) {
    engagementDenied(error);
  }
}

/** Takes a badge back. An automatic one comes back if the member still qualifies on their next activity. */
export async function revokeBadge(tx: UserTx, scope: EngagementScope, badgeId: string, contactId: string) {
  try {
    const rows = await tx
      .delete(communityMemberBadges)
      .where(and(eq(communityMemberBadges.badgeId, badgeId), eq(communityMemberBadges.contactId, contactId), eq(communityMemberBadges.subAccountId, scope.subAccountId)))
      .returning({ id: communityMemberBadges.badgeId });
    return { revoked: rows.length > 0 };
  } catch (error) {
    engagementDenied(error);
  }
}

/** A member's badges in a portal. */
export async function memberBadges(tx: UserTx, subAccountId: string, contactId: string, portalId: string = subAccountId) {
  return tx
    .select({
      id: communityBadges.id,
      name: communityBadges.name,
      icon: communityBadges.icon,
      color: communityBadges.color,
      imageUrl: communityBadges.imageUrl,
      criteria: communityBadges.criteria,
      automatic: communityMemberBadges.automatic,
      awardedAt: communityMemberBadges.createdAt,
    })
    .from(communityMemberBadges)
    .innerJoin(communityBadges, eq(communityBadges.id, communityMemberBadges.badgeId))
    .where(and(eq(communityMemberBadges.subAccountId, subAccountId), eq(communityMemberBadges.portalId, portalId), eq(communityMemberBadges.contactId, contactId)))
    .orderBy(asc(communityMemberBadges.createdAt));
}

// ── Teams ───────────────────────────────────────────────────────────────────────────────────────────────────────

const teamInput = z.object({
  id: z.uuid().optional(),
  name: z.string().trim().min(1, "Name the team").max(60, "Keep names under 60 characters"),
  color,
  icon,
});
export type CommunityTeamInput = z.input<typeof teamInput>;

export async function listCommunityTeams(tx: UserTx, subAccountId: string, portalId: string = subAccountId) {
  const rows = await tx
    .select({ team: communityTeams, members: count(communityTeamMembers.contactId) })
    .from(communityTeams)
    .leftJoin(communityTeamMembers, eq(communityTeamMembers.teamId, communityTeams.id))
    .where(and(eq(communityTeams.subAccountId, subAccountId), eq(communityTeams.portalId, portalId)))
    .groupBy(communityTeams.id)
    .orderBy(asc(communityTeams.name));
  return rows.map((r) => ({ ...r.team, members: Number(r.members) }));
}

export async function saveCommunityTeam(tx: UserTx, scope: EngagementScope, input: CommunityTeamInput) {
  const v = teamInput.parse(input);
  const values = { name: v.name, color: v.color || null, icon: v.icon || null };
  try {
    if (v.id) {
      const [row] = await tx
        .update(communityTeams)
        .set(values)
        .where(and(eq(communityTeams.id, v.id), eq(communityTeams.subAccountId, scope.subAccountId)))
        .returning({ id: communityTeams.id });
      if (!row) throw new UserFacingError("That team is gone.");
      return row.id;
    }
    const [row] = await tx
      .insert(communityTeams)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: portalIdOf(scope), ...values })
      .returning({ id: communityTeams.id });
    return row!.id;
  } catch (error) {
    engagementDenied(error);
  }
}

export async function deleteCommunityTeam(tx: UserTx, subAccountId: string, teamId: string) {
  try {
    const rows = await tx.delete(communityTeams).where(and(eq(communityTeams.id, teamId), eq(communityTeams.subAccountId, subAccountId))).returning({ id: communityTeams.id });
    if (!rows.length) throw new UserFacingError("That team is gone, or you need \"Moderate the community\".");
  } catch (error) {
    engagementDenied(error);
  }
}

export async function listCommunityTeamMembers(tx: UserTx, subAccountId: string, teamId: string) {
  return tx
    .select({ contactId: contacts.id, firstName: contacts.firstName, lastName: contacts.lastName, email: contacts.email })
    .from(communityTeamMembers)
    .innerJoin(contacts, eq(contacts.id, communityTeamMembers.contactId))
    .where(and(eq(communityTeamMembers.subAccountId, subAccountId), eq(communityTeamMembers.teamId, teamId)))
    .orderBy(asc(contacts.firstName));
}

/**
 * Sets who is in a team (a member is in one team per portal: adding them here moves them from another). `mode` "set"
 * replaces the list; "add" and "remove" change only those given.
 */
export async function setCommunityTeamMembers(tx: UserTx, scope: EngagementScope, teamId: string, contactIds: string[], mode: "set" | "add" | "remove" = "set") {
  const ids = [...new Set(z.array(z.uuid()).max(5000, "At most 5,000 members at a time").parse(contactIds))];
  const [team] = await tx.select({ portalId: communityTeams.portalId }).from(communityTeams).where(and(eq(communityTeams.id, teamId), eq(communityTeams.subAccountId, scope.subAccountId)));
  if (!team) throw new UserFacingError("That team is gone.");
  try {
    if (mode === "remove") {
      if (ids.length) await tx.delete(communityTeamMembers).where(and(eq(communityTeamMembers.teamId, teamId), inArray(communityTeamMembers.contactId, ids)));
      return { members: (await listCommunityTeamMembers(tx, scope.subAccountId, teamId)).length };
    }
    if (mode === "set") await tx.delete(communityTeamMembers).where(eq(communityTeamMembers.teamId, teamId));
    if (ids.length) {
      const valid = await tx
        .select({ id: contacts.id })
        .from(contacts)
        .where(and(eq(contacts.subAccountId, scope.subAccountId), inArray(contacts.id, ids), sql`${contacts.teamUserId} is null`));
      if (valid.length) {
        await tx
          .insert(communityTeamMembers)
          .values(valid.map((c) => ({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: team.portalId, contactId: c.id, teamId })))
          .onConflictDoUpdate({ target: [communityTeamMembers.portalId, communityTeamMembers.contactId], set: { teamId } });
      }
    }
  } catch (error) {
    engagementDenied(error);
  }
  return { members: (await listCommunityTeamMembers(tx, scope.subAccountId, teamId)).length };
}
