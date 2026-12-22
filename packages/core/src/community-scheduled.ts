import { communityScheduledPosts, profiles, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { zonedTimeToUtc } from "./availability";
import { createTeamPost, postImageUrl } from "./community";
import { accountTimeZone } from "./community-events";
import { postAsError, resolvePostAs } from "./community-authors";
import { parsePollOptions } from "./community-polls";
import { isPermissionDenied, UserFacingError } from "./errors";

// Scheduled community posts (docs/COMMUNITY.md "Scheduled posts"): a team post waits in community_scheduled_posts
// (team only, RLS) and the jobs tick posts it when its time comes (app.community_publish_due).

type Scope = { agencyId: string; subAccountId: string; userId: string };
type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** `postAs` (owners and admins only): someone else on the account's team, who becomes its author. */
export type ScheduledPostInput = { channelId: string; title: string; body: string; imageUrl?: string | null; pollOptions?: string | null; publishAt: string; postAs?: string | null };

/** "YYYY-MM-DDTHH:MM" on the account's clock → the instant, which must be at least a minute ahead and within a year. */
export async function schedulePublishAt(tx: UserTx, subAccountId: string, value: string, now = new Date()) {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) throw new UserFacingError("Pick the date and time to post it.");
  const tz = await accountTimeZone(tx, subAccountId);
  const [ymd, hhmm] = value.split("T") as [string, string];
  const at = zonedTimeToUtc(ymd, hhmm, tz);
  if (Number.isNaN(at.getTime())) throw new UserFacingError("Pick the date and time to post it.");
  if (at.getTime() < now.getTime() + 60_000) throw new UserFacingError("Pick a time in the future.");
  if (at.getTime() > now.getTime() + 366 * 86_400_000) throw new UserFacingError("Pick a time within the next year.");
  return at;
}

const body = z.string().trim().min(1, "Write something").max(10_000);

/**
 * Saves a team post for later. Anyone on the team with the Community module (they become its author), or, for owners
 * and admins, as someone else on the team (`postAs`).
 */
export async function scheduleTeamPost(tx: UserTx, scope: Scope, communityId: string, input: ScheduledPostInput) {
  const publishAt = await schedulePublishAt(tx, scope.subAccountId, input.publishAt);
  const author = await resolvePostAs(tx, scope, input.postAs);
  const values = {
    agencyId: scope.agencyId,
    subAccountId: scope.subAccountId,
    communityId,
    channelId: input.channelId,
    authorUserId: author,
    title: input.title.trim().slice(0, 200) || null,
    body: body.parse(input.body),
    imageUrl: postImageUrl(input.imageUrl),
    pollOptions: parsePollOptions(input.pollOptions),
    publishAt,
  };
  try {
    const [row] = await tx.insert(communityScheduledPosts).values(values).returning({ id: communityScheduledPosts.id });
    return { id: row!.id, publishAt };
  } catch (error) {
    if (author !== scope.userId) postAsError(error, author, scope.userId);
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to the community.");
    throw error;
  }
}

export type ScheduledPost = { id: string; channelId: string; title: string | null; body: string; imageUrl: string | null; pollOptions: string[] | null; publishAt: Date; authorUserId: string; authorName: string };

/** A community's scheduled posts, soonest first (the team; RLS). */
export async function listScheduledPosts(tx: UserTx, subAccountId: string, communityId: string): Promise<ScheduledPost[]> {
  const rows = await tx
    .select({
      id: communityScheduledPosts.id,
      channelId: communityScheduledPosts.channelId,
      title: communityScheduledPosts.title,
      body: communityScheduledPosts.body,
      imageUrl: communityScheduledPosts.imageUrl,
      pollOptions: communityScheduledPosts.pollOptions,
      publishAt: communityScheduledPosts.publishAt,
      authorUserId: communityScheduledPosts.authorUserId,
      fullName: profiles.fullName,
    })
    .from(communityScheduledPosts)
    .leftJoin(profiles, eq(profiles.id, communityScheduledPosts.authorUserId))
    .where(and(eq(communityScheduledPosts.subAccountId, subAccountId), eq(communityScheduledPosts.communityId, communityId)))
    .orderBy(asc(communityScheduledPosts.publishAt), asc(communityScheduledPosts.id));
  return rows.map(({ fullName, ...r }) => ({ ...r, authorName: fullName || "Team" }));
}

/** Moves a scheduled post to another time. */
export async function rescheduleTeamPost(tx: UserTx, subAccountId: string, id: string, publishAt: string) {
  const at = await schedulePublishAt(tx, subAccountId, publishAt);
  const rows = await tx
    .update(communityScheduledPosts)
    .set({ publishAt: at })
    .where(and(eq(communityScheduledPosts.subAccountId, subAccountId), eq(communityScheduledPosts.id, id)))
    .returning({ id: communityScheduledPosts.id });
  if (!rows.length) throw new UserFacingError("That scheduled post is gone (it may have been posted already), or it isn't yours to change.");
  return at;
}

/** Deletes a scheduled post before it goes out. */
export async function deleteScheduledPost(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .delete(communityScheduledPosts)
    .where(and(eq(communityScheduledPosts.subAccountId, subAccountId), eq(communityScheduledPosts.id, id)))
    .returning({ id: communityScheduledPosts.id });
  if (!rows.length) throw new UserFacingError("That scheduled post is gone (it may have been posted already), or it isn't yours to delete.");
}

/**
 * Posts a scheduled post right away. It keeps its author when the person clicking may post as them (owners and
 * admins, the author still on the team); otherwise the person clicking becomes the author. Returns the new post's id.
 */
export async function postScheduledNow(tx: UserTx, scope: Scope, id: string) {
  const [row] = await tx
    .delete(communityScheduledPosts)
    .where(and(eq(communityScheduledPosts.subAccountId, scope.subAccountId), eq(communityScheduledPosts.id, id)))
    .returning();
  if (!row) throw new UserFacingError("That scheduled post is gone (it may have been posted already), or it isn't yours to post.");
  let postAs: string | null = null;
  if (row.authorUserId !== scope.userId) {
    const [ok] = await tx.execute<{ ok: boolean }>(sql`select app.community_can_post_as(${scope.agencyId}::uuid, ${scope.subAccountId}::uuid, ${row.authorUserId}::uuid) as ok`);
    if (ok?.ok) postAs = row.authorUserId;
  }
  return createTeamPost(tx, scope, row.communityId, {
    postAs,
    channelId: row.channelId,
    title: row.title ?? "",
    body: row.body,
    imageUrl: row.imageUrl,
    pollOptions: row.pollOptions?.join("\n") ?? null,
  });
}

/** The jobs tick: posts everything that's due (accounts with Community locked or hidden wait). */
export async function runScheduledCommunityPosts(run: Runner) {
  const [r] = await run((tx) => tx.execute<{ n: number }>(sql`select app.community_publish_due(200) as n`));
  return { posted: Number(r?.n ?? 0) };
}
