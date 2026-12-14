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
