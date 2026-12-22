import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import type { BadgeCriteria } from "./community-badges";
import { studentFeedWidgets } from "./community-events";
import { studentBoardPage, studentEngagement, type StudentBadge } from "./community-points";

// Badges as members see them (docs/COMMUNITY.md "Badges"): the Leaderboard page's Badges section (every badge, how to earn
// it, which are theirs) and the small ones beside people's names. Reads only through the portal's own functions
// (withService, after the signed student session), which check the viewer's access again.

/** A badge as the team's writes keep it for members (`widgets.badgeCatalog`, syncBadgeCatalog in community-badges.ts). */
export type BadgeCatalogEntry = {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  image_url: string | null;
  criteria: string;
  threshold: number | null;
};
export type ShelfBadge = {
  id: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  image_url: string | null;
  /** How it's earned, in words. */
  how: string;
  earned: boolean;
  awarded_at: string | null;
};
/** What a small badge beside a name needs. */
export type NameBadge = Pick<StudentBadge, "id" | "name" | "icon" | "color" | "image_url">;

const text = z.string().nullable().catch(null);
const catalogEntry = z.object({ id: z.uuid(), name: z.string(), description: text, icon: text, color: text, image_url: text, criteria: z.string(), threshold: z.number().nullable().catch(null) });
const ASK = "Keep taking part, or ask the team how to earn it";

/** The saved list, anything malformed left out. */
export function badgeCatalog(value: unknown): BadgeCatalogEntry[] {
  return Array.isArray(value) ? value.flatMap((v) => catalogEntry.safeParse(v).data ?? []) : [];
}

const HOW: Record<BadgeCriteria, (n: number, s: string) => string> = {
  points: (n, s) => `Earn ${s} ${n === 1 ? "point" : "points"}`,
  level: (_n, s) => `Reach level ${s}`,
  streak: (n, s) => (n === 1 ? "Be active for a day" : `Be active ${s} days in a row`),
  posts: (n, s) => (n === 1 ? "Write your first post" : `Write ${s} posts`),
  comments: (n, s) => (n === 1 ? "Write your first comment" : `Write ${s} comments`),
  lessons: (n, s) => (n === 1 ? "Finish your first lesson" : `Finish ${s} lessons`),
  challenges: (n, s) => (n === 1 ? "Complete a challenge" : `Complete ${s} challenges`),
  events: (n, s) => (n === 1 ? "Join a live event" : `Join ${s} live events`),
  manual: () => "Given by the team",
};
/** How a badge is earned, in words a member reads. */
export function badgeHowTo(criteria: string, threshold: number | null): string {
  const how = Object.hasOwn(HOW, criteria) ? HOW[criteria as BadgeCriteria] : null;
  return how ? how(threshold ?? 1, (threshold ?? 1).toLocaleString("en-IN")) : ASK;
}

/** The streak badges every portal starts with, for portals whose team hasn't opened Levels & badges since the list was added. */
const STARTERS: Record<string, { icon: string; threshold: number }> = {
  "7-day streak": { icon: "flame", threshold: 7 },
  "21-day streak": { icon: "zap", threshold: 21 },
  "45-day streak": { icon: "trophy", threshold: 45 },
};

/**
 * Every badge of a portal for one member, in the team's order: `enabled` is the live list of what's on (ids and names),
 * `catalog` how each looks and is earned. Badges they hold always show, also ones switched off since.
 */
export function badgeShelf(input: { enabled: { id: string; name: string }[]; catalog: BadgeCatalogEntry[]; earned: StudentBadge[] }): ShelfBadge[] {
  const catalog = new Map(input.catalog.map((c) => [c.id, c]));
  const earned = new Map(input.earned.map((b) => [b.id, b]));
  const listed = new Set(input.enabled.map((b) => b.id));
  return [...input.enabled, ...input.earned.filter((b) => !listed.has(b.id))].map(({ id, name }) => {
    const mine = earned.get(id);
    const known = catalog.get(id);
    const starter = known || !Object.hasOwn(STARTERS, name) ? null : STARTERS[name]!;
    const look = mine ?? known;
    return {
      id,
      name,
      description: look?.description ?? null,
      icon: look?.icon ?? starter?.icon ?? null,
      color: look?.color ?? null,
      image_url: look?.image_url ?? null,
      how: known ? badgeHowTo(known.criteria, known.threshold) : starter ? badgeHowTo("streak", starter.threshold) : ASK,
      earned: !!mine,
      awarded_at: mine?.awarded_at ?? null,
    };
  });
}

/**
 * Every badge of the portal for the signed-in member (null: no access). `known`: what the page already read, so it isn't
 * read again.
 */
export async function studentAllBadges(
  tx: UserTx,
  subAccountId: string,
  contactId: string,
  known: { enabled?: { id: string; name: string }[]; earned?: StudentBadge[] } = {},
): Promise<ShelfBadge[] | null> {
  const enabled = known.enabled ?? (await studentBoardPage(tx, subAccountId, contactId))?.filters.badges;
  if (!enabled) return null;
  const earned = known.earned ?? (await studentEngagement(tx, subAccountId, contactId))?.badges ?? [];
  const widgets = (await studentFeedWidgets(tx, subAccountId, contactId))?.widgets as { badgeCatalog?: unknown } | undefined;
  return badgeShelf({ enabled, catalog: badgeCatalog(widgets?.badgeCatalog), earned });
}

/** Most people whose badges one page asks for. */
export const NAME_BADGE_PEOPLE = 60;
/**
 * The badges of the people on a page ({ contact: badges, newest first }), for the small pictures beside their names. Only
 * what their profile already shows anyone in the portal; nothing else of theirs leaves the database.
 */
export async function studentMemberBadges(tx: UserTx, subAccountId: string, contactIds: (string | null | undefined)[]): Promise<Record<string, NameBadge[]>> {
  const ids = [...new Set(contactIds.filter((c): c is string => !!c && z.uuid().safeParse(c).success))].slice(0, NAME_BADGE_PEOPLE);
  if (!ids.length) return {};
  const rows = await tx.execute<{ id: string; badges: NameBadge[] | null }>(sql`
    select x.id, (select jsonb_agg(jsonb_build_object('id', b -> 'id', 'name', b -> 'name', 'icon', b -> 'icon', 'color', b -> 'color', 'image_url', b -> 'image_url') order by n)
                  from jsonb_array_elements(app.student_engagement(${subAccountId}::uuid, x.id) -> 'badges') with ordinality as t(b, n)) as badges
    from unnest(${`{${ids.join(",")}}`}::uuid[]) as x(id)`);
  return Object.fromEntries([...rows].flatMap((r) => (r.badges?.length ? [[r.id, r.badges]] : [])));
}
