import { communities, communityMembers, contacts, courseEnrollments, courseLessons, courses, lessonProgress, type UserTx } from "@asr/db";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * A contact's courses and communities, for the contact page (docs/CONTACTS.md "Payments and access"). Reads go
 * through RLS: course access needs the courses module, community membership the community module.
 */
type Scope = { agencyId: string; subAccountId: string };

export type ContactCourse = {
  enrollmentId: string;
  courseId: string;
  title: string;
  courseStatus: string;
  status: "active" | "revoked";
  source: string;
  enrolledAt: Date;
  completed: number;
  lessons: number;
};

export async function contactCourses(tx: UserTx, subAccountId: string, contactId: string): Promise<ContactCourse[]> {
  const rows = await tx
    .select({
      enrollmentId: courseEnrollments.id,
      courseId: courses.id,
      title: courses.title,
      courseStatus: courses.status,
      status: courseEnrollments.status,
      source: courseEnrollments.source,
      enrolledAt: courseEnrollments.enrolledAt,
      completed: sql<number>`(select count(*)::int from ${lessonProgress} p where p.enrollment_id = ${courseEnrollments.id})`,
      lessons: sql<number>`(select count(*)::int from ${courseLessons} l where l.course_id = ${courses.id})`,
    })
    .from(courseEnrollments)
    .innerJoin(courses, eq(courses.id, courseEnrollments.courseId))
    .where(and(eq(courseEnrollments.subAccountId, subAccountId), eq(courseEnrollments.contactId, contactId)))
    .orderBy(asc(courseEnrollments.status), desc(courseEnrollments.enrolledAt))
    .limit(100);
  return rows.map((r) => ({ ...r, status: r.status as ContactCourse["status"] }));
}

export type ContactCommunity = {
  memberId: string;
  communityId: string;
  name: string;
  kind: string;
  status: "active" | "removed";
  source: string;
  joinedAt: Date;
};

export async function contactCommunities(tx: UserTx, subAccountId: string, contactId: string): Promise<ContactCommunity[]> {
  const rows = await tx
    .select({
      memberId: communityMembers.id,
      communityId: communities.id,
      name: communities.name,
      kind: communities.kind,
      status: communityMembers.status,
      source: communityMembers.source,
      joinedAt: communityMembers.joinedAt,
    })
    .from(communityMembers)
    .innerJoin(communities, eq(communities.id, communityMembers.communityId))
    .where(and(eq(communityMembers.subAccountId, subAccountId), eq(communityMembers.contactId, contactId)))
    .orderBy(asc(communityMembers.status), desc(communityMembers.joinedAt))
    .limit(100);
  return rows.map((r) => ({ ...r, status: r.status as ContactCommunity["status"] }));
}

/** Enrollments and memberships have no contact foreign key, so check the contact is this account's (RLS applies). */
async function assertContact(tx: UserTx, subAccountId: string, contactId: string) {
  const id = z.uuid("Pick a contact").parse(contactId);
  const [row] = await tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, id))).limit(1);
  if (!row) throw new UserFacingError("That contact is gone, or isn't one of yours.");
}

/**
 * Gives an existing contact access to a course (or gives it back), like "Give access" on the course's Students tab.
 * Added by the team, so it stays even if a bundle that also gave it is lost later.
 */
export async function enrollContact(tx: UserTx, scope: Scope, courseId: string, contactId: string) {
  const id = z.uuid("Pick a course").parse(courseId);
  await assertContact(tx, scope.subAccountId, contactId);
  try {
    await tx
      .insert(courseEnrollments)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, courseId: id, contactId, source: "manual" })
      .onConflictDoUpdate({
        target: [courseEnrollments.courseId, courseEnrollments.contactId],
        set: { status: "active", source: sql`case when "course_enrollments"."source" in ('bundle', 'team', 'group') then 'manual' else "course_enrollments"."source" end` },
      });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to courses here.");
    if ((error as { cause?: { code?: string } }).cause?.code === "23503") throw new UserFacingError("Pick a course and contact from this account.");
    throw error;
  }
}

/** Adds an existing contact to a community or group (or adds them back). */
export async function addContactToCommunity(tx: UserTx, scope: Scope, communityId: string, contactId: string) {
  const id = z.uuid("Pick a community").parse(communityId);
  await assertContact(tx, scope.subAccountId, contactId);
  try {
    await tx
      .insert(communityMembers)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId: id, contactId })
      .onConflictDoUpdate({
        target: [communityMembers.communityId, communityMembers.contactId],
        // Added by the team: it stays if the person leaves the team (docs/COURSES.md "Team in the portal").
        set: { status: "active", source: sql`case when "community_members"."source" = 'team' then 'manual' else "community_members"."source" end` },
      });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to the community here.");
    if ((error as { cause?: { code?: string } }).cause?.code === "23503") throw new UserFacingError("Pick a community and contact from this account.");
    throw error;
  }
}
