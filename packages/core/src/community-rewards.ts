import { communityChannels, communityMemberRewards, communityPointRewards, contacts, courseLessons, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { engagementDenied, portalIdOf, type EngagementScope } from "./community-points";
import { hasPgCode, isForeignKeyViolation, isPermissionDenied, UserFacingError } from "./errors";

// Points rewards and the locks they open (docs/COMMUNITY.md "Points rewards", "Channel read locks", "Lesson reward
// locks"): per portal, managed by the team with "Moderate the community" (or account admins); RLS checks it. Rewards are
// given by the database when a member's points cross the mark (app.point_rewards_on_ledger), once to members already
// past it when the team asks (app.point_reward_retroactive) and by hand; the portal's own functions keep locked
// channels and lessons closed.

export const REWARD_TYPES = ["badge", "unlock_channel", "unlock_lesson", "notify_team"] as const;
export type RewardType = (typeof REWARD_TYPES)[number];
export const REWARD_TYPE_LABELS: Record<RewardType, string> = {
  badge: "Give a badge",
  unlock_channel: "Unlock a channel",
  unlock_lesson: "Unlock a lesson",
  notify_team: "Tell the team",
};
export const CHANNEL_LOCK_MODES = ["none", "points_reward", "tier"] as const;
export type ChannelLockMode = (typeof CHANNEL_LOCK_MODES)[number];
export const CHANNEL_LOCK_LABELS: Record<ChannelLockMode, string> = {
  none: "Everyone in the community",
  points_reward: "Members who earned a points reward for it",
  tier: "Members of chosen tiers (or higher)",
};

const optionalUuid = z.union([z.uuid(), z.literal(""), z.null()]).optional();
const rewardInput = z
  .object({
    id: z.uuid().optional(),
    name: z.string().trim().min(1, "Name the reward").max(80, "Keep names under 80 characters"),
    description: z.string().trim().max(500, "Keep the description under 500 characters").optional().nullable(),
    minPoints: z.coerce.number({ message: "Enter the points" }).int("Use whole points").min(1, "At least 1 point").max(100_000_000, "That's too many points"),
    rewardType: z.enum(REWARD_TYPES, { message: "Pick what the reward does" }),
    badgeId: optionalUuid,
    channelId: optionalUuid,
    lessonId: optionalUuid,
    teamMessage: z.string().trim().max(500, "Keep the team's note under 500 characters").optional().nullable(),
    enabled: z.boolean().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.rewardType === "badge" && !v.badgeId) ctx.addIssue({ code: "custom", path: ["badgeId"], message: "Pick the badge it gives" });
    if (v.rewardType === "unlock_channel" && !v.channelId) ctx.addIssue({ code: "custom", path: ["channelId"], message: "Pick the channel it unlocks" });
    if (v.rewardType === "unlock_lesson" && !v.lessonId) ctx.addIssue({ code: "custom", path: ["lessonId"], message: "Pick the lesson it unlocks" });
  });
export type PointRewardInput = z.input<typeof rewardInput>;

export type PointReward = {
  id: string;
  name: string;
  description: string | null;
  minPoints: number;
  rewardType: RewardType;
  badgeId: string | null;
  channelId: string | null;
  lessonId: string | null;
  teamMessage: string | null;
  enabled: boolean;
  activeFrom: Date;
  retroactiveGrantedAt: Date | null;
  /** What it gives: the badge's, channel's or lesson's name. */
  target: string | null;
  /** Members who have it. */
  earned: number;
  /** Members already at or past the mark who don't have it (a retroactive run would give it to them). */
  pastMark: number;
};

function rewardRefused(error: unknown): never {
  if (isForeignKeyViolation(error)) throw new UserFacingError("Pick a badge, channel or lesson of this community.");
  if (hasPgCode(error, "23514")) throw new UserFacingError("Check the reward: its points, name and what it gives.");
  engagementDenied(error);
}

/** The portal's points rewards, lowest mark first, with how many members have each. */
export async function listPointRewards(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<PointReward[]> {
  const rows = await tx.execute<{
    id: string; name: string; description: string | null; min_points: number; reward_type: RewardType; badge_id: string | null; channel_id: string | null;
    lesson_id: string | null; team_message: string | null; enabled: boolean; active_from: string; retroactive_granted_at: string | null;
    target: string | null; earned: number; past_mark: number;
  }>(sql`
    select r.id, r.name, r.description, r.min_points, r.reward_type, r.badge_id, r.channel_id, r.lesson_id, r.team_message, r.enabled,
      r.active_from, r.retroactive_granted_at,
      coalesce((select b.name from public.community_badges b where b.id = r.badge_id),
               (select '#' || ch.name from public.community_channels ch where ch.id = r.channel_id),
               (select l.title from public.course_lessons l where l.id = r.lesson_id)) as target,
      (select count(*)::int from public.community_member_rewards mr where mr.reward_id = r.id) as earned,
      (select count(*)::int from public.community_points_totals t join public.contacts c on c.id = t.contact_id
        where t.portal_id = r.portal_id and t.points >= r.min_points and c.team_user_id is null
          and not exists (select 1 from public.community_member_rewards mr where mr.reward_id = r.id and mr.contact_id = t.contact_id)) as past_mark
    from public.community_point_rewards r
    where r.sub_account_id = ${subAccountId} and r.portal_id = ${portalId}
    order by r.min_points, r.created_at`);
  return [...rows].map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    minPoints: r.min_points,
    rewardType: r.reward_type,
    badgeId: r.badge_id,
    channelId: r.channel_id,
    lessonId: r.lesson_id,
    teamMessage: r.team_message,
    enabled: r.enabled,
    activeFrom: new Date(r.active_from),
    retroactiveGrantedAt: r.retroactive_granted_at ? new Date(r.retroactive_granted_at) : null,
    target: r.target,
    earned: Number(r.earned),
    pastMark: Number(r.past_mark),
  }));
}

/**
 * Adds or changes a points reward. New rewards apply from now on: members whose points cross the mark get it. With
 * `retroactive` (new rewards only), members already past the mark get it too, once. A reward that unlocks a channel or
 * lesson also locks it (`lockTarget`, on by default), so only members who earn it can open it.
 */
export async function savePointReward(
  tx: UserTx,
  scope: EngagementScope,
  input: PointRewardInput,
  opts: { retroactive?: boolean; lockTarget?: boolean } = {},
): Promise<{ id: string; retroactive: number | null; locked: "channel" | "lesson" | null }> {
  const v = rewardInput.parse(input);
  const values = {
    name: v.name,
    description: v.description || null,
    minPoints: v.minPoints,
    rewardType: v.rewardType,
    badgeId: v.rewardType === "badge" ? v.badgeId || null : null,
    channelId: v.rewardType === "unlock_channel" ? v.channelId || null : null,
    lessonId: v.rewardType === "unlock_lesson" ? v.lessonId || null : null,
    teamMessage: v.rewardType === "notify_team" ? v.teamMessage || null : null,
    ...(v.enabled === undefined ? {} : { enabled: v.enabled }),
  };
  let id: string;
  try {
    if (v.id) {
      const [row] = await tx
        .update(communityPointRewards)
        .set(values)
        .where(and(eq(communityPointRewards.id, v.id), eq(communityPointRewards.subAccountId, scope.subAccountId)))
        .returning({ id: communityPointRewards.id });
      if (!row) throw new UserFacingError("That reward is gone.");
      id = row.id;
    } else {
      const [row] = await tx
        .insert(communityPointRewards)
        .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: portalIdOf(scope), ...values })
        .returning({ id: communityPointRewards.id });
      id = row!.id;
    }
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    rewardRefused(error);
  }
  let locked: "channel" | "lesson" | null = null;
  if (opts.lockTarget !== false) {
    if (values.channelId) {
      const [ch] = await tx.select({ mode: communityChannels.readLockMode }).from(communityChannels).where(eq(communityChannels.id, values.channelId));
      if (ch?.mode === "none") {
        await setChannelReadLock(tx, scope.subAccountId, values.channelId, { mode: "points_reward" });
        locked = "channel";
      }
    } else if (values.lessonId) {
      const [l] = await tx.select({ locked: courseLessons.rewardLocked }).from(courseLessons).where(eq(courseLessons.id, values.lessonId));
      if (l && !l.locked) {
        // Locking a lesson needs Courses edit; a moderator without it still saves the reward (the lesson stays open).
        const lessonId = values.lessonId;
        locked = await tx
          .transaction(async (sp) => {
            await setLessonRewardLock(sp as unknown as UserTx, scope.subAccountId, lessonId, true);
            return "lesson" as const;
          })
          .catch(() => null);
      }
    }
  }
  const retroactive = !v.id && opts.retroactive ? await grantRewardRetroactively(tx, scope.subAccountId, id) : null;
  return { id, retroactive, locked };
}

export async function deletePointReward(tx: UserTx, subAccountId: string, rewardId: string) {
  try {
    const rows = await tx
      .delete(communityPointRewards)
      .where(and(eq(communityPointRewards.id, rewardId), eq(communityPointRewards.subAccountId, subAccountId)))
      .returning({ id: communityPointRewards.id });
    if (!rows.length) throw new UserFacingError("That reward is gone, or you need \"Moderate the community\".");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    engagementDenied(error);
  }
}

/**
 * The one-time catch-up: every member already at or past the reward's mark gets it now. Returns how many got it.
 * Only once per reward (the database refuses a second run).
 */
export async function grantRewardRetroactively(tx: UserTx, subAccountId: string, rewardId: string): Promise<number> {
  const [r] = await tx
    .select({ id: communityPointRewards.id })
    .from(communityPointRewards)
    .where(and(eq(communityPointRewards.id, rewardId), eq(communityPointRewards.subAccountId, subAccountId)));
  if (!r) throw new UserFacingError("That reward is gone.");
  try {
    const [row] = await tx.execute<{ n: number }>(sql`select app.point_reward_retroactive(${rewardId}) as n`);
    return Number(row?.n ?? 0);
  } catch (error) {
    if (hasPgCode(error, "22023")) {
      const msg = String((error as { cause?: Error }).cause?.message ?? (error as Error).message);
      throw new UserFacingError(/turn the reward on/.test(msg) ? "Turn the reward on first." : "Members already past the mark were given this reward once already.");
    }
    engagementDenied(error);
  }
}

async function memberOf(tx: UserTx, subAccountId: string, contactId: string) {
  const [c] = await tx.select({ id: contacts.id, team: contacts.teamUserId }).from(contacts).where(and(eq(contacts.id, contactId), eq(contacts.subAccountId, subAccountId)));
  if (!c) throw new UserFacingError("That member isn't in this account.");
  if (c.team) throw new UserFacingError("The team's own profiles don't get rewards.");
}

/** Gives a reward by hand, whatever the member's points. Its badge comes with it; no team alert. */
export async function grantRewardManually(tx: UserTx, scope: EngagementScope, rewardId: string, contactId: string) {
  await memberOf(tx, scope.subAccountId, contactId);
  try {
    const rows = await tx
      .insert(communityMemberRewards)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, rewardId, contactId, grantSource: "manual", grantedBy: scope.userId })
      .onConflictDoNothing()
      .returning({ id: communityMemberRewards.rewardId });
    return { granted: rows.length > 0 };
  } catch (error) {
    if (isForeignKeyViolation(error)) throw new UserFacingError("That reward is gone.");
    engagementDenied(error);
  }
}

/** Takes a reward back (the channel or lesson it opened closes again; a badge it gave stays until revoked). */
export async function revokeMemberReward(tx: UserTx, subAccountId: string, rewardId: string, contactId: string) {
  try {
    const rows = await tx
      .delete(communityMemberRewards)
      .where(and(eq(communityMemberRewards.rewardId, rewardId), eq(communityMemberRewards.contactId, contactId), eq(communityMemberRewards.subAccountId, subAccountId)))
      .returning({ id: communityMemberRewards.rewardId });
    return { revoked: rows.length > 0 };
  } catch (error) {
    engagementDenied(error);
  }
}

export type RewardGrant = {
  rewardId: string;
  reward: string;
  contactId: string;
  member: string;
  grantSource: "auto" | "retroactive" | "manual";
  grantedAt: Date;
  grantedBy: string | null;
};

/** Who earned which reward, newest first (one reward, one member, or the whole portal). */
export async function listRewardGrants(
  tx: UserTx,
  subAccountId: string,
  opts: { portalId?: string; rewardId?: string; contactId?: string; limit?: number } = {},
): Promise<RewardGrant[]> {
  const portalId = opts.portalId ?? subAccountId;
  const rows = await tx.execute<{
    reward_id: string; reward: string; contact_id: string; member: string; grant_source: RewardGrant["grantSource"]; granted_at: string; granted_by: string | null;
  }>(sql`
    select mr.reward_id, r.name as reward, mr.contact_id,
      coalesce(nullif(btrim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Member') as member,
      mr.grant_source, mr.granted_at, p.full_name as granted_by
    from public.community_member_rewards mr
    join public.community_point_rewards r on r.id = mr.reward_id
    join public.contacts c on c.id = mr.contact_id
    left join public.profiles p on p.id = mr.granted_by
    where mr.sub_account_id = ${subAccountId} and r.portal_id = ${portalId}
      ${opts.rewardId ? sql`and mr.reward_id = ${opts.rewardId}` : sql``}
      ${opts.contactId ? sql`and mr.contact_id = ${opts.contactId}` : sql``}
    order by mr.granted_at desc
    limit ${Math.min(Math.max(opts.limit ?? 200, 1), 1000)}`);
  return [...rows].map((r) => ({
    rewardId: r.reward_id,
    reward: r.reward,
    contactId: r.contact_id,
    member: r.member,
    grantSource: r.grant_source,
    grantedAt: new Date(r.granted_at),
    grantedBy: r.granted_by,
  }));
}

// ── Locks ───────────────────────────────────────────────────────────────────────────────────────────────────────

const lockInput = z.object({
  mode: z.enum(CHANNEL_LOCK_MODES, { message: "Pick who can read the channel" }),
  tierIds: z.array(z.uuid()).max(50, "Up to 50 tiers").optional(),
});

/** Who may read a channel: everyone, members who earned a reward for it, or members of some tiers (or higher). */
export async function setChannelReadLock(tx: UserTx, subAccountId: string, channelId: string, input: z.input<typeof lockInput>) {
  const v = lockInput.parse(input);
  const tierIds = v.mode === "tier" ? [...new Set(v.tierIds ?? [])] : [];
  if (v.mode === "tier" && !tierIds.length) throw new UserFacingError("Pick at least one tier that can read the channel.");
  try {
    const rows = await tx
      .update(communityChannels)
      .set({ readLockMode: v.mode, readTierIds: tierIds })
      .where(and(eq(communityChannels.id, channelId), eq(communityChannels.subAccountId, subAccountId)))
      .returning({ id: communityChannels.id });
    if (!rows.length) throw new UserFacingError("That channel is gone, or you can't change it.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isForeignKeyViolation(error)) throw new UserFacingError("Pick tiers of this channel's community.");
    if (isPermissionDenied(error)) throw new UserFacingError("You need \"Moderate the community\" to lock channels.");
    throw error;
  }
}

/** Locks a lesson until a member earns an "Unlock a lesson" reward for it (or opens it again). */
export async function setLessonRewardLock(tx: UserTx, subAccountId: string, lessonId: string, locked: boolean) {
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(courseLessons)
      .set({ rewardLocked: locked })
      .where(and(eq(courseLessons.id, lessonId), eq(courseLessons.subAccountId, subAccountId)))
      .returning({ id: courseLessons.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need to be able to edit courses to lock a lesson.");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("That lesson is gone, or you need to be able to edit courses to lock it.");
}

export type ChannelLock = {
  id: string;
  name: string;
  community: string;
  mode: ChannelLockMode;
  tierIds: string[];
  rewards: { id: string; name: string; minPoints: number }[];
};
export type LessonLock = { id: string; title: string; course: string; locked: boolean; rewards: { id: string; name: string; minPoints: number }[] };

/** The portal's channels with who may read them, and the rewards that unlock each. */
export async function listChannelLocks(tx: UserTx, subAccountId: string, portalId: string = subAccountId): Promise<ChannelLock[]> {
  const rows = await tx.execute<{ id: string; name: string; community: string; mode: ChannelLockMode; tier_ids: string[]; rewards: ChannelLock["rewards"] }>(sql`
    select ch.id, ch.name, x.name as community, ch.read_lock_mode as mode, ch.read_tier_ids as tier_ids,
      coalesce((select json_agg(json_build_object('id', r.id, 'name', r.name, 'minPoints', r.min_points) order by r.min_points)
        from public.community_point_rewards r where r.channel_id = ch.id and r.reward_type = 'unlock_channel'), '[]'::json) as rewards
    from public.community_channels ch join public.communities x on x.id = ch.community_id
    where ch.sub_account_id = ${subAccountId} and x.portal_id = ${portalId}
    order by x.kind = 'general' desc, x.name, ch.position, ch.created_at limit 300`);
  return [...rows].map((r) => ({ id: r.id, name: r.name, community: r.community, mode: r.mode, tierIds: r.tier_ids ?? [], rewards: r.rewards ?? [] }));
}

/** The portal's courses' lessons that are reward-locked or have an unlock reward (and, with `all`, every lesson). */
export async function listLessonLocks(tx: UserTx, subAccountId: string, portalId: string = subAccountId, opts: { all?: boolean } = {}): Promise<LessonLock[]> {
  const rows = await tx.execute<{ id: string; title: string; course: string; locked: boolean; rewards: LessonLock["rewards"] }>(sql`
    select l.id, l.title, co.title as course, l.reward_locked as locked,
      coalesce((select json_agg(json_build_object('id', r.id, 'name', r.name, 'minPoints', r.min_points) order by r.min_points)
        from public.community_point_rewards r where r.lesson_id = l.id and r.reward_type = 'unlock_lesson'), '[]'::json) as rewards
    from public.course_lessons l
    join public.courses co on co.id = l.course_id
    join public.course_modules m on m.id = l.module_id
    where l.sub_account_id = ${subAccountId} and co.portal_id = ${portalId}
      ${opts.all ? sql`` : sql`and (l.reward_locked or exists (select 1 from public.community_point_rewards r where r.lesson_id = l.id))`}
    order by co.title, m.position, l.position limit 1000`);
  return [...rows].map((r) => ({ id: r.id, title: r.title, course: r.course, locked: r.locked, rewards: r.rewards ?? [] }));
}

// ── The member's side (the portal; app_service after the signed student session) ────────────────────────────────

export type StudentRewards = {
  points: number;
  rewards: {
    id: string;
    name: string;
    description: string | null;
    min_points: number;
    type: RewardType;
    earned_at: string | null;
    badge: { name: string; icon: string | null; color: string | null; image_url: string | null } | null;
    channel: { id: string; name: string; community_id: string } | null;
    lesson: { id: string; title: string; course_id: string } | null;
  }[];
};

/** The member's rewards in the portal in view: what each gives, which they have, and their points. */
export async function studentRewards(tx: UserTx, subAccountId: string, contactId: string): Promise<StudentRewards | null> {
  const [row] = await tx.execute<{ r: StudentRewards | null }>(sql`select app.student_rewards(${subAccountId}, ${contactId}) as r`);
  return row?.r ?? null;
}
