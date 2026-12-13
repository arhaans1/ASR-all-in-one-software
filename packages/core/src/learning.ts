import { communityMembers, contacts, courseEnrollments, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";

/**
 * The "Courses & Community" area (docs/COURSES.md "Courses & Community area"): its Overview counts and "Needs
 * attention", and Members & access, one list of everyone in the portal. Everything is read as the signed-in person
 * (RLS): without the Courses module the course parts come back empty, without Community the community parts.
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };
const rows = <T>(r: unknown) => r as T[];

export type LearningOverview = {
  /** People with access of their own (not the team's): active course access or an active group membership. */
  members: number;
  /** Members seen in a course, or who posted or commented, in the last 7 days. */
  activeThisWeek: number;
  courses: number;
  publishedCourses: number;
  /** Average share of lessons done across members' course access (0-1), null without any. */
  averageCompletion: number | null;
  attention: { waitingPosts: number; joinRequests: number; assignmentsToReview: number; unansweredQuestions: number };
  checklist: { coursePublished: boolean; communityLive: boolean; welcomePost: boolean; firstMember: boolean };
};

export async function learningOverview(tx: UserTx, subAccountId: string): Promise<LearningOverview> {
  const [r] = rows<{
    members: number;
    active: number;
    courses: number;
    published: number;
    average: number | null;
    waiting: number;
    requests: number;
    assignments: number;
    questions: number;
    community_live: boolean;
    welcome: boolean;
  }>(
    await tx.execute(sql`
    with e as (
      select e.id, e.contact_id, e.course_id, e.last_seen_at from course_enrollments e
      where e.sub_account_id = ${subAccountId} and e.status = 'active' and e.source <> 'team'
    ),
    m as (
      select m.contact_id from community_members m
      where m.sub_account_id = ${subAccountId} and m.status = 'active' and m.source <> 'team'
    ),
    people as (select contact_id from e union select contact_id from m),
    per as (
      select e.id,
        (select count(*) from lesson_progress p join course_lessons l on l.id = p.lesson_id where p.enrollment_id = e.id and l.course_id = e.course_id)::numeric as done,
        (select count(*) from course_lessons l where l.course_id = e.course_id)::numeric as total
      from e
    )
    select
      (select count(*)::int from people) as members,
      (select count(*)::int from people pp where
        exists (select 1 from e where e.contact_id = pp.contact_id and e.last_seen_at > now() - interval '7 days')
        or exists (select 1 from community_posts p where p.sub_account_id = ${subAccountId} and p.author_contact_id = pp.contact_id and p.created_at > now() - interval '7 days')
        or exists (select 1 from community_comments c where c.sub_account_id = ${subAccountId} and c.author_contact_id = pp.contact_id and c.created_at > now() - interval '7 days')
      ) as active,
      (select count(*)::int from courses where sub_account_id = ${subAccountId}) as courses,
      (select count(*)::int from courses where sub_account_id = ${subAccountId} and status = 'published') as published,
      (select avg(least(done / total, 1))::float8 from per where total > 0) as average,
      (select count(*)::int from community_pending_posts where sub_account_id = ${subAccountId}) as waiting,
      (select count(*)::int from community_join_requests where sub_account_id = ${subAccountId}) as requests,
      (select count(*)::int from assignment_submissions where sub_account_id = ${subAccountId} and status = 'submitted') as assignments,
      (select count(*)::int from lesson_comments q where q.sub_account_id = ${subAccountId} and q.parent_id is null and q.author_contact_id is not null
        and not exists (select 1 from lesson_comments a where a.parent_id = q.id and a.author_user_id is not null)) as questions,
      exists (select 1 from communities where sub_account_id = ${subAccountId} and status = 'published') as community_live,
      exists (select 1 from community_posts p join communities x on x.id = p.community_id
        where p.sub_account_id = ${subAccountId} and x.kind = 'general' and p.author_user_id is not null) as welcome
  `),
  );
  return {
    members: r?.members ?? 0,
    activeThisWeek: r?.active ?? 0,
    courses: r?.courses ?? 0,
    publishedCourses: r?.published ?? 0,
    averageCompletion: r?.average == null ? null : Number(r.average),
    attention: { waitingPosts: r?.waiting ?? 0, joinRequests: r?.requests ?? 0, assignmentsToReview: r?.assignments ?? 0, unansweredQuestions: r?.questions ?? 0 },
    checklist: { coursePublished: (r?.published ?? 0) > 0, communityLive: !!r?.community_live, welcomePost: !!r?.welcome, firstMember: (r?.members ?? 0) > 0 },
  };
}

// ── Members & access ─────────────────────────────────────────────────────────────────────

export type PortalMemberCourse = { id: string; title: string; source: string; done: number; total: number };
export type PortalMemberGroup = { id: string; name: string; kind: string; source: string };
export type PortalMember = {
  contactId: string;
  name: string;
  email: string | null;
  /** A team member's own portal contact (docs/COURSES.md "Team in the portal"). */
  team: boolean;
  blocked: boolean;
  courses: PortalMemberCourse[];
  groups: PortalMemberGroup[];
  /** Where they were made a moderator or admin by hand (docs/COMMUNITY.md "Roles and moderation"). */
  roles: { communityId: string; name: string; role: string }[];
  /** Average share of lessons done across their courses with lessons (0-1); null without any. */
  progress: number | null;
  lastActive: Date | null;
};

export const portalMemberFilters = z.object({
  q: z.string().trim().max(200).optional().catch(undefined),
  group: z.uuid().optional().catch(undefined),
  course: z.uuid().optional().catch(undefined),
  role: z.enum(["member", "team", "moderator"]).optional().catch(undefined),
  /** Has course access but hasn't finished a lesson yet. */
  notStarted: z.boolean().optional().catch(undefined),
  /** Not seen in a course and no post or comment in 30 days. */
  inactive: z.boolean().optional().catch(undefined),
});
export type PortalMemberFilters = z.infer<typeof portalMemberFilters>;

/** Most people the list loads; the page says when there are more. */
export const PORTAL_MEMBERS_MAX = 2000;

/**
 * Everyone in the portal: each contact with active course access or an active group membership, with their courses
 * (and lessons done), groups, progress and when they were last active. Team contacts are included with `team` (the
 * role filter tells them apart). Filters run here; `total` is before them.
 */
export async function listPortalMembers(tx: UserTx, subAccountId: string, filters: PortalMemberFilters = {}, now = new Date()): Promise<{ members: PortalMember[]; total: number; capped: boolean }> {
  const enrolled = rows<{ contact_id: string; course_id: string; title: string; source: string; last_seen_at: string | null; done: number; total: number }>(
    await tx.execute(sql`
      select e.contact_id, e.course_id, co.title, e.source, e.last_seen_at,
        (select count(*) from lesson_progress p join course_lessons l on l.id = p.lesson_id where p.enrollment_id = e.id and l.course_id = e.course_id)::int as done,
        (select count(*) from course_lessons l where l.course_id = e.course_id)::int as total
      from course_enrollments e join courses co on co.id = e.course_id
      where e.sub_account_id = ${subAccountId} and e.status = 'active'
      order by co.title
      limit 20000
    `),
  );
  const grouped = rows<{ contact_id: string; community_id: string; name: string; kind: string; source: string }>(
    await tx.execute(sql`
      select m.contact_id, m.community_id, x.name, x.kind, m.source
      from community_members m join communities x on x.id = m.community_id
      where m.sub_account_id = ${subAccountId} and m.status = 'active'
      order by x.kind, x.name
      limit 20000
    `),
  );
  // Without the community module RLS shows no roles.
  const roled = rows<{ contact_id: string; community_id: string; name: string; role: string }>(
    await tx.execute(sql`
      select r.contact_id, r.community_id, x.name, r.role
      from community_roles r join communities x on x.id = r.community_id
      where r.sub_account_id = ${subAccountId}
      order by x.kind, x.name
      limit 5000
    `),
  );
  const ids = [...new Set([...enrolled.map((e) => e.contact_id), ...grouped.map((g) => g.contact_id)])];
  if (!ids.length) return { members: [], total: 0, capped: false };
  const people = rows<{ id: string; name: string; email: string | null; team: boolean; blocked: boolean; posted_at: string | null }>(
    await tx.execute(sql`
      select c.id,
        coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Contact') as name,
        c.email, c.team_user_id is not null as team, c.portal_blocked_at is not null as blocked,
        greatest(
          (select max(p.created_at) from community_posts p where p.sub_account_id = c.sub_account_id and p.author_contact_id = c.id),
          (select max(k.created_at) from community_comments k where k.sub_account_id = c.sub_account_id and k.author_contact_id = c.id)
        ) as posted_at
      from contacts c
      where c.sub_account_id = ${subAccountId} and c.id in (${sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `)})
    `),
  );
  const monthAgo = now.getTime() - 30 * 86_400_000;
  const all: PortalMember[] = people.map((p) => {
    const mine = enrolled.filter((e) => e.contact_id === p.id);
    const withLessons = mine.filter((e) => e.total > 0);
    const seen = [p.posted_at, ...mine.map((e) => e.last_seen_at)].filter((d): d is string => !!d).map((d) => new Date(d).getTime());
    return {
      contactId: p.id,
      name: p.name,
      email: p.email,
      team: p.team,
      blocked: p.blocked,
      courses: mine.map((e) => ({ id: e.course_id, title: e.title, source: e.source, done: Math.min(e.done, e.total), total: e.total })),
      groups: grouped.filter((g) => g.contact_id === p.id).map((g) => ({ id: g.community_id, name: g.name, kind: g.kind, source: g.source })),
      roles: roled.filter((r) => r.contact_id === p.id).map((r) => ({ communityId: r.community_id, name: r.name, role: r.role })),
      progress: withLessons.length ? withLessons.reduce((s, e) => s + Math.min(e.done / e.total, 1), 0) / withLessons.length : null,
      lastActive: seen.length ? new Date(Math.max(...seen)) : null,
    };
  });
  const q = filters.q?.toLowerCase();
  const members = all
    .filter((m) => !q || m.name.toLowerCase().includes(q) || (m.email ?? "").toLowerCase().includes(q))
    .filter((m) => !filters.group || m.groups.some((g) => g.id === filters.group))
    .filter((m) => !filters.course || m.courses.some((c) => c.id === filters.course))
    .filter((m) => !filters.role || (filters.role === "moderator" ? m.roles.length > 0 : (filters.role === "team") === m.team))
    .filter((m) => !filters.notStarted || (m.courses.some((c) => c.total > 0) && m.courses.every((c) => c.done === 0)))
    .filter((m) => !filters.inactive || !m.lastActive || m.lastActive.getTime() < monthAgo)
    .sort((a, b) => (b.lastActive?.getTime() ?? 0) - (a.lastActive?.getTime() ?? 0) || a.name.localeCompare(b.name));
  return { members: members.slice(0, PORTAL_MEMBERS_MAX), total: all.length, capped: members.length > PORTAL_MEMBERS_MAX };
}

// ── Bulk actions ────────────────────────────────────────────────────────────────────────

/** Most people one bulk action or one import changes. */
export const LEARNING_BULK_MAX = 500;

const contactIdsInput = z.array(z.uuid()).min(1, "Select at least one person").max(LEARNING_BULK_MAX, `Select at most ${LEARNING_BULK_MAX} people at a time`);

/** Gives a course to these contacts (source manual, as "Add a student" does). Returns how many now have it. */
export async function giveCourseToContacts(tx: UserTx, scope: Omit<Scope, "userId">, courseId: string, contactIds: string[]): Promise<number> {
  const ids = contactIdsInput.parse([...new Set(contactIds)]);
  try {
    const r = await tx
      .insert(courseEnrollments)
      .values(ids.map((contactId) => ({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, courseId: z.uuid().parse(courseId), contactId, source: "manual" })))
      .onConflictDoUpdate({
        target: [courseEnrollments.courseId, courseEnrollments.contactId],
        set: { status: "active", source: sql`case when "course_enrollments"."source" in ('bundle', 'team', 'group') then 'manual' else "course_enrollments"."source" end` },
      })
      .returning({ id: courseEnrollments.id });
    return r.length;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Giving courses needs Courses access with \"Edit courses and give access\".");
    throw error;
  }
}

/** Adds these contacts to a group or the main community (source manual, as "Add a member" does). */
export async function addContactsToGroup(tx: UserTx, scope: Omit<Scope, "userId">, communityId: string, contactIds: string[]): Promise<number> {
  const ids = contactIdsInput.parse([...new Set(contactIds)]);
  try {
    const r = await tx
      .insert(communityMembers)
      .values(ids.map((contactId) => ({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, communityId: z.uuid().parse(communityId), contactId })))
      .onConflictDoUpdate({
        target: [communityMembers.communityId, communityMembers.contactId],
        set: { status: "active", source: sql`case when "community_members"."source" = 'team' then 'manual' else "community_members"."source" end` },
      })
      .returning({ id: communityMembers.id });
    return r.length;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Adding people to groups needs Community access with moderation.");
    throw error;
  }
}

/** The email addresses of these contacts (read as the person: RLS), for "Send sign-in link". */
export async function contactEmails(tx: UserTx, subAccountId: string, contactIds: string[]): Promise<{ id: string; email: string }[]> {
  const ids = contactIdsInput.parse([...new Set(contactIds)]);
  const r = await tx
    .select({ id: contacts.id, email: contacts.email })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, subAccountId), inArray(contacts.id, ids)));
  return r.filter((c): c is { id: string; email: string } => !!c.email);
}

// ── Add people by email or CSV ──────────────────────────────────────────────────────────

/**
 * People from pasted text or a CSV file: one per line, an email address with an optional name before or after it
 * (comma, semicolon or tab between). A header row and lines without an email are skipped; duplicates count once.
 */
export function parsePeopleList(text: string): { people: { email: string; name: string }[]; skipped: number } {
  const people = new Map<string, string>();
  let skipped = 0;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const cells = line.split(/[,;\t]/).map((c) => c.trim().replace(/^"(.*)"$/, "$1").trim());
    const at = cells.findIndex((c) => z.email().safeParse(c.toLowerCase()).success);
    if (at < 0) {
      if (!/e-?mail/i.test(line)) skipped++;
      continue;
    }
    const email = cells[at]!.toLowerCase();
    const name = cells.filter((c, i) => i !== at && c && !c.includes("@")).join(" ").slice(0, 200);
    if (!people.has(email) || (!people.get(email) && name)) people.set(email, name);
  }
  return { people: [...people].map(([email, name]) => ({ email, name })), skipped };
}

/**
 * Finds or adds a contact for each person (by email in this account), then gives them the chosen course and adds them
 * to the chosen group. Returns the contacts and how many were new.
 */
export async function addPeopleToPortal(
  tx: UserTx,
  scope: Omit<Scope, "userId">,
  people: { email: string; name: string }[],
  target: { courseId?: string | null; communityId?: string | null },
): Promise<{ contactIds: string[]; created: number }> {
  if (!target.courseId && !target.communityId) throw new UserFacingError("Choose a course or a group to give them.");
  if (!people.length) throw new UserFacingError("Add at least one email address.");
  if (people.length > LEARNING_BULK_MAX) throw new UserFacingError(`Add at most ${LEARNING_BULK_MAX} people at a time.`);
  const emails = people.map((p) => p.email);
  const existing = await tx
    .select({ id: contacts.id, email: sql<string>`lower(${contacts.email})` })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, scope.subAccountId), inArray(sql`lower(${contacts.email})`, emails)));
  const byEmail = new Map(existing.map((c) => [c.email, c.id]));
  const missing = people.filter((p) => !byEmail.has(p.email));
  if (missing.length) {
    const added = await tx
      .insert(contacts)
      .values(
        missing.map((p) => {
          const [first, ...rest] = p.name.trim().split(/\s+/);
          return { agencyId: scope.agencyId, subAccountId: scope.subAccountId, email: p.email, firstName: first || null, lastName: rest.join(" ") || null, source: "Courses & Community" };
        }),
      )
      .returning({ id: contacts.id, email: contacts.email });
    for (const a of added) byEmail.set(a.email!.toLowerCase(), a.id);
  }
  const contactIds = emails.map((e) => byEmail.get(e)!).filter(Boolean);
  if (target.courseId) await giveCourseToContacts(tx, scope, target.courseId, contactIds);
  if (target.communityId) await addContactsToGroup(tx, scope, target.communityId, contactIds);
  return { contactIds, created: missing.length };
}

/** Most sign-in links one bulk "Send sign-in link" (or an import with emails) sends. */
export const emailPortalLinkLimit = 100;

// ── Courses in a group ──────────────────────────────────────────────────────────────────

/**
 * "Courses in this group" (docs/COURSES.md "Courses in a group"): `included` gives the course to everyone in the group
 * (source "group", follows membership), `level` lets the group's members unlock it from that level, `paid` shows it in
 * the group with its price. Written as the person (RLS: "Edit courses and give access" and "Moderate the community").
 */
export const GROUP_COURSE_MODES = ["included", "level", "paid"] as const;
export type GroupCourseMode = (typeof GROUP_COURSE_MODES)[number];
export const GROUP_COURSE_MODE_LABEL: Record<GroupCourseMode, string> = {
  included: "Everyone in the group gets it",
  level: "Unlocks at a level",
  paid: "Paid (shows the price)",
};

export type GroupCourse = { communityId: string; communityName: string; courseId: string; courseTitle: string; courseStatus: string; mode: GroupCourseMode; level: number | null };

const groupCourseSelect = sql`select a.community_id, g.name as community_name, a.course_id, co.title as course_title, co.status as course_status, a.mode, a.level
  from community_course_access a join communities g on g.id = a.community_id join courses co on co.id = a.course_id`;
const toGroupCourse = (r: { community_id: string; community_name: string; course_id: string; course_title: string; course_status: string; mode: GroupCourseMode; level: number | null }): GroupCourse => ({
  communityId: r.community_id,
  communityName: r.community_name,
  courseId: r.course_id,
  courseTitle: r.course_title,
  courseStatus: r.course_status,
  mode: r.mode,
  level: r.level,
});

/** The courses a group gives, in order. */
export async function listGroupCourses(tx: UserTx, communityId: string): Promise<GroupCourse[]> {
  return rows<Parameters<typeof toGroupCourse>[0]>(await tx.execute(sql`${groupCourseSelect} where a.community_id = ${communityId} order by a.position, a.created_at`)).map(toGroupCourse);
}

/** The groups that give a course. */
export async function listCourseGroups(tx: UserTx, courseId: string): Promise<GroupCourse[]> {
  return rows<Parameters<typeof toGroupCourse>[0]>(await tx.execute(sql`${groupCourseSelect} where a.course_id = ${courseId} order by g.name`)).map(toGroupCourse);
}

export const groupCourseInput = z.object({
  communityId: z.uuid(),
  courseId: z.uuid(),
  /** null: the group no longer gives it. */
  mode: z.enum(GROUP_COURSE_MODES).nullable(),
  level: z.coerce.number().int().min(2, "Pick a level from 2 to 9").max(9, "Pick a level from 2 to 9").nullable().optional(),
});

/**
 * Sets how a group gives a course, or stops it (mode null). Turning on `included` gives the course to the group's members
 * now; taking it off removes it from those who had it only through the group (the database's triggers, 0930).
 */
export async function setGroupCourse(tx: UserTx, scope: Omit<Scope, "userId">, input: z.input<typeof groupCourseInput>): Promise<void> {
  const v = groupCourseInput.parse(input);
  const level = v.mode === "level" ? (v.level ?? null) : null;
  if (v.mode === "level" && level == null) throw new UserFacingError("Pick the level the course unlocks at (2 to 9).");
  try {
    if (!v.mode) {
      await tx.execute(sql`delete from community_course_access where community_id = ${v.communityId} and course_id = ${v.courseId} and sub_account_id = ${scope.subAccountId}`);
      return;
    }
    await tx.execute(sql`insert into community_course_access (agency_id, sub_account_id, community_id, course_id, mode, level, position)
      values (${scope.agencyId}, ${scope.subAccountId}, ${v.communityId}, ${v.courseId}, ${v.mode}, ${level},
        (select coalesce(max(position) + 1, 0) from community_course_access where community_id = ${v.communityId}))
      on conflict (community_id, course_id) do update set mode = excluded.mode, level = excluded.level`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Giving courses through a group needs \"Edit courses and give access\" and \"Moderate the community\".");
    if (hasPgCode(error, "22023")) throw new UserFacingError("That's the course's own group: everyone with the course is in it already.");
    throw error;
  }
}

export type StudentGroupCourse = { id: string; title: string; cover_image_url: string | null; mode: GroupCourseMode; level: number | null; has_access: boolean };

/** The portal's "Courses in this group" for a member of the group (withService, after the signed session). */
export async function studentGroupCourses(tx: UserTx, sub: string, contactId: string, communityId: string): Promise<StudentGroupCourse[]> {
  if (!/^[0-9a-f-]{36}$/i.test(communityId)) return [];
  const [r] = rows<{ r: StudentGroupCourse[] | null }>(await tx.execute(sql`select app.student_group_courses(${sub}, ${contactId}, ${communityId}) as r`));
  return r?.r ?? [];
}
