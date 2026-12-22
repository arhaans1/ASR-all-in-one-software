import "server-only";
import { studentLeaderboard, studentMemberLevels, studentTierBadges, type NameBadge, type TierBadge } from "@asr/core";
import type { UserTx } from "@asr/db";
import { cache } from "react";
import { portalTx, portalViewer } from "@/lib/learn";

export type BoardPeriodKey = "7d" | "30d" | "all";
export type BoardCardRow = { contact_id: string | null; name: string; points: number; rank: number; me: boolean; level: number; avatar_url: string | null; badge: TierBadge | null; /** Earned badges, when they came with the list (another period picked in the rail). */ badges?: NameBadge[] };
export type BoardCard = {
  top: BoardCardRow[];
  /** The member's own place, however far down; null for the team, who earn no points. */
  me: { points: number; rank: number | null; level: number } | null;
};

/** The leaderboard card's numbers (the rail, and the short one on phones): the top 10 and the member's own rank. */
export async function readBoardCard(tx: UserTx, sub: string, contactId: string, period: BoardPeriodKey): Promise<BoardCard | null> {
  const board = await studentLeaderboard(tx, sub, contactId, period);
  if (!board) return null;
  const top = board.top.slice(0, 10);
  const badges = await studentTierBadges(tx, sub, top.map((t) => t.contact_id));
  const earns = contactId in (await studentMemberLevels(tx, sub, [contactId]));
  return {
    top: top.map((t) => ({ ...t, avatar_url: t.avatar_url ?? null, badge: t.contact_id ? (badges[t.contact_id] ?? null) : null })),
    me: earns ? { points: board.me.period_points, rank: board.me.rank, level: board.me.level } : null,
  };
}

/** This week's, once per request: the rail and the phones' card share it. */
export const weekBoard = cache(async function weekBoard(sub: string): Promise<BoardCard | null> {
  const viewer = await portalViewer(sub);
  if (!viewer) return null;
  return portalTx((tx) => readBoardCard(tx, sub, viewer.contactId, "7d")).catch((error) => {
    console.error("portal leaderboard card failed", error);
    return null;
  });
});
