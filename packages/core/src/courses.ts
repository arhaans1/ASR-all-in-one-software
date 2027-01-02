import { assignmentSubmissions, communities, contacts, courseBundleItems, courseCertificates, courseEnrollments, courseLessons, courseModules, courses, lessonProgress, type UserTx } from "@asr/db";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { z } from "zod";
import { contactDisplayName } from "./contacts";
import { deliverMessage, type QueuedMessage } from "./conversations";
import { ASSIGNMENT_ANSWER_MAX, ASSIGNMENT_FEEDBACK_MAX, ASSIGNMENT_MAX_FILES, assignmentSchema, type AssignmentFile, type AssignmentStatus, type StudentAssignment } from "./course-assignment";
import { QUIZ_MAX_OPTIONS, QUIZ_MAX_QUESTIONS, quizSchema, type QuizResult, type StudentQuiz } from "./course-quiz";
import { contactWithEmail } from "./contact-identity";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { memberPortalUrl, safePortalNext, setPortalScope } from "./portal-address";
import type { MemberOnboarding } from "./portal-onboarding";
import type { TransportFactory } from "./messaging-providers";
import { safeHref } from "./page-schema";
import type { LessonAttachment } from "./lesson-images";
import { checkLessonFiles } from "./lesson-files";

type Scope = { agencyId: string; subAccountId: string; userId: string };
const httpsUrl = z.string().trim().max(1000).refine((v) => v === "" || safeHref(v)?.startsWith("https://"), "Use a full https:// link");
const denied = (error: unknown) => {
  if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change courses.");
  throw error;
};

// ── Courses, modules, lessons (admins edit) ───────────────────────────────────────────

export async function listCourses(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: courses.id,
      title: courses.title,
      status: courses.status,
      coverImageUrl: courses.coverImageUrl,
      /** The community (member portal) it's in (docs/MULTI-PORTAL.md). */
      portalId: courses.portalId,
      lessons: sql<number>`coalesce(stats.lessons, 0)`,
      students: sql<number>`coalesce(stats.students, 0)`,
      /** Average share of lessons students with access have done (0-1); null without students or lessons. */
      completion: sql<number | null>`stats.completion`,
      /** Courses this one includes when it's a bundle (0 = a normal course). */
      bundleCourses: sql<number>`(select count(*)::int from ${courseBundleItems} b where b.bundle_id = courses.id)`,
    })
    .from(courses)
    // Lessons, students and progress are each counted once for the whole account, never per student.
    .leftJoin(
      sql`(
        with l as (select course_id, count(*)::int as n from ${courseLessons} where sub_account_id = ${subAccountId} group by course_id),
        e as (select id, course_id from ${courseEnrollments} where sub_account_id = ${subAccountId} and status = 'active' and source <> 'team'),
        done as (
          select p.enrollment_id, x.course_id, count(*)::numeric as n
          from ${lessonProgress} p join ${courseLessons} x on x.id = p.lesson_id
          where p.sub_account_id = ${subAccountId}
          group by p.enrollment_id, x.course_id
        ),
        s as (
          select e.course_id, count(*)::int as n, avg(least(coalesce(done.n, 0) / l.n, 1)) filter (where l.n > 0)::float8 as completion
          from e left join l on l.course_id = e.course_id left join done on done.enrollment_id = e.id and done.course_id = e.course_id
          group by e.course_id
        )
        select course_id, l.n as lessons, s.n as students, s.completion from l full join s using (course_id)
      ) stats`,
      sql`stats.course_id = ${courses.id}`,
    )
    // A team page for one portal (setPortalScope, docs/MULTI-PORTAL.md "In the CRM") lists that portal's; else all.
    .where(and(eq(courses.subAccountId, subAccountId), sql`app.in_portal(${courses.portalId})`))
    .orderBy(desc(courses.updatedAt));
}

export async function getCourse(tx: UserTx, subAccountId: string, courseId: string) {
  const [course] = await tx.select().from(courses).where(and(eq(courses.subAccountId, subAccountId), eq(courses.id, courseId)));
  if (!course) return null;
  const modules = await tx.select().from(courseModules).where(eq(courseModules.courseId, courseId)).orderBy(asc(courseModules.position), asc(courseModules.createdAt));
  const lessons = await tx.select().from(courseLessons).where(eq(courseLessons.courseId, courseId)).orderBy(asc(courseLessons.position), asc(courseLessons.createdAt));
  const [group] = await tx.select({ id: communities.id, name: communities.name, status: communities.status }).from(communities).where(eq(communities.courseId, courseId));
  const bundle = await tx
    .select({ bundleId: courseBundleItems.bundleId, courseId: courseBundleItems.courseId })
    .from(courseBundleItems)
    .where(sql`${courseBundleItems.bundleId} = ${courseId} or ${courseBundleItems.courseId} = ${courseId}`)
    .orderBy(asc(courseBundleItems.position), asc(courseBundleItems.createdAt));
  return {
    ...course,
    group: group ?? null,
    /** The courses this bundle includes, in order (empty for a normal course). */
    bundleCourseIds: bundle.filter((b) => b.bundleId === courseId).map((b) => b.courseId),
    /** Bundles that include this course. */
    inBundles: bundle.filter((b) => b.courseId === courseId).map((b) => b.bundleId),
    modules: modules.map((m) => ({ ...m, lessons: lessons.filter((l) => l.moduleId === m.id) })),
  };
}

/** `scope.portalId`: the portal (community) it goes in (docs/MULTI-PORTAL.md); left out, the account's first. */
export async function createCourse(tx: UserTx, scope: Scope & { portalId?: string }, title: string) {
  try {
    const [row] = await tx
      .insert(courses)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, portalId: scope.portalId ?? scope.subAccountId, title: z.string().trim().min(1, "Name the course").max(200).parse(title), createdBy: scope.userId })
      .returning({ id: courses.id });
    await tx.insert(courseModules).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, courseId: row!.id, title: "Module 1" });
    return row!.id;
  } catch (error) {
    return denied(error);
  }
}

/** How lessons with a video are completed (docs/COURSES.md "Completing with the video"). */
export const VIDEO_COMPLETION = ["manual", "auto", "required"] as const;
export type VideoCompletion = (typeof VIDEO_COMPLETION)[number];

export const courseDetailsInput = z.object({
  title: z.string().trim().min(1, "Name the course").max(200),
  description: z.string().trim().max(3000),
  coverImageUrl: httpsUrl,
  status: z.enum(["draft", "published"]),
  /** Certificates of completion (docs/COURSES.md "Certificates"); left as they are when not given. */
  certificateEnabled: z.boolean().optional(),
  certificateSigner: z.string().trim().max(120, "Keep the signature line under 120 characters").optional(),
  /** Students can comment under lessons (docs/COURSES.md "Comments"). */
  commentsEnabled: z.boolean().optional(),
  /** Each lesson opens once the ones before it are complete (docs/COURSES.md "Drip"). */
  lessonsInOrder: z.boolean().optional(),
  /** Email members when a module opens for them by drip (docs/COURSES.md "When a module opens"). */
  unlockEmails: z.boolean().optional(),
  /** How lessons with a video are completed (docs/COURSES.md "Completing with the video"). */
  videoCompletion: z.enum(VIDEO_COMPLETION).optional(),
  /** A video lesson is complete once this share of it has been watched (50-100); null turns it off (docs/COURSES.md "Watch time"). */
  completeAtPercent: z.coerce.number().int().min(50, "Pick 50% to 100%").max(100, "Pick 50% to 100%").nullable().optional(),
  /** Members open the course themselves at this community level (2-20); null turns it off (docs/COURSES.md "Unlock at a level"). */
  unlockLevel: z.coerce.number().int().min(2, "Pick a level from 2 to 20").max(20, "Pick a level from 2 to 20").nullable().optional(),
});

export async function updateCourse(tx: UserTx, subAccountId: string, courseId: string, input: z.input<typeof courseDetailsInput>) {
  const d = courseDetailsInput.parse(input);
  await tx
    .update(courses)
    .set({
      title: d.title,
      description: d.description || null,
      coverImageUrl: d.coverImageUrl || null,
      status: d.status,
      ...(d.certificateEnabled === undefined ? {} : { certificateEnabled: d.certificateEnabled }),
      ...(d.certificateSigner === undefined ? {} : { certificateSigner: d.certificateSigner || null }),
      ...(d.commentsEnabled === undefined ? {} : { commentsEnabled: d.commentsEnabled }),
      ...(d.lessonsInOrder === undefined ? {} : { lessonsInOrder: d.lessonsInOrder }),
      ...(d.unlockEmails === undefined ? {} : { unlockEmails: d.unlockEmails }),
      ...(d.videoCompletion === undefined ? {} : { videoCompletion: d.videoCompletion }),
      ...(d.unlockLevel === undefined ? {} : { unlockLevel: d.unlockLevel }),
      ...(d.completeAtPercent === undefined ? {} : { completeAtPercent: d.completeAtPercent }),
    })
    .where(and(eq(courses.subAccountId, subAccountId), eq(courses.id, courseId)))
    .catch(denied);
}

/** Members open the course themselves at this community level (2-20), or not (null); docs/COURSES.md "Who gets a course". */
export async function setCourseUnlockLevel(tx: UserTx, subAccountId: string, courseId: string, level: number | null) {
  const v = courseDetailsInput.shape.unlockLevel.parse(level);
  await tx.update(courses).set({ unlockLevel: v ?? null }).where(and(eq(courses.subAccountId, subAccountId), eq(courses.id, courseId))).catch(denied);
}

/** `withGroup`: also delete its discussion group (as the person: their own RLS delete); left out, the group stays, unlinked. */
export async function deleteCourse(tx: UserTx, subAccountId: string, courseId: string, opts: { withGroup?: boolean } = {}) {
  const [group] = opts.withGroup ? await tx.select({ id: communities.id }).from(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.courseId, courseId))) : [];
  await tx.delete(courses).where(and(eq(courses.subAccountId, subAccountId), eq(courses.id, courseId))).catch(denied);
  if (group) {
    const gone = await tx.delete(communities).where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, group.id), eq(communities.kind, "group"))).returning({ id: communities.id }).catch(denied);
    if (!gone.length) throw new UserFacingError("You can't delete its group, so nothing was deleted. Untick “Also delete its group”, or ask an admin.");
  }
}

export async function addModule(tx: UserTx, scope: Omit<Scope, "userId">, courseId: string, title: string) {
  const [{ n }] = (await tx.select({ n: sql<number>`coalesce(max(position), -1)::int + 1` }).from(courseModules).where(eq(courseModules.courseId, courseId))) as [{ n: number }];
  const [row] = await tx
    .insert(courseModules)
    .values({ ...scope, courseId, title: z.string().trim().min(1, "Name the module").max(200).parse(title), position: n })
    .returning({ id: courseModules.id })
    .catch(denied);
  return row!.id;
}

export const moduleInput = z.object({
  title: z.string().trim().min(1, "Name the module").max(200),
  dripDays: z.coerce.number().int().min(0).max(3650),
  /** "YYYY-MM-DD": opens on that date (midnight in the account's time zone) instead of after dripDays; null clears it, left out keeps it. */
  dripOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date")
    .refine((v) => {
      const d = new Date(`${v}T00:00:00Z`);
      return !Number.isNaN(+d) && d.toISOString().startsWith(v);
    }, "Pick a date")
    .nullable()
    .optional(),
  /** An optional header image in the portal (docs/COURSES.md "Module images"; "" removes it); left out keeps it. */
  thumbnailUrl: httpsUrl.optional(),
});

export async function updateModule(tx: UserTx, subAccountId: string, moduleId: string, input: z.input<typeof moduleInput>) {
  const { dripOn, thumbnailUrl, ...d } = moduleInput.parse(input);
  await tx.update(courseModules).set({ ...d, ...(dripOn === undefined ? {} : { dripOn }), ...(thumbnailUrl === undefined ? {} : { thumbnailUrl: thumbnailUrl || null }) }).where(and(eq(courseModules.subAccountId, subAccountId), eq(courseModules.id, moduleId))).catch(denied);
}

export async function deleteModule(tx: UserTx, subAccountId: string, moduleId: string) {
  await tx.delete(courseModules).where(and(eq(courseModules.subAccountId, subAccountId), eq(courseModules.id, moduleId))).catch(denied);
}

/** Moves a module or lesson up/down within its list by renumbering positions. */
export async function moveItem(tx: UserTx, subAccountId: string, kind: "module" | "lesson", id: string, direction: -1 | 1) {
  const table = kind === "module" ? courseModules : courseLessons;
  const [item] = await tx.select().from(table).where(and(eq(table.subAccountId, subAccountId), eq(table.id, id)));
  if (!item) return;
  const siblings = await tx
    .select({ id: table.id })
    .from(table)
    .where(kind === "module" ? eq(courseModules.courseId, (item as typeof courseModules.$inferSelect).courseId) : eq(courseLessons.moduleId, (item as typeof courseLessons.$inferSelect).moduleId))
    .orderBy(asc(table.position), asc(table.createdAt));
  const i = siblings.findIndex((s) => s.id === id);
  const j = i + direction;
  if (j < 0 || j >= siblings.length) return;
  [siblings[i], siblings[j]] = [siblings[j]!, siblings[i]!];
  for (const [position, s] of siblings.entries()) await tx.update(table).set({ position }).where(eq(table.id, s.id)).catch(denied);
}

/** The course builder's drag and drop: every module in order, each with its lessons in order (lessons can change module). */
export const courseLayoutInput = z.array(z.object({ id: z.uuid(), lessons: z.array(z.uuid()).max(500) })).min(1).max(200);

/**
 * Saves the whole order at once (docs/COURSES.md "Course builder"). The layout must list exactly the course's modules and
 * lessons, so a stale page (someone added or removed one meanwhile) is refused instead of losing anything.
 */
export async function reorderCourse(tx: UserTx, subAccountId: string, courseId: string, input: z.input<typeof courseLayoutInput>) {
  const layout = courseLayoutInput.parse(input);
  const mods = await tx.select({ id: courseModules.id }).from(courseModules).where(and(eq(courseModules.subAccountId, subAccountId), eq(courseModules.courseId, courseId)));
  const lessons = await tx.select({ id: courseLessons.id, moduleId: courseLessons.moduleId, position: courseLessons.position }).from(courseLessons).where(and(eq(courseLessons.subAccountId, subAccountId), eq(courseLessons.courseId, courseId)));
  const given = layout.flatMap((m) => m.lessons);
  const same = (a: string[], b: string[]) => a.length === b.length && new Set(a).size === a.length && a.every((x) => b.includes(x));
  if (!same(layout.map((m) => m.id), mods.map((m) => m.id)) || !same(given, lessons.map((l) => l.id))) {
    throw new UserFacingError("The course changed since this page loaded. Reload the page and try again.");
  }
  for (const [position, m] of layout.entries()) await tx.update(courseModules).set({ position }).where(and(eq(courseModules.id, m.id), eq(courseModules.subAccountId, subAccountId))).catch(denied);
  const was = new Map(lessons.map((l) => [l.id, l]));
  for (const m of layout) {
    for (const [position, id] of m.lessons.entries()) {
      const l = was.get(id)!;
      if (l.moduleId === m.id && l.position === position) continue;
      await tx.update(courseLessons).set({ moduleId: m.id, position }).where(and(eq(courseLessons.id, id), eq(courseLessons.subAccountId, subAccountId))).catch(denied);
    }
  }
}

/** Copies a lesson (video, text, downloads, quiz, assignment, free preview) into a module, as its last lesson or after `after`. */
async function copyLesson(tx: UserTx, scope: Omit<Scope, "userId">, source: typeof courseLessons.$inferSelect, target: { courseId: string; moduleId: string }, title: string, after?: number) {
  let position: number;
  if (after === undefined) {
    const [{ n }] = (await tx.select({ n: sql<number>`coalesce(max(position), -1)::int + 1` }).from(courseLessons).where(eq(courseLessons.moduleId, target.moduleId))) as [{ n: number }];
    position = n;
  } else {
    position = after + 1;
    await tx.update(courseLessons).set({ position: sql`${courseLessons.position} + 1` }).where(and(eq(courseLessons.moduleId, target.moduleId), sql`${courseLessons.position} > ${after}`)).catch(denied);
  }
  const [row] = await tx
    .insert(courseLessons)
    .values({
      ...scope,
      courseId: target.courseId,
      moduleId: target.moduleId,
      title: title.slice(0, 200),
      position,
      videoUrl: source.videoUrl,
      thumbnailUrl: source.thumbnailUrl,
      body: source.body,
      attachments: source.attachments,
      quiz: source.quiz,
      assignment: source.assignment,
      freePreview: source.freePreview,
    })
    .returning({ id: courseLessons.id })
    .catch(denied);
  return row!.id;
}

/** "Duplicate lesson": a copy right below it, named "… (copy)". Students' progress isn't copied. */
export async function duplicateLesson(tx: UserTx, scope: Omit<Scope, "userId">, lessonId: string) {
  const [l] = await tx.select().from(courseLessons).where(and(eq(courseLessons.subAccountId, scope.subAccountId), eq(courseLessons.id, lessonId)));
  if (!l) throw new UserFacingError("That lesson doesn't exist any more.");
  return copyLesson(tx, scope, l, { courseId: l.courseId, moduleId: l.moduleId }, `${l.title} (copy)`, l.position);
}

/** "Import lesson from another course": a copy of a lesson from any course in the account, at the end of a module. */
export async function importLesson(tx: UserTx, scope: Omit<Scope, "userId">, courseId: string, moduleId: string, lessonId: string) {
  const [l] = await tx.select().from(courseLessons).where(and(eq(courseLessons.subAccountId, scope.subAccountId), eq(courseLessons.id, lessonId)));
  if (!l) throw new UserFacingError("That lesson doesn't exist any more.");
  const [m] = await tx.select({ id: courseModules.id }).from(courseModules).where(and(eq(courseModules.subAccountId, scope.subAccountId), eq(courseModules.courseId, courseId), eq(courseModules.id, moduleId)));
  if (!m) throw new UserFacingError("Pick a module of this course.");
  return copyLesson(tx, scope, l, { courseId, moduleId }, l.title);
}

export type ImportableLesson = { id: string; title: string; courseId: string; courseTitle: string; moduleTitle: string };

/** Lessons of the account's other courses, for "Import lesson" (course, module and lesson order; at most 1,000). */
export async function listImportableLessons(tx: UserTx, subAccountId: string, courseId: string): Promise<ImportableLesson[]> {
  return tx
    .select({ id: courseLessons.id, title: courseLessons.title, courseId: courses.id, courseTitle: courses.title, moduleTitle: courseModules.title })
    .from(courseLessons)
    .innerJoin(courseModules, eq(courseModules.id, courseLessons.moduleId))
    .innerJoin(courses, eq(courses.id, courseLessons.courseId))
    .where(and(eq(courseLessons.subAccountId, subAccountId), ne(courseLessons.courseId, courseId)))
    .orderBy(asc(courses.title), asc(courseModules.position), asc(courseLessons.position))
    .limit(1000);
}

export async function addLesson(tx: UserTx, scope: Omit<Scope, "userId">, courseId: string, moduleId: string, title: string) {
  const [{ n }] = (await tx.select({ n: sql<number>`coalesce(max(position), -1)::int + 1` }).from(courseLessons).where(eq(courseLessons.moduleId, moduleId))) as [{ n: number }];
  const [row] = await tx
    .insert(courseLessons)
    .values({ ...scope, courseId, moduleId, title: z.string().trim().min(1, "Name the lesson").max(200).parse(title), position: n })
    .returning({ id: courseLessons.id })
    .catch(denied);
  return row!.id;
}

export const lessonInput = z.object({
  title: z.string().trim().min(1, "Name the lesson").max(200),
  videoUrl: httpsUrl,
  /** An optional image for the portal's lesson lists ("" removes it); left out keeps it. */
  thumbnailUrl: httpsUrl.optional(),
  body: z.string().max(20_000),
  /** Web links, and Library files by id (docs/COURSES.md "Library files as downloads"; checked by checkLessonFiles). */
  attachments: z
    .array(
      z.union([
        z.object({ name: z.string().trim().max(120).default(""), file_id: z.uuid("Pick a file from the Library") }),
        z.object({ name: z.string().trim().min(1, "Name the download").max(120), url: httpsUrl.refine((v) => v !== "", "Add the link") }),
      ]),
    )
    .max(20),
  /** null removes the quiz; left out keeps it. */
  quiz: quizSchema.nullable().optional(),
  /** null removes the assignment; left out keeps it. */
  assignment: assignmentSchema.nullable().optional(),
  /** Anyone signed in to the portal can open it before buying (docs/COURSES.md "Free preview"). */
  freePreview: z.boolean().optional(),
});

export async function updateLesson(tx: UserTx, subAccountId: string, lessonId: string, input: z.input<typeof lessonInput>) {
  const d = lessonInput.parse(input);
  await checkLessonFiles(tx, subAccountId, lessonId, d.attachments);
  await tx
    .update(courseLessons)
    .set({ title: d.title, videoUrl: d.videoUrl || null, ...(d.thumbnailUrl !== undefined ? { thumbnailUrl: d.thumbnailUrl || null } : {}), body: d.body || null, attachments: d.attachments, ...(d.quiz !== undefined ? { quiz: d.quiz } : {}), ...(d.assignment !== undefined ? { assignment: d.assignment } : {}), ...(d.freePreview !== undefined ? { freePreview: d.freePreview } : {}) })
    .where(and(eq(courseLessons.subAccountId, subAccountId), eq(courseLessons.id, lessonId)))
    .catch(denied);
}

export async function deleteLesson(tx: UserTx, subAccountId: string, lessonId: string) {
  await tx.delete(courseLessons).where(and(eq(courseLessons.subAccountId, subAccountId), eq(courseLessons.id, lessonId))).catch(denied);
}

// ── Students ────────────────────────────────────────────────────────────────────────────

export async function listStudents(tx: UserTx, courseId: string) {
  return tx
    .select({
      id: courseEnrollments.id,
      contactId: courseEnrollments.contactId,
      status: courseEnrollments.status,
      source: courseEnrollments.source,
      enrolledAt: courseEnrollments.enrolledAt,
      lastSeenAt: courseEnrollments.lastSeenAt,
      name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, 'Contact')`,
      email: contacts.email,
      completed: sql<number>`(select count(*)::int from ${lessonProgress} p where p.enrollment_id = course_enrollments.id)`,
      certificateCode: sql<string | null>`(select c.code from ${courseCertificates} c where c.enrollment_id = course_enrollments.id)`,
    })
    .from(courseEnrollments)
    .innerJoin(contacts, eq(contacts.id, courseEnrollments.contactId))
    // The team's own access (docs/COURSES.md "Team in the portal") isn't a student.
    .where(and(eq(courseEnrollments.courseId, courseId), ne(courseEnrollments.source, "team")))
    .orderBy(desc(courseEnrollments.enrolledAt))
    .limit(500);
}

/**
 * The course's progress report (docs/COURSES.md "Progress"): students with access now, how many started and finished,
 * the average progress, and how many finished each lesson, in course order (where students drop off). Read as the
 * signed-in person (RLS: the Courses module).
 */
export type CourseProgress = {
  students: number;
  started: number;
  finished: number;
  /** Average share of lessons done across students with access (0-1), null without students or lessons. */
  average: number | null;
  lessons: { id: string; title: string; moduleTitle: string; done: number }[];
};

export async function courseProgress(tx: UserTx, courseId: string): Promise<CourseProgress> {
  const lessons = (await tx.execute<{ id: string; title: string; module_title: string; done: number }>(sql`
    with e as (select id from course_enrollments where course_id = ${courseId} and status = 'active' and source <> 'team')
    select l.id, l.title, m.title as module_title,
      (select count(*)::int from lesson_progress p join e on e.id = p.enrollment_id where p.lesson_id = l.id) as done
    from course_lessons l join course_modules m on m.id = l.module_id
    where l.course_id = ${courseId}
    order by m.position, m.created_at, l.position, l.created_at
  `)) as unknown as { id: string; title: string; module_title: string; done: number }[];
  const [t] = (await tx.execute<{ students: number; started: number; finished: number; average: number | null }>(sql`
    with e as (select id from course_enrollments where course_id = ${courseId} and status = 'active' and source <> 'team'),
    n as (select count(*)::int as lessons from course_lessons where course_id = ${courseId}),
    per as (select e.id, (select count(*) from lesson_progress p join course_lessons l on l.id = p.lesson_id
        where p.enrollment_id = e.id and l.course_id = ${courseId})::int as done from e)
    select (select count(*)::int from per) as students,
      (select count(*)::int from per where done > 0) as started,
      (select count(*)::int from per, n where n.lessons > 0 and done >= n.lessons) as finished,
      (select avg(least(done::numeric / n.lessons, 1))::float8 from per, n where n.lessons > 0) as average
  `)) as unknown as { students: number; started: number; finished: number; average: number | null }[];
  return {
    students: t?.students ?? 0,
    started: t?.started ?? 0,
    finished: t?.finished ?? 0,
    average: t?.average == null ? null : Number(t.average),
    lessons: lessons.map((l) => ({ id: l.id, title: l.title, moduleTitle: l.module_title, done: Number(l.done) })),
  };
}

/** Adds a student by email (creating the contact if needed). */
export async function enrollByEmail(tx: UserTx, scope: Scope, courseId: string, input: { email: string; name?: string }) {
  const email = z.email("Enter a valid email").parse(input.email.trim().toLowerCase());
  let contact = await contactWithEmail(tx, scope.subAccountId, email);
  if (!contact) {
    const [first, ...rest] = (input.name ?? "").trim().split(/\s+/);
    [contact] = await tx
      .insert(contacts)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, email, firstName: first || null, lastName: rest.join(" ") || null, source: "Course enrollment" })
      .returning({ id: contacts.id });
  }
  try {
    await tx
      .insert(courseEnrollments)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, courseId, contactId: contact!.id, source: "manual" })
      .onConflictDoUpdate({
        target: [courseEnrollments.courseId, courseEnrollments.contactId],
        // Added by the team: it stays even if a bundle that also gave it is lost later, or the person leaves the team.
        set: { status: "active", source: sql`case when "course_enrollments"."source" in ('bundle', 'team', 'group') then 'manual' else "course_enrollments"."source" end` },
      });
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You don't have access to courses here.");
    if (isUniqueViolation(error)) return contact!.id;
    throw error;
  }
  return contact!.id;
}

export async function setEnrollmentStatus(tx: UserTx, subAccountId: string, enrollmentId: string, status: "active" | "revoked") {
  await tx
    .update(courseEnrollments)
    .set({ status: z.enum(["active", "revoked"]).parse(status) })
    .where(and(eq(courseEnrollments.subAccountId, subAccountId), eq(courseEnrollments.id, enrollmentId)));
}

// ── Student portal: signed sessions and magic links ────────────────────────────────────

function portalKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("student-portal").digest();
}

/** "<contactId>.<subAccountId>.<expires>.<sig>" — used for sign-in links (1 day) and the session cookie (30 days). */
export function signStudentToken(subAccountId: string, contactId: string, ttlMs: number, now = Date.now()) {
  const body = `${contactId}.${subAccountId}.${Math.floor((now + ttlMs) / 1000)}`;
  return `${body}.${createHmac("sha256", portalKey()).update(body).digest("base64url").slice(0, 32)}`;
}

export function verifyStudentToken(token: string | undefined, subAccountId: string, now = Date.now()): string | null {
  const parts = (token ?? "").split(".");
  if (parts.length !== 4) return null;
  const [contactId, sub, exp, sig] = parts as [string, string, string, string];
  if (sub !== subAccountId || !/^[0-9a-f-]{36}$/i.test(contactId) || Number(exp) * 1000 < now) return null;
  const expected = createHmac("sha256", portalKey()).update(`${contactId}.${sub}.${exp}`).digest("base64url").slice(0, 32);
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? contactId : null;
}

/**
 * "Preview as member": a team member's read-only look at the portal as one student (docs/COURSES.md "Preview as
 * member"). Minted only after the team member's own read of the contact passed RLS. Five parts and its own signing
 * prefix, so it never works as a student session (verifyStudentToken) and a session never works as a preview.
 */
export function signStudentPreviewToken(subAccountId: string, contactId: string, ttlMs: number, now = Date.now()) {
  const body = `preview.${contactId}.${subAccountId}.${Math.floor((now + ttlMs) / 1000)}`;
  return `${body}.${createHmac("sha256", portalKey()).update(`preview:${body}`).digest("base64url").slice(0, 32)}`;
}

export function verifyStudentPreviewToken(token: string | undefined, subAccountId: string, now = Date.now()): string | null {
  const parts = (token ?? "").split(".");
  if (parts.length !== 5 || parts[0] !== "preview") return null;
  const [, contactId, sub, exp, sig] = parts as [string, string, string, string, string];
  if (sub !== subAccountId || !/^[0-9a-f-]{36}$/i.test(contactId) || Number(exp) * 1000 < now) return null;
  const expected = createHmac("sha256", portalKey()).update(`preview:preview.${contactId}.${sub}.${exp}`).digest("base64url").slice(0, 32);
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? contactId : null;
}

export const PREVIEW_TTL = 2 * 3_600_000;

/**
 * "View as" → "Preview as a new member who has nothing" (docs/COURSES.md "Preview as member"): a preview session for
 * no contact. Every portal read for it finds nothing (no courses, groups or community), so the portal shows what someone
 * signed in with nothing bought sees: locked courses with their prices and the groups they can join. Nothing is created.
 */
export const PREVIEW_NEW_MEMBER = "00000000-0000-0000-0000-000000000000";
const SAMPLE_MEMBER = "00000000-0000-4000-8000-";
/**
 * "Preview as member" → "A normal member" before the portal has any: a made-up sample member, one id per portal (so two
 * portals' previews never wait for each other). No saved contact has it: each preview read adds a stand-in who bought
 * the lowest paid tier inside its own transaction, which is always rolled back (community-sample-access.ts).
 */
export const sampleMemberId = (portalId: string) => SAMPLE_MEMBER + portalId.slice(-12).toLowerCase();
export const isSampleMember = (contactId: string) => contactId.startsWith(SAMPLE_MEMBER);
/** Whether a preview is of someone who doesn't exist (brand new, or the sample member): there's no contact to check. */
export const isPreviewStandIn = (contactId: string) => contactId === PREVIEW_NEW_MEMBER || isSampleMember(contactId);

export const LINK_TTL = 24 * 3_600_000;
export const SESSION_TTL = 30 * 24 * 3_600_000;

/** What happened to a sign-in link or invitation (team side and MCP show it; the public form never does). */
export type PortalLinkResult = "sent" | "no_access" | "failed" | "invalid";

export const INVITE_TTL = 7 * 24 * 3_600_000;

/**
 * Emails a sign-in link (run withService). The public sign-in form ignores the result, so it doesn't reveal who is
 * enrolled. `invite`: the team just gave them access to this course or community (the team side and MCP, after the
 * person's own add went through RLS): a welcome email whose link works for 7 days. `portalId`: which of the account's
 * portals (docs/MULTI-PORTAL.md): the link and session are for that portal only, and only its members get one; left
 * out, the account's first portal, and anyone with access anywhere in the account. `noAccess` (the portal's own sign-in
 * form): someone in the account without access to this portal gets a short "no access yet" email instead of nothing.
 */
export async function sendStudentLink(
  tx: UserTx,
  subAccountId: string,
  email: string,
  origin: string,
  deps: { transport?: TransportFactory } = {},
  opts: { invite?: string; next?: string | null; portalId?: string; noAccess?: boolean } = {},
): Promise<PortalLinkResult> {
  const parsed = z.email().safeParse(email.trim().toLowerCase());
  if (!parsed.success) return "invalid";
  const portalId = opts.portalId ?? subAccountId;
  // Membership of this portal only (app.current_portal, docs/MULTI-PORTAL.md).
  if (opts.portalId) await setPortalScope(tx, opts.portalId);
  const [student] = await tx.execute<{ contact_id: string; first_name: string | null; business_name: string }>(sql`select * from app.student_lookup(${subAccountId}, ${parsed.data})`);
  if (!student) return opts.noAccess && opts.portalId ? sendNoAccess(tx, subAccountId, parsed.data, origin, opts.portalId, deps) : "no_access";
  const portal = await memberPortalUrl(tx, portalId, origin);
  // A share link they opened while signed out (docs/COURSES.md "Share links"): the email link takes them back there.
  const next = safePortalNext(opts.next);
  const link = `${portal}/access/${signStudentToken(portalId, student.contact_id, opts.invite ? INVITE_TTL : LINK_TTL)}${next ? `?next=${encodeURIComponent(next)}` : ""}`;
  const hi = `Hi ${student.first_name || "there"},`;
  const what = opts.invite?.trim().slice(0, 150);
  const name = opts.portalId ? ((await portalName(tx, subAccountId)) ?? student.business_name) : student.business_name;
  const subject = what ? `You now have access to ${what}` : `Your sign-in link for ${name}`;
  const body = what
    ? `${hi}\n\n${student.business_name} has given you access to ${what}.\n\nOpen it here (this link signs you in and works for 7 days):\n${link}\n\nAfter that, sign in any time at ${portal} with this email address: we'll email you a new link.`
    : `${hi}\n\nUse this link to open your courses (it works for 24 hours):\n${link}\n\nIf you didn't ask for it, you can ignore this email.`;
  // The copy kept in Conversations hides the link: anyone who can read the inbox could otherwise sign in as this member.
  // Only the email itself carries it.
  const kept = body.split(link).join("[sign-in link, only in the email]");
  const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${subAccountId}, ${student.contact_id}, ${subject}, ${kept}) as id`);
  if (!row?.id) return "failed";
  // They asked for it just now (or the team just gave them access), so it goes out even with Do not disturb on.
  const q: QueuedMessage = { messageId: row.id, subAccountId, channel: "email", to: parsed.data, subject, body, requested: true, portal: true };
  return (await deliverMessage(tx, q, deps)) === "sent" ? "sent" : "failed";
}

/**
 * Emails a member their 6-digit sign-in code (docs/COURSES.md "Signing in"; run withService, after issuePortalCode): from
 * the account's own email, with the portal's name, logo and colour, never the platform's. Without a `code` (the email isn't
 * a member of this portal), someone in the account gets the same "no access yet" email as with a sign-in link, and anyone
 * else nothing. The sign-in form ignores the result, so it never says which.
 */
export async function sendStudentCode(
  tx: UserTx,
  scope: { subAccountId: string; portalId: string },
  input: { email: string; code: string | null; origin: string },
  deps: { transport?: TransportFactory } = {},
): Promise<PortalLinkResult> {
  const { subAccountId, portalId } = scope;
  const { email, code } = input;
  await setPortalScope(tx, portalId);
  if (!code) return sendNoAccess(tx, subAccountId, email, input.origin, portalId, deps);
  const [student] = await tx.execute<{ contact_id: string; first_name: string | null; business_name: string }>(sql`select * from app.student_lookup(${subAccountId}, ${email})`);
  if (!student) return "no_access";
  const name = (await portalName(tx, subAccountId)) ?? student.business_name;
  const heading = `Your ${name} sign-in code`.slice(0, 180);
  const hi = `Hi ${student.first_name || "there"},`;
  const lead = `${hi} enter this code on the sign-in page to open ${name}. It works once and expires in 10 minutes. If you didn't ask for it, you can ignore this email: nobody can sign in without the code.`;
  const text = (shown: string) => `${hi}\n\nYour sign-in code for ${name}:\n\n${shown}\n\nEnter it on the sign-in page. It works once and expires in 10 minutes.\n\nIf you didn't ask for it, you can ignore this email: nobody can sign in without the code.`;
  // Like the sign-in link: the copy kept in Conversations hides the code (subject and text), or anyone who can read the
  // inbox could sign in as this member.
  const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${subAccountId}, ${student.contact_id}, ${heading}, ${text("[sign-in code, only in the email]")}) as id`);
  if (!row?.id) return "failed";
  const q: QueuedMessage = {
    messageId: row.id,
    subAccountId,
    channel: "email",
    to: email,
    subject: `${heading}: ${code}`,
    body: text(code),
    presentation: { heading, intro: lead, code, button: null, secondaryLink: null },
    // They asked for it just now, so it goes out even with Do not disturb on.
    requested: true,
    portal: true,
  };
  return (await deliverMessage(tx, q, deps)) === "sent" ? "sent" : "failed";
}

/** The portal's own name (its Branding, then the brand kit, then the account), for the portal named in this transaction. */
async function portalName(tx: UserTx, subAccountId: string): Promise<string | null> {
  const [r] = await tx.execute<{ name: string | null }>(sql`select app.portal_look(${subAccountId}::uuid) ->> 'name' as name`);
  return r?.name ?? null;
}

/**
 * Someone in the account asked to sign in to a portal they aren't a member of (docs/MULTI-PORTAL.md "Addresses and sign-in"): a short
 * email saying so, with the portal's address (its About page and prices, when the team turned them on). Answers
 * "no_access" either way, so the team side's messages stay the same.
 */
async function sendNoAccess(tx: UserTx, subAccountId: string, email: string, origin: string, portalId: string, deps: { transport?: TransportFactory }): Promise<PortalLinkResult> {
  const [who] = await tx.execute<{ contact_id: string; first_name: string | null }>(sql`select * from app.portal_no_access(${subAccountId}::uuid, ${email})`);
  const portal = await memberPortalUrl(tx, portalId, origin);
  const name = (await portalName(tx, subAccountId)) ?? "this community";
  if (!who) {
    // An email typed on a form, booking or checkout with a member's phone number: theirs, but not for signing in until the team
    // allows it (docs/CONTACTS.md "Other emails"). Only the email itself says which address does work.
    const [held] = await tx.execute<{ contact_id: string; first_name: string | null; hint: string }>(sql`select * from app.portal_held_email(${subAccountId}::uuid, ${email})`);
    if (!held) return "no_access";
    const subject = `Sign in to ${name} with your other email`.slice(0, 200);
    const text = (hint: string) =>
      `Hi ${held.first_name || "there"},\n\nYou asked to sign in to ${name} with this email address, but your account uses another one: ${hint}.\n\nSign in with that email here: ${portal}\n\nWant to use this address too? Reply to this email and ask the team to turn it on.\n\nIf you didn't ask for this, you can ignore this email.`;
    const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${subAccountId}, ${held.contact_id}, ${subject}, ${text("their main email")}) as id`);
    if (row?.id) await deliverMessage(tx, { messageId: row.id, subAccountId, channel: "email", to: email, subject, body: text(held.hint), requested: true, portal: true }, deps);
    return "no_access";
  }
  const subject = `You don't have access to ${name} yet`.slice(0, 200);
  const body = `Hi ${who.first_name || "there"},\n\nYou asked to sign in to ${name} with this email address, but it isn't a member yet.\n\nIf you joined or paid with another email address, sign in with that one. To see what's inside and how to join: ${portal}\n\nIf you didn't ask for this, you can ignore this email.`;
  const [row] = await tx.execute<{ id: string | null }>(sql`select app.queue_system_email(${subAccountId}, ${who.contact_id}, ${subject}, ${body}) as id`);
  if (row?.id) await deliverMessage(tx, { messageId: row.id, subAccountId, channel: "email", to: email, subject, body, requested: true, portal: true }, deps);
  return "no_access";
}

/**
 * The course or community someone was just added to, and why they can't use it in the portal yet (problem null:
 * nothing in the way). Read as the team member (RLS); null when it isn't there or they can't see it. A course or
 * community still in draft, or a course's group whose course is a draft, keeps members out (app.student_has_access).
 */
export async function portalTarget(tx: UserTx, subAccountId: string, target: { courseId: string } | { communityId: string }): Promise<{ name: string; problem: string | null; portalId: string } | null> {
  if ("courseId" in target) {
    const [c] = (await tx.execute(sql`select title, status, portal_id from public.courses where id = ${target.courseId} and sub_account_id = ${subAccountId}`)) as unknown as { title: string; status: string; portal_id: string }[];
    if (!c) return null;
    return { name: c.title, portalId: c.portal_id, problem: c.status === "published" ? null : `"${c.title}" is a draft, so students can't open it yet. Publish it, then send them a sign-in link.` };
  }
  const [m] = (await tx.execute(sql`
    select cm.name, cm.status, cm.portal_id, co.title as course_title, co.status as course_status
    from public.communities cm left join public.courses co on co.id = cm.course_id
    where cm.id = ${target.communityId} and cm.sub_account_id = ${subAccountId}`)) as unknown as { name: string; status: string; portal_id: string; course_title: string | null; course_status: string | null }[];
  if (!m) return null;
  if (m.status !== "published") return { name: m.name, portalId: m.portal_id, problem: `"${m.name}" is a draft, so members can't open it yet. Publish it, then send them a sign-in link.` };
  if (m.course_title && m.course_status !== "published") return { name: m.name, portalId: m.portal_id, problem: `"${m.name}" is the group of the course "${m.course_title}", which is a draft, so members can't open it yet. Publish the course, then send them a sign-in link.` };
  return { name: m.name, portalId: m.portal_id, problem: null };
}

/** The team-side message after adding someone or sending a link (never repeats the email: the list shows it). */
export function portalLinkMessage(result: PortalLinkResult, problem: string | null, invite: boolean) {
  const not = invite ? "Added, but no email was sent: " : "Not sent: ";
  if (problem) return `${not}${problem}`;
  switch (result) {
    case "sent":
      return invite ? "Added. They got an email with a link that signs them in to the portal." : "Sign-in link sent.";
    case "no_access":
      return `${not}they have no active access in this account's portal.`;
    case "invalid":
      return `${not}that isn't a valid email address.`;
    default:
      return `${invite ? "Added, but t" : "T"}he email couldn't be sent. Check Settings → Email (the failed message is in the contact's conversation).`;
  }
}

export type StudentHome = {
  business_name: string;
  /** The portal's look (app.portal_look, added by the portal loader; docs/COURSES.md "Portal branding"). */
  branding: {
    primaryColor?: string;
    logoUrl?: string;
    logoDarkUrl?: string;
    accentColor?: string;
    coverUrl?: string;
    welcomeBannerUrl?: string;
    welcomeMessage?: string;
    tagline?: string;
    memberAlias?: string;
    teamAlias?: string;
  } | null;
  /**
   * The signed-in person. A team member's own portal profile shows their app login's name and email (1160), not the
   * CRM contact's, which forms and the team can change. `name`: the full name (since 1160).
   */
  student: { first_name: string | null; email: string | null; name?: string | null } | null;
  courses: { id: string; status?: "draft" | "published"; title: string; description: string | null; cover_image_url: string | null; lessons: number; completed: number;
    /** The first open lesson not yet completed, for "Continue learning" (0948); null when all are done or locked. */
    next_lesson?: { id: string; title: string; thumbnail_url: string | null } | null }[];
  /** Unread notifications for the portal's bell (added by the portal loader). */
  unread_notifications?: number;
  /** Member chat: unread messages; undefined / null when chat is off (no Chats tab). */
  unread_chats?: number | null;
  /** What the member still has to see of onboarding (added by the portal loader; docs/COURSES.md "Onboarding"). */
  onboarding?: MemberOnboarding | null;
  /** The business's own privacy and terms links (added by the portal loader from app.portal_brand). */
  legal?: { privacyUrl: string | null; termsUrl: string | null };
};
export type StudentCourse = {
  id: string;
  /** "draft" only for the team's own enrollment (docs/COURSES.md "Team in the portal"). */
  status?: "draft" | "published";
  title: string;
  description: string | null;
  enrolled_at: string;
  /** Lessons open one by one, once the ones before are complete. */
  lessons_in_order: boolean;
  /** Lessons with a video: marked by the student, completed when the video ends, or Mark as complete only after it ends. */
  video_completion: VideoCompletion;
  /** `open`: the student can watch it now (module unlocked and, with lessons in order, every lesson before it complete). */
  modules: { id: string; title: string; thumbnail_url?: string | null; unlock_at: string; unlocked: boolean; lessons: { id: string; title: string; thumbnail_url: string | null; completed: boolean; open: boolean; /** Closed until the member earns its points reward (docs/COMMUNITY.md "Lesson reward locks"). */ reward_lock?: { reward: { id: string; name: string; min_points: number } | null; my_points: number } | null }[] }[];
};
export type StudentLesson = {
  id: string;
  course_id: string;
  title: string;
  video_url: string | null;
  body: string | null;
  attachments: LessonAttachment[];
  completed: boolean;
  quiz: StudentQuiz | null;
  assignment: StudentAssignment | null;
  /** Seconds into the video where it picks up (0: from the start). */
  resume_at: number;
};

/** Starts "Signed in to the student portal" automations (run withService, after the signed link was checked). */
export async function studentSignedIn(tx: UserTx, subAccountId: string, contactId: string) {
  await tx.execute(sql`select app.student_signed_in(${subAccountId}, ${contactId})`);
}
/** The client account's own brand in the student portal, signed in or not (docs/COURSES.md "Portal branding"). */
export type PortalBrand = { businessName: string; logoUrl: string | null; primaryColor: string | null; privacyUrl: string | null; termsUrl: string | null };
/** app.portal_brand (app_service only): name, logo, main colour and the business's own legal links. Null: no such account. */
export async function portalBrand(tx: UserTx, subAccountId: string): Promise<PortalBrand | null> {
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) return null;
  const [row] = await tx.execute<{ business_name: string; logo_url: string | null; primary_color: string | null; privacy_url: string | null; terms_url: string | null }>(
    sql`select * from app.portal_brand(${subAccountId})`,
  );
  return row ? { businessName: row.business_name, logoUrl: row.logo_url, primaryColor: row.primary_color, privacyUrl: row.privacy_url, termsUrl: row.terms_url } : null;
}
export async function studentHome(tx: UserTx, subAccountId: string, contactId: string) {
  const [row] = await tx.execute<{ h: StudentHome }>(sql`select app.student_home(${subAccountId}, ${contactId}) as h`);
  return row?.h ?? null;
}
export async function studentCourse(tx: UserTx, subAccountId: string, contactId: string, courseId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(courseId)) return null;
  const [row] = await tx.execute<{ c: StudentCourse | null }>(sql`select app.student_course(${subAccountId}, ${contactId}, ${courseId}) as c`);
  return row?.c ?? null;
}
/** Where a course or one of its modules opens: the first open lesson not yet completed, else the first open one. */
export function firstLessonToOpen<L extends { open: boolean; completed: boolean }>(lessons: L[]): L | undefined {
  const open = lessons.filter((l) => l.open);
  return open.find((l) => !l.completed) ?? open[0];
}
/** A locked course's free preview lessons, and one of them opened (portal, `withService` after the signed session). */
export type StudentCoursePreview = {
  lessons: { id: string; title: string; module_title: string }[];
  lesson: { id: string; title: string; video_url: string | null; body: string | null; attachments: LessonAttachment[] } | null;
};
export async function studentCoursePreview(tx: UserTx, subAccountId: string, contactId: string, courseId: string, lessonId?: string | null): Promise<StudentCoursePreview | null> {
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuid.test(courseId)) return null;
  const lesson = lessonId && uuid.test(lessonId) ? lessonId : null;
  const [row] = await tx.execute<{ p: StudentCoursePreview | null }>(sql`select app.student_course_preview(${subAccountId}, ${contactId}, ${courseId}, ${lesson}::uuid) as p`);
  return row?.p ?? null;
}

/** The member's community points and level, and the courses they could open by level ({course id: level}). */
export type StudentLevelUnlocks = { points: number; level: number; courses: Record<string, number> };

export async function studentLevelUnlocks(tx: UserTx, subAccountId: string, contactId: string): Promise<StudentLevelUnlocks | null> {
  const [row] = await tx.execute<{ u: StudentLevelUnlocks | null }>(sql`select app.student_level_unlocks(${subAccountId}, ${contactId}) as u`);
  return row?.u ?? null;
}

/** Opens a course the member has reached the level for (docs/COURSES.md "Unlock at a level"). */
export async function studentUnlockCourse(tx: UserTx, subAccountId: string, contactId: string, courseId: string): Promise<"unlocked" | "level" | "none"> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(courseId)) return "none";
  const [row] = await tx.execute<{ r: "unlocked" | "level" | "none" }>(sql`select app.student_unlock_course(${subAccountId}, ${contactId}, ${courseId}::uuid) as r`);
  return row?.r ?? "none";
}

export async function studentLesson(tx: UserTx, subAccountId: string, contactId: string, lessonId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(lessonId)) return null;
  const [row] = await tx.execute<{ l: StudentLesson | null }>(sql`select app.student_lesson(${subAccountId}, ${contactId}, ${lessonId}) as l`);
  return row?.l ?? null;
}
export async function setLessonDone(tx: UserTx, subAccountId: string, contactId: string, lessonId: string, done: boolean) {
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.student_set_progress(${subAccountId}, ${contactId}, ${lessonId}, ${done}) as ok`);
  return !!row?.ok;
}

/** Saves where the student is in the lesson's video (docs/COURSES.md "Picking up where they left off"). */
export async function saveVideoPosition(tx: UserTx, subAccountId: string, contactId: string, lessonId: string, position: number, duration: number | null) {
  if (!/^[0-9a-f-]{36}$/i.test(lessonId) || !Number.isFinite(position)) return false;
  const pos = Math.max(0, Math.min(86400, Math.floor(position)));
  const dur = duration != null && Number.isFinite(duration) && duration >= 1 ? Math.min(86400, Math.round(duration)) : null;
  const [row] = await tx.execute<{ ok: boolean }>(sql`select app.student_save_video_position(${subAccountId}, ${contactId}, ${lessonId}, ${pos}, ${dur}) as ok`);
  return !!row?.ok;
}

/**
 * Records a page load in the member portal (docs/COURSES.md "Portal visits": app.student_portal_visit, run withService
 * after the signed session is checked). In its own savepoint, and a failure is only logged: it never blocks the page.
 */
export async function recordPortalVisit(tx: UserTx, subAccountId: string, contactId: string): Promise<void> {
  if (!/^[0-9a-f-]{36}$/i.test(contactId)) return;
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(sql`select app.student_portal_visit(${subAccountId}, ${contactId})`);
    });
  } catch (e) {
    console.error("portal visit", (e as Error).message);
  }
}

/** Grades a student's quiz (app.student_submit_quiz); passing completes the lesson. Null when they can't open it. */
export async function submitQuiz(tx: UserTx, subAccountId: string, contactId: string, lessonId: string, answers: Record<string, number[]>): Promise<QuizResult | null> {
  if (!/^[0-9a-f-]{36}$/i.test(lessonId)) return null;
  const clean: Record<string, number[]> = {};
  for (const [k, v] of Object.entries(answers ?? {}).slice(0, QUIZ_MAX_QUESTIONS)) {
    if (/^[a-z0-9]{1,16}$/.test(k) && Array.isArray(v)) clean[k] = v.filter((n) => Number.isInteger(n) && n >= 0 && n < QUIZ_MAX_OPTIONS).slice(0, QUIZ_MAX_OPTIONS);
  }
  try {
    const [row] = await tx.execute<{ r: QuizResult | null }>(sql`select app.student_submit_quiz(${subAccountId}, ${contactId}, ${lessonId}, ${JSON.stringify(clean)}::jsonb) as r`);
    return row?.r ?? null;
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "54000") throw new UserFacingError("That's a lot of tries for one day. Rewatch the lesson and try again tomorrow.");
    throw error;
  }
}

/**
 * Hands in the student's answer to a lesson's assignment (app.student_submit_assignment), with the files the server
 * already stored for it (assignment-files.ts); again only after the team asked for changes. Returns the new status and
 * the paths of earlier files the answer no longer has (for the caller to delete), or null when they can't open the
 * lesson or it has no assignment.
 */
export async function submitAssignment(
  tx: UserTx,
  subAccountId: string,
  contactId: string,
  lessonId: string,
  answer: string,
  files: AssignmentFile[] = [],
): Promise<{ status: AssignmentStatus; removed: string[] } | null> {
  if (!/^[0-9a-f-]{36}$/i.test(lessonId)) return null;
  const text = z.string().trim().max(ASSIGNMENT_ANSWER_MAX, "Keep your answer under 10,000 characters").parse(answer);
  if (!text && files.length === 0) throw new UserFacingError("Write your answer first");
  if (files.length > ASSIGNMENT_MAX_FILES) throw new UserFacingError("Attach up to 3 files.");
  const clean = files.map((f) => ({ path: f.path, name: f.name, size: f.size, type: f.type }));
  try {
    const [row] = await tx.execute<{ r: { status: AssignmentStatus; removed: string[] } | null }>(
      sql`select app.student_submit_assignment(${subAccountId}::uuid, ${contactId}::uuid, ${lessonId}::uuid, ${text}::text, ${JSON.stringify(clean)}::jsonb) as r`,
    );
    return row?.r ?? null;
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "55000") throw new UserFacingError("Your answer was already approved.");
    if (cause?.code === "55006") throw new UserFacingError("Your answer is waiting for review. You can change it if the team asks for changes.");
    if (cause?.code === "22023" && cause.message && cause.message !== "invalid file") throw new UserFacingError(`${cause.message}.`);
    throw error;
  }
}

export type AssignmentSubmissionRow = {
  id: string;
  lessonId: string;
  lessonTitle: string;
  contactId: string;
  name: string;
  email: string | null;
  answer: string;
  files: AssignmentFile[];
  status: AssignmentStatus;
  feedback: string | null;
  submittedAt: Date;
  reviewedAt: Date | null;
};

/** The course's assignment answers for the team, waiting ones first (RLS: the courses module). */
export async function courseAssignmentSubmissions(tx: UserTx, courseId: string): Promise<AssignmentSubmissionRow[]> {
  const rows = await tx.execute<{
    id: string;
    lesson_id: string;
    lesson_title: string;
    contact_id: string;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
    answer: string;
    files: AssignmentFile[] | null;
    status: AssignmentStatus;
    feedback: string | null;
    submitted_at: string;
    reviewed_at: string | null;
  }>(sql`
    select s.id, s.lesson_id, l.title as lesson_title, e.contact_id, c.first_name, c.last_name, c.email, c.phone,
      s.answer, s.files, s.status, s.feedback, s.submitted_at, s.reviewed_at
    from public.assignment_submissions s
    join public.course_enrollments e on e.id = s.enrollment_id
    join public.course_lessons l on l.id = s.lesson_id
    join public.contacts c on c.id = e.contact_id
    where e.course_id = ${courseId}
    order by (s.status = 'submitted') desc, s.submitted_at desc
    limit 500`);
  return rows.map((r) => ({
    id: r.id,
    lessonId: r.lesson_id,
    lessonTitle: r.lesson_title,
    contactId: r.contact_id,
    name: contactDisplayName({ firstName: r.first_name, lastName: r.last_name, email: r.email, phone: r.phone }),
    email: r.email,
    answer: r.answer,
    files: Array.isArray(r.files) ? r.files : [],
    status: r.status,
    feedback: r.feedback,
    submittedAt: new Date(r.submitted_at),
    reviewedAt: r.reviewed_at ? new Date(r.reviewed_at) : null,
  }));
}

/** The files on one answer, read by the team through RLS (the courses module); null when they can't see it. */
export async function assignmentSubmissionFiles(tx: UserTx, subAccountId: string, submissionId: string): Promise<AssignmentFile[] | null> {
  if (!/^[0-9a-f-]{36}$/i.test(submissionId)) return null;
  const [row] = await tx
    .select({ files: assignmentSubmissions.files })
    .from(assignmentSubmissions)
    .where(and(eq(assignmentSubmissions.subAccountId, subAccountId), eq(assignmentSubmissions.id, submissionId)));
  return row ? (Array.isArray(row.files) ? row.files : []) : null;
}

/**
 * The team's review of an answer: approve it (which completes the lesson) or ask for changes, with optional feedback
 * the student sees. Needs "Edit courses".
 */
export async function reviewAssignment(tx: UserTx, subAccountId: string, submissionId: string, input: { status: "approved" | "changes"; feedback?: string | null }) {
  const d = z
    .object({
      status: z.enum(["approved", "changes"]),
      feedback: z.string().trim().max(ASSIGNMENT_FEEDBACK_MAX, "Keep feedback under 5,000 characters").nullish(),
    })
    .parse(input);
  if (d.status === "changes" && !d.feedback) throw new UserFacingError("Tell the student what to change.");
  const rows = await tx
    .update(assignmentSubmissions)
    .set({ status: d.status, feedback: d.feedback || null })
    .where(and(eq(assignmentSubmissions.subAccountId, subAccountId), eq(assignmentSubmissions.id, submissionId)))
    .returning({ id: assignmentSubmissions.id })
    .catch((error: unknown) => {
      if (isPermissionDenied(error)) throw new UserFacingError("You need \"Edit courses\" to review assignments.");
      throw error;
    });
  if (!rows.length) throw new UserFacingError("You need \"Edit courses\" to review assignments.");
}

// ── Bundles ────────────────────────────────────────────────────────────────────────────

/**
 * Sets the courses a bundle includes, in order (docs/COURSES.md "Bundles"). Students with access to the bundle get
 * added courses straight away and lose removed ones (unless something else gives them access). An empty list makes it
 * a normal course again. Needs "Edit courses".
 */
export async function setBundleCourses(tx: UserTx, scope: Omit<Scope, "userId">, bundleId: string, courseIds: string[]) {
  const ids = z.array(z.uuid()).max(50, "Up to 50 courses in a bundle").parse([...new Set(courseIds)].filter((id) => id !== bundleId));
  try {
    const current = await tx.select({ courseId: courseBundleItems.courseId }).from(courseBundleItems).where(eq(courseBundleItems.bundleId, bundleId));
    const removed = current.map((c) => c.courseId).filter((id) => !ids.includes(id));
    if (removed.length) await tx.delete(courseBundleItems).where(and(eq(courseBundleItems.bundleId, bundleId), inArray(courseBundleItems.courseId, removed)));
    for (const [position, courseId] of ids.entries()) {
      await tx
        .insert(courseBundleItems)
        .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, bundleId, courseId, position })
        .onConflictDoUpdate({ target: [courseBundleItems.bundleId, courseBundleItems.courseId], set: { position } });
    }
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need \"Edit courses\" to change bundles.");
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code === "23514") throw new UserFacingError("A bundle can't include another bundle, and a course in a bundle can't be a bundle itself.");
    if (code === "23503") throw new UserFacingError("Pick courses from this account.");
    throw error;
  }
}

/** The account's published bundles and the published courses each includes: { bundleId: [courseId, …] }. Portal only. */
export async function studentBundles(tx: UserTx, subAccountId: string): Promise<Record<string, string[]>> {
  const [row] = await tx.execute<{ b: Record<string, string[]> }>(sql`select app.student_bundles(${subAccountId}) as b`);
  return row?.b ?? {};
}

/** The student's certificate code for a finished course with certificates on (issued on the spot), or null. */
export async function studentCertificate(tx: UserTx, subAccountId: string, contactId: string, courseId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(courseId)) return null;
  const [row] = await tx.execute<{ code: string | null }>(sql`select app.student_certificate(${subAccountId}, ${contactId}, ${courseId}) as code`);
  return row?.code ?? null;
}

export type PublicCertificate = {
  code: string;
  name: string;
  course_title: string;
  business_name: string;
  logo_url: string | null;
  color: string | null;
  signer: string | null;
  issued_at: string;
};

/** A certificate for its public page (app.get_certificate, signed out). Null for an unknown code or revoked access. */
export async function getCertificate(tx: UserTx, code: string): Promise<PublicCertificate | null> {
  const clean = code.replace(/[^0-9a-f]/gi, "").toUpperCase();
  if (clean.length !== 16) return null;
  const [row] = await tx.execute<{ c: PublicCertificate | null }>(sql`select app.get_certificate(${clean}) as c`);
  return row?.c ?? null;
}

/** 0123456789ABCDEF → 0123-4567-89AB-CDEF. */
export const formatCertificateCode = (code: string) => code.replace(/(.{4})(?=.)/g, "$1-");

export type QuizResultRow = { lessonId: string; lessonTitle: string; contactId: string; name: string; email: string | null; attempts: number; best: number; passed: boolean; lastAt: Date };

/** Each student's best result on each quiz in the course, for the team (RLS: the courses module). */
export async function courseQuizResults(tx: UserTx, courseId: string): Promise<QuizResultRow[]> {
  const rows = await tx.execute<{
    lesson_id: string;
    lesson_title: string;
    contact_id: string;
    first_name: string | null;
    last_name: string | null;
    email: string | null;
    phone: string | null;
    attempts: number;
    best: number;
    passed: boolean;
    last_at: string;
  }>(sql`
    select a.lesson_id, l.title as lesson_title, e.contact_id, c.first_name, c.last_name, c.email, c.phone,
      count(*)::int as attempts, max(a.score)::int as best, bool_or(a.passed) as passed, max(a.created_at) as last_at
    from public.quiz_attempts a
    join public.course_enrollments e on e.id = a.enrollment_id
    join public.course_lessons l on l.id = a.lesson_id
    join public.contacts c on c.id = e.contact_id
    where e.course_id = ${courseId}
    group by a.lesson_id, l.title, l.position, e.contact_id, c.first_name, c.last_name, c.email, c.phone
    order by max(a.created_at) desc
    limit 500`);
  return rows.map((r) => ({
    lessonId: r.lesson_id,
    lessonTitle: r.lesson_title,
    contactId: r.contact_id,
    name: contactDisplayName({ firstName: r.first_name, lastName: r.last_name, email: r.email, phone: r.phone }),
    email: r.email,
    attempts: r.attempts,
    best: r.best,
    passed: r.passed,
    lastAt: new Date(r.last_at),
  }));
}
