import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { REACTIONS, type Reaction, type ReactionSummary } from "./community-feed";
import { hasPgCode, UserFacingError } from "./errors";

/**
 * Reactions on posts and comments (docs/COMMUNITY.md "Reactions"): one per member per post or comment, from a fixed
 * set. A heart is the old like: the database keeps community_likes in step, so like counts, notifications and
 * everything that reads likes keeps working.
 */

export const REACTION_LABELS: Record<Reaction, { emoji: string; label: string }> = {
  like: { emoji: "❤️", label: "Like" },
  love: { emoji: "😍", label: "Love" },
  celebrate: { emoji: "🎉", label: "Celebrate" },
  laugh: { emoji: "😂", label: "Funny" },
  insightful: { emoji: "💡", label: "Insightful" },
  support: { emoji: "🙌", label: "Support" },
};
export const isReaction = (v: unknown): v is Reaction => REACTIONS.includes(v as Reaction);

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Picks, changes or takes back (the same emoji again, or null) the member's reaction. Returns the new totals. */
export async function react(tx: UserTx, sub: string, contactId: string, target: { type: "post" | "comment"; id: string }, emoji: Reaction | null): Promise<ReactionSummary> {
  if (!UUID.test(target.id) || (emoji !== null && !isReaction(emoji))) throw new UserFacingError("Pick one of the reactions.");
  try {
    const r = await one<ReactionSummary>(tx, sql`app.community_react(${sub}, ${contactId}, ${target.type}, ${target.id}::uuid, ${emoji})`);
    if (!r) throw new UserFacingError("That post is gone.");
    return r;
  } catch (error) {
    if (hasPgCode(error, "22023")) throw new UserFacingError("Pick one of the reactions.");
    throw error;
  }
}

export type Reactor = { emoji: Reaction; contact_id: string; name: string };
/** Who reacted (newest first, up to 200), for "tap the count". */
export async function reactors(tx: UserTx, sub: string, contactId: string, target: { type: "post" | "comment"; id: string }): Promise<Reactor[]> {
  if (!UUID.test(target.id)) return [];
  return (await one<Reactor[]>(tx, sql`app.community_reactors(${sub}, ${contactId}, ${target.type}, ${target.id}::uuid)`)) ?? [];
}

/** The team's view of a post's reactions (RLS: the community module), for MCP. */
export async function postReactionCounts(tx: UserTx, subAccountId: string, postId: string) {
  const rows = await tx.execute<{ emoji: Reaction; n: number }>(
    sql`select emoji, count(*)::int as n from community_reactions where sub_account_id = ${subAccountId} and post_id = ${postId}::uuid group by emoji order by n desc, emoji`,
  );
  const counts = Object.fromEntries(rows.map((r) => [r.emoji, r.n])) as Partial<Record<Reaction, number>>;
  return { total: rows.reduce((s, r) => s + r.n, 0), counts };
}
