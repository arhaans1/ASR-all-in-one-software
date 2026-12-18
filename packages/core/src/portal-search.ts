import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";

/** One search across the member portal (docs/COURSES.md "Portal search"): up to 10 of each, only what the member can open. */
export type PortalSearch = {
  posts: { id: string; community_id: string; community: string; title: string | null; body: string; author: { name: string; team: boolean }; created_at: string }[];
  comments: { id: string; post_id: string; community_id: string; post: string; body: string; author: { name: string; team: boolean }; created_at: string }[];
  members: { contact_id: string; name: string; /** The team (the Members tab's "Team" badge). */ team?: boolean }[];
  courses: { id: string; title: string; access: boolean }[];
  lessons: { id: string; title: string; course_id: string; course: string }[];
};

/** Run withService after the signed student session (app.student_search). Null: fewer than 2 characters, or no access. */
export async function studentSearch(tx: UserTx, subAccountId: string, contactId: string, q: string): Promise<PortalSearch | null> {
  const query = q.trim().slice(0, 100);
  if (query.length < 2) return null;
  const [row] = await tx.execute<{ r: PortalSearch | null }>(sql`select app.student_search(${subAccountId}::uuid, ${contactId}::uuid, ${query}) as r`);
  return row?.r ?? null;
}

/** Search v2's tabs (docs/COMMUNITY.md "Search"). */
export const SEARCH_KINDS = ["all", "posts", "comments", "members", "courses", "events"] as const;
export type SearchKind = (typeof SEARCH_KINDS)[number];
export type PortalSearchV2 = Omit<PortalSearch, "posts"> & {
  kind: SearchKind | "tags";
  posts: (PortalSearch["posts"][number] & { comment_count?: number; like_count?: number; tags?: { name: string; slug: string; color: string }[] })[];
  events: { id: string; title: string; community_id: string; community: string; starts_at: string; repeat: string | null; location: string | null }[];
  tags: { id: string; name: string; slug: string; color: string }[];
};
export type SearchFilters = { kind?: SearchKind; communityId?: string | null; tag?: string | null };

/**
 * Search with tabs and filters (app.student_search_v2), run withService after the signed student session. Only what
 * the member can open: never locked or hidden groups, never content a moderator hid. Null: too short, or no access.
 */
export async function studentSearchV2(tx: UserTx, subAccountId: string, contactId: string, q: string, filters: SearchFilters = {}): Promise<PortalSearchV2 | null> {
  const query = q.trim().slice(0, 100);
  const tag = filters.tag && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(filters.tag) && filters.tag.length <= 40 ? filters.tag : null;
  if (query.length < 2 && !tag) return null;
  const f = {
    kind: SEARCH_KINDS.includes(filters.kind as SearchKind) ? filters.kind : "all",
    community_id: filters.communityId && /^[0-9a-f-]{36}$/i.test(filters.communityId) ? filters.communityId : null,
    tag,
  };
  const [row] = await tx.execute<{ r: PortalSearchV2 | null }>(sql`select app.student_search_v2(${subAccountId}::uuid, ${contactId}::uuid, ${query}, ${JSON.stringify(f)}::jsonb) as r`);
  return row?.r ?? null;
}

/** Splits text around the search words, for highlighting (case-insensitive; plain text, no HTML). */
export function highlightParts(text: string, q: string): { text: string; hit: boolean }[] {
  const words = [...new Set(q.trim().toLowerCase().split(/\s+/).filter((w) => w.length >= 2))].slice(0, 5);
  if (!words.length || !text) return [{ text, hit: false }];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text.split(re).filter((s) => s !== "").map((s) => ({ text: s, hit: words.includes(s.toLowerCase()) }));
}
