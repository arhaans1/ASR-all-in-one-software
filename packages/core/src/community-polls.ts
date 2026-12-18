import { communityPosts, type UserTx } from "@asr/db";
import { and, eq, isNotNull, sql } from "drizzle-orm";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * Polls on team posts in the community (docs/COMMUNITY.md "Polls"): 2 to 6 answers set when posting, one vote per
 * member that they can change while the poll is open, results for everyone. Votes are written only by the portal.
 */
export const POLL_MAX_OPTIONS = 6;
export const POLL_OPTION_MAX = 80;

/** The answers typed one per line in the post box; empty means no poll. */
export function parsePollOptions(value: string | null | undefined): string[] | null {
  const lines = (value ?? "")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return null;
  if (lines.length < 2) throw new UserFacingError("A poll needs at least 2 answers, one per line.");
  if (lines.length > POLL_MAX_OPTIONS) throw new UserFacingError(`A poll can have up to ${POLL_MAX_OPTIONS} answers.`);
  if (lines.some((l) => l.length > POLL_OPTION_MAX)) throw new UserFacingError(`Keep each answer to ${POLL_OPTION_MAX} characters.`);
  if (new Set(lines.map((l) => l.toLowerCase())).size !== lines.length) throw new UserFacingError("Each answer needs to be different.");
  return lines;
}

/** Closes (or opens again) a post's poll. Admins and moderators, like pinning. */
export async function setPollClosed(tx: UserTx, subAccountId: string, postId: string, closed: boolean) {
  try {
    const rows = await tx
      .update(communityPosts)
      .set({ pollClosedAt: closed ? new Date() : null })
      .where(and(eq(communityPosts.subAccountId, subAccountId), eq(communityPosts.id, postId), isNotNull(communityPosts.pollOptions)))
      .returning({ id: communityPosts.id });
    if (rows.length === 0) throw new UserFacingError("That poll is gone, or you can't change it.");
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins and moderators can close polls.");
    throw error;
  }
}

export type StudentPoll = {
  post_id: string;
  options: string[];
  counts: number[];
  /** Members who answered (with several answers each counted once). */
  total: number;
  mine: number | null;
  closed: boolean;
  /** Several answers allowed (Community Phase 2). */
  multiple?: boolean;
  /** Closes by itself at this time. */
  closes_at?: string | null;
  /** All the member's answers (several on a multiple-choice poll). */
  mine_list?: number[];
};

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The polls on these posts that the member can see (portal, `withService` after the signed session). */
export async function studentPolls(tx: UserTx, sub: string, contactId: string, postIds: string[]): Promise<Map<string, StudentPoll>> {
  const ids = postIds.filter((id) => UUID.test(id)).slice(0, 100);
  const out = new Map<string, StudentPoll>();
  if (ids.length === 0) return out;
  const list = (await one<StudentPoll[]>(tx, sql`app.community_polls(${sub}, ${contactId}, ${`{${ids.join(",")}}`}::uuid[])`)) ?? [];
  for (const p of list) out.set(p.post_id, p);
  return out;
}

/** A member votes (or takes their vote back with null). */
export async function votePoll(tx: UserTx, sub: string, contactId: string, postId: string, choice: number | null) {
  if (!UUID.test(postId)) throw new UserFacingError("That poll is gone.");
  try {
    const ok = await one<boolean>(tx, sql`app.community_poll_vote(${sub}, ${contactId}, ${postId}::uuid, ${choice}::int)`);
    if (ok === null) throw new UserFacingError("That poll is gone.");
  } catch (error) {
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "55000") throw new UserFacingError("This poll is closed.");
    if (code === "22023") throw new UserFacingError("Pick one of the answers.");
    throw error;
  }
}
