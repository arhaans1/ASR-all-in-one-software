import { communities, communityJoinRequests, contacts, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";

// Joining groups from the portal (docs/COMMUNITY.md "Joining groups"): a group without a course is closed (default),
// open (members join with one click) or by request (they answer up to 3 questions; an admin or moderator approves).

const one = async <T>(tx: UserTx, q: ReturnType<typeof sql>) => (await tx.execute<{ r: T }>(sql`select ${q} as r`))[0]?.r ?? null;

export type JoinMode = "closed" | "open" | "request";
export const JOIN_MODES: JoinMode[] = ["closed", "open", "request"];

/** Questions typed one per line: up to 3, each up to 200 characters. */
export function parseJoinQuestions(value: string) {
  const list = value.split(/\r?\n/).map((q) => q.trim()).filter(Boolean);
  if (list.length > 3) throw new UserFacingError("Ask at most 3 questions.");
  if (list.some((q) => q.length > 200)) throw new UserFacingError("Keep each question under 200 characters.");
  return list;
}

/** Who can join a group from the portal, and the questions (admins; RLS on communities). */
export async function setJoinSettings(tx: UserTx, subAccountId: string, communityId: string, input: { mode: string; questions: string }) {
  if (!JOIN_MODES.includes(input.mode as JoinMode)) throw new UserFacingError("Pick who can join.");
  const questions = parseJoinQuestions(input.questions);
  const [c] = await tx.select({ kind: communities.kind, courseId: communities.courseId }).from(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, communityId)));
  if (!c) throw new UserFacingError("Group not found.");
  if (input.mode !== "closed" && (c.kind !== "group" || c.courseId)) {
    throw new UserFacingError(c.kind === "group" ? "A course's group comes with the course, so people can't join it on their own." : "Everyone with access is already in the main community.");
  }
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(communities)
      .set({ joinMode: input.mode, joinQuestions: questions })
      .where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, communityId)))
      .returning({ id: communities.id });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change the community settings.");
    throw error;
  }
  if (!rows.length) throw new UserFacingError("Only admins can change the community settings.");
}

/** Requests waiting in a group, oldest first (RLS: the community module). Names need Contacts, as elsewhere. */
export async function listJoinRequests(tx: UserTx, subAccountId: string, communityId: string) {
  return tx
    .select({
      id: communityJoinRequests.id,
      contactId: communityJoinRequests.contactId,
      questions: communityJoinRequests.questions,
      answers: communityJoinRequests.answers,
      createdAt: communityJoinRequests.createdAt,
      name: sql<string>`coalesce((select coalesce(nullif(trim(concat_ws(' ', first_name, last_name)), ''), email) from ${contacts} where id = ${communityJoinRequests.contactId}), 'Member')`,
      email: sql<string | null>`(select email from ${contacts} where id = ${communityJoinRequests.contactId})`,
    })
    .from(communityJoinRequests)
    .where(and(eq(communityJoinRequests.subAccountId, subAccountId), eq(communityJoinRequests.communityId, communityId)))
    .orderBy(communityJoinRequests.createdAt)
    .limit(500);
}

const GONE = "That request isn't waiting any more (it may have been approved, declined or taken back).";

export async function approveJoinRequest(tx: UserTx, subAccountId: string, id: string) {
  let contactId: string | null;
  try {
    contactId = await one<string | null>(tx, sql`app.community_approve_join(${subAccountId}::uuid, ${id}::uuid)`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins and moderators can approve requests.");
    throw error;
  }
  if (!contactId) throw new UserFacingError(GONE);
  return contactId;
}

export async function declineJoinRequest(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .delete(communityJoinRequests)
    .where(and(eq(communityJoinRequests.subAccountId, subAccountId), eq(communityJoinRequests.id, id)))
    .returning({ id: communityJoinRequests.id });
  if (!rows.length) {
    const [still] = await tx.select({ id: communityJoinRequests.id }).from(communityJoinRequests).where(and(eq(communityJoinRequests.subAccountId, subAccountId), eq(communityJoinRequests.id, id)));
    throw new UserFacingError(still ? "Only admins and moderators can decline requests." : GONE);
  }
}

// ── Portal (withService, after the signed student session) ──────────────────────────────────

export type StudentJoinInfo = { mode: "open" | "request"; questions: string[]; pending: boolean; removed: boolean };

export async function studentJoinInfo(tx: UserTx, subAccountId: string, contactId: string, communityId: string) {
  return one<StudentJoinInfo | null>(tx, sql`app.student_join_info(${subAccountId}::uuid, ${contactId}::uuid, ${communityId}::uuid)`);
}

export type GroupJoinResult = "joined" | "requested" | "pending" | "member" | "removed";

/** Joins an open group, or asks to join one by request (answers in the order of its questions). */
export async function studentJoinGroup(tx: UserTx, subAccountId: string, contactId: string, communityId: string, answers: string[]) {
  let result: GroupJoinResult | null;
  try {
    result = await one<GroupJoinResult | null>(tx, sql`app.student_join_group(${subAccountId}::uuid, ${contactId}::uuid, ${communityId}::uuid, (select coalesce(array_agg(a.x order by a.i), '{}'::text[]) from jsonb_array_elements_text(${JSON.stringify(answers.slice(0, 3))}::jsonb) with ordinality as a(x, i)))`);
  } catch (error) {
    if (hasPgCode(error, "22023")) throw new UserFacingError("Please answer every question (up to 1000 characters each).");
    throw error;
  }
  if (!result) throw new UserFacingError("This group can't be joined here. Contact the team to join.");
  if (result === "removed") throw new UserFacingError("You can't rejoin this group here. Contact the team if you think that's a mistake.");
  return result;
}

export async function studentCancelJoin(tx: UserTx, subAccountId: string, contactId: string, communityId: string) {
  return Boolean(await one<boolean>(tx, sql`app.student_cancel_join(${subAccountId}::uuid, ${contactId}::uuid, ${communityId}::uuid)`));
}
