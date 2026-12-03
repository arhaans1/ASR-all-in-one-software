import { courseLessons, lessonComments, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { contactDisplayName } from "./contacts";
import { isPermissionDenied, UserFacingError } from "./errors";

/** Comments under lessons (docs/COURSES.md "Comments"). Students write through the portal; the team replies and moderates. */

type Scope = { agencyId: string; subAccountId: string; userId: string };
const UUID = /^[0-9a-f-]{36}$/i;
const body = z.string().trim().min(1, "Write a comment").max(2000, "Keep comments under 2,000 characters");

export type CommentAuthor = { name: string; team: boolean; contact_id?: string };
export type StudentLessonComment = {
  id: string;
  body: string;
  created_at: string;
  mine: boolean;
  author: CommentAuthor;
  replies: Omit<StudentLessonComment, "replies">[];
};

function codeOf(error: unknown) {
  return (error as { cause?: { code?: string } }).cause?.code;
}

/** A lesson's comments for a student (newest first, replies oldest first), or null when they can't comment there. */
export async function studentLessonComments(tx: UserTx, subAccountId: string, contactId: string, lessonId: string): Promise<StudentLessonComment[] | null> {
  if (!UUID.test(lessonId)) return null;
  const [row] = await tx.execute<{ c: StudentLessonComment[] | null }>(sql`select app.student_lesson_comments(${subAccountId}, ${contactId}, ${lessonId}) as c`);
  return row?.c ?? null;
}

/** Adds a student's comment, or a reply to a top-level comment. Returns its id, or null when they can't comment there. */
export async function addStudentLessonComment(tx: UserTx, subAccountId: string, contactId: string, lessonId: string, parentId: string | null, text: string) {
  if (!UUID.test(lessonId) || (parentId && !UUID.test(parentId))) return null;
  const clean = body.parse(text);
  try {
    const [row] = await tx.execute<{ id: string | null }>(sql`select app.student_add_lesson_comment(${subAccountId}, ${contactId}, ${lessonId}, ${parentId}, ${clean}) as id`);
    return row?.id ?? null;
  } catch (error) {
    if (codeOf(error) === "54000") throw new UserFacingError("You've posted a lot today. Please try again tomorrow.");
    throw error;
  }
}

export async function deleteStudentLessonComment(tx: UserTx, subAccountId: string, contactId: string, commentId: string) {
  if (!UUID.test(commentId)) return false;
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.student_delete_lesson_comment(${subAccountId}, ${contactId}, ${commentId}) as ok`);
  return !!row?.ok;
}

export type TeamComment = {
  id: string;
  lessonId: string;
  lessonTitle: string;
  body: string;
  createdAt: Date;
  author: { name: string; team: boolean; contactId: string | null };
  replies: { id: string; body: string; createdAt: Date; author: { name: string; team: boolean; contactId: string | null } }[];
};

/** The course's latest comments (100 threads, newest first) with their replies, for the team. */
export async function listCourseComments(tx: UserTx, courseId: string): Promise<TeamComment[]> {
  const rows = await tx.execute<{
    id: string;
    parent_id: string | null;
    lesson_id: string;
    lesson_title: string;
    body: string;
    created_at: string;
    author_contact_id: string | null;
    author_user_id: string | null;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
    full_name: string | null;
  }>(sql`
    with threads as (
      select c.id from public.lesson_comments c join public.course_lessons l on l.id = c.lesson_id
      where l.course_id = ${courseId} and c.parent_id is null order by c.created_at desc limit 100
    )
    select c.id, c.parent_id, c.lesson_id, l.title as lesson_title, c.body, c.created_at, c.author_contact_id, c.author_user_id,
      ct.first_name, ct.last_name, ct.email, ct.phone, p.full_name
    from public.lesson_comments c
    join public.course_lessons l on l.id = c.lesson_id
    left join public.contacts ct on ct.id = c.author_contact_id
    left join public.profiles p on p.id = c.author_user_id
    where c.id in (select id from threads) or c.parent_id in (select id from threads)
    order by c.created_at`);
  const author = (r: (typeof rows)[number]) =>
    r.author_contact_id
      ? { name: contactDisplayName({ firstName: r.first_name, lastName: r.last_name, email: r.email, phone: r.phone }), team: false, contactId: r.author_contact_id }
      : { name: r.full_name || "Team", team: true, contactId: null };
  const threads = new Map<string, TeamComment>();
  for (const r of rows.filter((x) => !x.parent_id)) {
    threads.set(r.id, { id: r.id, lessonId: r.lesson_id, lessonTitle: r.lesson_title, body: r.body, createdAt: new Date(r.created_at), author: author(r), replies: [] });
  }
  for (const r of rows.filter((x) => x.parent_id)) {
    threads.get(r.parent_id!)?.replies.push({ id: r.id, body: r.body, createdAt: new Date(r.created_at), author: author(r) });
  }
  return [...threads.values()].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
}

/** A team member's reply to a top-level comment, posted as themselves. Needs "Edit courses". */
export async function replyToLessonComment(tx: UserTx, scope: Scope, commentId: string, text: string) {
  const clean = body.parse(text);
  const [parent] = await tx
    .select({ lessonId: lessonComments.lessonId, parentId: lessonComments.parentId })
    .from(lessonComments)
    .where(and(eq(lessonComments.subAccountId, scope.subAccountId), eq(lessonComments.id, commentId)));
  if (!parent) throw new UserFacingError("That comment was removed.");
  try {
    const [row] = await tx
      .insert(lessonComments)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, lessonId: parent.lessonId, parentId: parent.parentId ?? commentId, authorUserId: scope.userId, body: clean })
      .returning({ id: lessonComments.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need \"Edit courses\" to reply to comments.");
    throw error;
  }
}

/** Removes a comment (and its replies). Needs "Edit courses", or it's the person's own reply. */
export async function deleteLessonComment(tx: UserTx, subAccountId: string, commentId: string) {
  const deleted = await tx
    .delete(lessonComments)
    .where(and(eq(lessonComments.subAccountId, subAccountId), eq(lessonComments.id, commentId)))
    .returning({ id: lessonComments.id });
  if (!deleted.length) throw new UserFacingError("You can't remove that comment.");
}

/** How many comments the course has (for the tab label). */
export async function countCourseComments(tx: UserTx, courseId: string) {
  const [row] = await tx
    .select({ n: sql<number>`count(*)::int` })
    .from(lessonComments)
    .innerJoin(courseLessons, eq(courseLessons.id, lessonComments.lessonId))
    .where(eq(courseLessons.courseId, courseId));
  return row?.n ?? 0;
}
