import { sql } from "drizzle-orm";
import { boolean, check, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, timestamp, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { contacts } from "./crm";
import { profiles, subAccounts } from "./tenancy";

const tenantColumns = {
  agencyId: uuid("agency_id").notNull(),
  subAccountId: uuid("sub_account_id").notNull(),
};
const timestamps = {
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
};

/**
 * A member portal ("community" in the app, docs/MULTI-PORTAL.md): its own address, domain, look, groups, courses and
 * members. A client account can have several (for example India and US, or VIP and General). Each account's first
 * portal has the account's own id, so /learn/<account id>, its sign-in links and sessions are that portal's.
 */
export const portals = pgTable(
  "portals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    /** The team's name for it (the Communities list); the portal shows portal_settings.portal_name. */
    name: text("name").notNull(),
    /** archived: its address and sign-in are closed; its content stays and it can be restored. */
    status: text("status").notNull().default("active"),
    position: integer("position").notNull().default(0),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "portals_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("portals_id_sub_account_key").on(t.id, t.subAccountId),
    check("portals_name_check", sql`length(btrim(${t.name})) between 1 and 80`),
    check("portals_status_check", sql`${t.status} in ('active', 'archived')`),
    index("portals_sub_account_idx").on(t.subAccountId),
  ],
);

/**
 * A row's portal: NOT NULL in the database, filled with the account's first portal (whose id is the account's) by the
 * portal_default trigger when an insert leaves it out, so code written before portals keeps working.
 */
const portalColumn = () => uuid("portal_id").notNull().default(sql`null`);

/** A file a student attached to an assignment answer (docs/COURSES.md "Assignments"). */
export type AssignmentFile = { path: string; name: string; size: number; type: string };

/** A course (videos are embedded from the client's own YouTube / Vimeo / Bunny / Loom / Drive). */
export const courses = pgTable(
  "courses",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    title: text("title").notNull(),
    description: text("description"),
    coverImageUrl: text("cover_image_url"),
    status: text("status").notNull().default("draft"),
    /** Students who complete every lesson get a certificate (course_certificates). */
    certificateEnabled: boolean("certificate_enabled").notNull().default(false),
    /** Printed under the signature line, e.g. "Dr. Nivetha, Founder". */
    certificateSigner: text("certificate_signer"),
    /** Students can comment under lessons (lesson_comments). */
    commentsEnabled: boolean("comments_enabled").notNull().default(true),
    /** Lessons in order: a lesson opens once every lesson before it is complete (app.student_lesson_open). */
    lessonsInOrder: boolean("lessons_in_order").notNull().default(false),
    /** Email members when a module opens for them by drip (docs/COURSES.md "When a module opens"). */
    unlockEmails: boolean("unlock_emails").notNull().default(true),
    /** Members open the course themselves once they reach this community level (2-9; docs/COURSES.md "Unlock at a level"). */
    unlockLevel: integer("unlock_level"),
    /**
     * Lesson completion with a video (docs/COURSES.md "Completing with the video"): 'manual' (students mark it), 'auto'
     * (done when the video ends) or 'required' (Mark as complete shows once the video has ended).
     */
    videoCompletion: text("video_completion").notNull().default("manual"),
    /**
     * A video lesson counts as complete once this share of it has been watched (50-100; null: off), from the watch
     * coverage in lesson_watch_stats, so skipping ahead doesn't count (docs/COURSES.md "Watch time").
     */
    completeAtPercent: integer("complete_at_percent"),
    /** The portal it belongs to (docs/MULTI-PORTAL.md); its group and members are that portal's. */
    portalId: portalColumn(),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "courses_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("courses_id_sub_account_key").on(t.id, t.subAccountId),
    check("courses_status_check", sql`${t.status} in ('draft', 'published')`),
    check("courses_unlock_level_check", sql`${t.unlockLevel} is null or ${t.unlockLevel} between 2 and 20`),
    check("courses_video_completion_check", sql`${t.videoCompletion} in ('manual', 'auto', 'required')`),
    check("courses_complete_at_percent_check", sql`${t.completeAtPercent} is null or ${t.completeAtPercent} between 50 and 100`),
    index("courses_sub_account_idx").on(t.subAccountId),
    foreignKey({ name: "courses_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    index("courses_portal_idx").on(t.portalId),
  ],
);

export const courseModules = pgTable(
  "course_modules",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    courseId: uuid("course_id").notNull(),
    title: text("title").notNull(),
    position: integer("position").notNull().default(0),
    /** Unlocks this many days after the student enrolls (0 = straight away). */
    dripDays: integer("drip_days").notNull().default(0),
    /** Opens on this date instead (midnight in the account's time zone), whenever the student enrolled. */
    dripOn: date("drip_on"),
    /** Optional image shown as the module's header in the portal (docs/COURSES.md "Module images"); 1280×720. */
    thumbnailUrl: text("thumbnail_url"),
    ...timestamps,
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("course_modules_sub_account_idx").on(t.subAccountId),
    foreignKey({ name: "course_modules_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "course_modules_course_fk", columns: [t.courseId, t.subAccountId], foreignColumns: [courses.id, courses.subAccountId] }).onDelete("cascade"),
    unique("course_modules_id_course_key").on(t.id, t.courseId),
    check("course_modules_drip_check", sql`${t.dripDays} between 0 and 3650`),
    check("course_modules_thumbnail_check", sql`${t.thumbnailUrl} is null or (${t.thumbnailUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.thumbnailUrl}) <= 1000)`),
    index("course_modules_course_idx").on(t.courseId, t.position),
  ],
);

export const courseLessons = pgTable(
  "course_lessons",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    courseId: uuid("course_id").notNull(),
    moduleId: uuid("module_id").notNull(),
    title: text("title").notNull(),
    position: integer("position").notNull().default(0),
    videoUrl: text("video_url"),
    /** Optional image shown with the lesson in the portal's lesson lists (docs/COURSES.md "Lesson thumbnails"). */
    thumbnailUrl: text("thumbnail_url"),
    body: text("body"),
    /**
     * Downloads and pictures: [{ name, url }] web links, or [{ name, file_id }] files in the account's Library, kept by
     * id (docs/COURSES.md "Library files as downloads"; served only through app.student_lesson_files).
     */
    attachments: jsonb("attachments").$type<({ name: string; url: string } | { name: string; file_id: string })[]>().notNull().default([]),
    /** A quiz at the end of the lesson (packages/core/src/course-quiz.ts); null = none. Correct answers never reach students. */
    quiz: jsonb("quiz").$type<Record<string, unknown>>(),
    /** Anyone signed in to the portal can open it from the locked course page, before buying (docs/COURSES.md "Free preview"). */
    freePreview: boolean("free_preview").notNull().default(false),
    /** A written assignment students hand in for the team to review (packages/core/src/course-assignment.ts); null = none. */
    assignment: jsonb("assignment").$type<Record<string, unknown>>(),
    /** Opens only for members who earned an 'unlock_lesson' points reward for it (community_member_rewards). */
    rewardLocked: boolean("reward_locked").notNull().default(false),
    ...timestamps,
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("course_lessons_sub_account_idx").on(t.subAccountId),
    foreignKey({ name: "course_lessons_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "course_lessons_module_fk", columns: [t.moduleId, t.courseId], foreignColumns: [courseModules.id, courseModules.courseId] }).onDelete("cascade"),
    unique("course_lessons_id_sub_account_key").on(t.id, t.subAccountId),
    check("course_lessons_thumbnail_check", sql`${t.thumbnailUrl} is null or (${t.thumbnailUrl} ~ '^https://[^[:space:]"<>]+$' and length(${t.thumbnailUrl}) <= 1000)`),
    index("course_lessons_module_idx").on(t.moduleId, t.position),
    // Lesson counts on the Courses list.
    index("course_lessons_course_idx").on(t.courseId),
  ],
);

/** A contact's access to a course. */
export const courseEnrollments = pgTable(
  "course_enrollments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    courseId: uuid("course_id").notNull(),
    contactId: uuid("contact_id").notNull(),
    status: text("status").notNull().default("active"),
    /** manual, payment, automation */
    source: text("source").notNull().default("manual"),
    /** Revoked because a payment of this subscription failed; given back when it's paid (docs/PAYMENTS.md "When a recurring payment fails"). */
    pausedSubscriptionId: uuid("paused_subscription_id"),
    enrolledAt: timestamp("enrolled_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    ...timestamps,
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("course_enrollments_sub_account_idx").on(t.subAccountId),
    foreignKey({ name: "course_enrollments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "course_enrollments_course_fk", columns: [t.courseId, t.subAccountId], foreignColumns: [courses.id, courses.subAccountId] }).onDelete("cascade"),
    unique("course_enrollments_contact_key").on(t.courseId, t.contactId),
    check("course_enrollments_status_check", sql`${t.status} in ('active', 'revoked')`),
    index("course_enrollments_contact_idx").on(t.contactId),
  ],
);

/** Lessons a student has completed. Written only by the student portal (server functions). */
export const lessonProgress = pgTable(
  "lesson_progress",
  {
    ...tenantColumns,
    enrollmentId: uuid("enrollment_id")
      .notNull()
      .references(() => courseEnrollments.id, { onDelete: "cascade" }),
    lessonId: uuid("lesson_id")
      .notNull()
      .references(() => courseLessons.id, { onDelete: "cascade" }),
    completedAt: timestamp("completed_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    // Foreign keys no other index starts with (migration 1506).
    index("lesson_progress_lesson_idx").on(t.lessonId),
    index("lesson_progress_sub_account_idx").on(t.subAccountId),
    primaryKey({ columns: [t.enrollmentId, t.lessonId] }),
    foreignKey({ name: "lesson_progress_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
  ],
);

/**
 * Where a student is in a lesson's video, so it picks up there next time (docs/COURSES.md "Picking up where they
 * left off"). Written only by the student portal (app.student_save_video_position); the team can read it.
 */
export const lessonVideoPositions = pgTable(
  "lesson_video_positions",
  {
    ...tenantColumns,
    enrollmentId: uuid("enrollment_id")
      .notNull()
      .references(() => courseEnrollments.id, { onDelete: "cascade" }),
    lessonId: uuid("lesson_id")
      .notNull()
      .references(() => courseLessons.id, { onDelete: "cascade" }),
    positionSeconds: integer("position_seconds").notNull(),
    durationSeconds: integer("duration_seconds"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.enrollmentId, t.lessonId] }),
    foreignKey({ name: "lesson_video_positions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("lesson_video_positions_position_check", sql`${t.positionSeconds} between 0 and 86400`),
    check("lesson_video_positions_duration_check", sql`${t.durationSeconds} is null or ${t.durationSeconds} between 1 and 86400`),
  ],
);

/**
 * How much of a lesson's video a student has watched (docs/COURSES.md "Watch time"), per enrollment and lesson. Written
 * only by the student portal (app.student_save_video_position) from its position saves: `seconds_watched` grows by the
 * time between saves at most, and `coverage` marks which hundredths of the video were played (100 characters, 0 or 1),
 * so skipping ahead adds nothing. Read by the team with Courses.
 */
export const lessonWatchStats = pgTable(
  "lesson_watch_stats",
  {
    ...tenantColumns,
    enrollmentId: uuid("enrollment_id")
      .notNull()
      .references(() => courseEnrollments.id, { onDelete: "cascade" }),
    lessonId: uuid("lesson_id")
      .notNull()
      .references(() => courseLessons.id, { onDelete: "cascade" }),
    secondsWatched: integer("seconds_watched").notNull().default(0),
    maxPosition: integer("max_position").notNull().default(0),
    lastPosition: integer("last_position").notNull().default(0),
    durationSeconds: integer("duration_seconds"),
    coverage: text("coverage").notNull().default(sql`repeat('0', 100)`),
    /** Watched share (0-100), kept with coverage for sorting and reports. */
    percentWatched: integer("percent_watched").notNull().default(0),
    sessions: integer("sessions").notNull().default(1),
    firstWatchedAt: timestamp("first_watched_at", { withTimezone: true }).notNull().defaultNow(),
    lastWatchedAt: timestamp("last_watched_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.enrollmentId, t.lessonId] }),
    foreignKey({ name: "lesson_watch_stats_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("lesson_watch_stats_coverage_check", sql`${t.coverage} ~ '^[01]{100}$'`),
    check("lesson_watch_stats_numbers_check", sql`${t.secondsWatched} >= 0 and ${t.maxPosition} between 0 and 86400 and ${t.lastPosition} between 0 and 86400 and ${t.percentWatched} between 0 and 100 and ${t.sessions} >= 1`),
    check("lesson_watch_stats_duration_check", sql`${t.durationSeconds} is null or ${t.durationSeconds} between 1 and 86400`),
    index("lesson_watch_stats_lesson_idx").on(t.lessonId),
    index("lesson_watch_stats_sub_account_idx").on(t.subAccountId),
  ],
);

/**
 * A member's days in the portal (docs/COURSES.md "Portal visits"): one row per contact and day (the account's time
 * zone), with the first and last page load and how many pages. Written only by the portal (app.student_portal_visit);
 * team members' own portal identities and previews are left out. Read by the team with Courses or Community.
 */
export const portalVisits = pgTable(
  "portal_visits",
  {
    ...tenantColumns,
    contactId: uuid("contact_id")
      .notNull()
      .references(() => contacts.id, { onDelete: "cascade" }),
    day: date("day").notNull(),
    firstAt: timestamp("first_at", { withTimezone: true }).notNull().defaultNow(),
    lastAt: timestamp("last_at", { withTimezone: true }).notNull().defaultNow(),
    pageViews: integer("page_views").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.contactId, t.day] }),
    foreignKey({ name: "portal_visits_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("portal_visits_page_views_check", sql`${t.pageViews} >= 1`),
    index("portal_visits_sub_account_day_idx").on(t.subAccountId, t.day),
  ],
);

/**
 * The portal's public About page (docs/COURSES.md "About page"): visits by signed-out visitors and the joins and join
 * requests from it, one row per account and day on the account's clock. Written only by the portal's server functions.
 */
export const portalAboutStats = pgTable(
  "portal_about_stats",
  {
    ...tenantColumns,
    day: date("day").notNull(),
    visits: integer("visits").notNull().default(0),
    joins: integer("joins").notNull().default(0),
    requests: integer("requests").notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.subAccountId, t.day] }),
    foreignKey({ name: "portal_about_stats_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("portal_about_stats_counts_check", sql`${t.visits} >= 0 and ${t.joins} >= 0 and ${t.requests} >= 0`),
  ],
);

/** A student's quiz submissions, graded by the server (app.student_submit_quiz). Read-only for the team. */
export const quizAttempts = pgTable(
  "quiz_attempts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    enrollmentId: uuid("enrollment_id")
      .notNull()
      .references(() => courseEnrollments.id, { onDelete: "cascade" }),
    lessonId: uuid("lesson_id")
      .notNull()
      .references(() => courseLessons.id, { onDelete: "cascade" }),
    /** Percent of questions right. */
    score: integer("score").notNull(),
    passed: boolean("passed").notNull(),
    /** { [questionId]: chosen option indexes } */
    answers: jsonb("answers").$type<Record<string, number[]>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "quiz_attempts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check("quiz_attempts_score_check", sql`${t.score} between 0 and 100`),
    index("quiz_attempts_enrollment_idx").on(t.enrollmentId, t.lessonId, t.createdAt),
    index("quiz_attempts_lesson_idx").on(t.lessonId),
  ],
);

/**
 * A student's answer to a lesson's assignment (docs/COURSES.md "Assignments"): one per student and lesson, handed in
 * again after "Needs changes". Written by the portal's server function; the team changes only the review (status and
 * feedback) with "Edit courses".
 */
export const assignmentSubmissions = pgTable(
  "assignment_submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    enrollmentId: uuid("enrollment_id")
      .notNull()
      .references(() => courseEnrollments.id, { onDelete: "cascade" }),
    lessonId: uuid("lesson_id")
      .notNull()
      .references(() => courseLessons.id, { onDelete: "cascade" }),
    /** Can be empty when files are attached (docs/COURSES.md "Assignments"). */
    answer: text("answer").notNull(),
    /**
     * Files the student attached, when the lesson allows it: up to 3 of `{ path, name, size, type }`, stored in the
     * private `assignment-files` bucket under `<account>/<contact>/` (1009).
     */
    files: jsonb("files").$type<AssignmentFile[]>().notNull().default([]),
    /** submitted (waiting for review), approved, changes (needs changes) */
    status: text("status").notNull().default("submitted"),
    feedback: text("feedback"),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    reviewedBy: uuid("reviewed_by").references(() => profiles.id, { onDelete: "set null" }),
    ...timestamps,
  },
  (t) => [
    foreignKey({ name: "assignment_submissions_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("assignment_submissions_key").on(t.enrollmentId, t.lessonId),
    check("assignment_submissions_status_check", sql`${t.status} in ('submitted', 'approved', 'changes')`),
    check("assignment_submissions_answer_check", sql`char_length(${t.answer}) <= 10000`),
    check("assignment_submissions_files_check", sql`jsonb_typeof(${t.files}) = 'array' and jsonb_array_length(${t.files}) <= 3`),
    check("assignment_submissions_feedback_check", sql`char_length(${t.feedback}) <= 5000`),
    index("assignment_submissions_lesson_idx").on(t.lessonId, t.status),
  ],
);

/**
 * A certificate of completion, issued by the database when an active student has completed every lesson of a course
 * with certificates on (app.issue_course_certificate). Anyone with the code can check it at /certificate/<code>.
 */
export const courseCertificates = pgTable(
  "course_certificates",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    courseId: uuid("course_id").notNull(),
    enrollmentId: uuid("enrollment_id")
      .notNull()
      .references(() => courseEnrollments.id, { onDelete: "cascade" }),
    /** 16 upper-case hex characters, shown as XXXX-XXXX-XXXX-XXXX. */
    code: text("code").notNull(),
    issuedAt: timestamp("issued_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "course_certificates_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "course_certificates_course_fk", columns: [t.courseId, t.subAccountId], foreignColumns: [courses.id, courses.subAccountId] }).onDelete("cascade"),
    unique("course_certificates_enrollment_key").on(t.enrollmentId),
    unique("course_certificates_code_key").on(t.code),
    check("course_certificates_code_check", sql`${t.code} ~ '^[0-9A-F]{16}$'`),
    index("course_certificates_course_idx").on(t.courseId),
  ],
);

/**
 * Comments under a lesson: students write through the portal (app.student_add_lesson_comment), the team replies and
 * moderates in the app. One level of replies (parent_id is a top-level comment on the same lesson).
 */
export const lessonComments = pgTable(
  "lesson_comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    lessonId: uuid("lesson_id").notNull(),
    parentId: uuid("parent_id"),
    /** A student (contact) or a team member (user); a removed team member's comments stay, shown as "Team". */
    authorContactId: uuid("author_contact_id"),
    authorUserId: uuid("author_user_id").references(() => profiles.id, { onDelete: "set null" }),
    body: text("body").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "lesson_comments_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "lesson_comments_lesson_fk", columns: [t.lessonId, t.subAccountId], foreignColumns: [courseLessons.id, courseLessons.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "lesson_comments_contact_fk", columns: [t.authorContactId, t.subAccountId], foreignColumns: [contacts.id, contacts.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "lesson_comments_parent_fk", columns: [t.parentId], foreignColumns: [t.id] }).onDelete("cascade"),
    check("lesson_comments_author_check", sql`${t.authorContactId} is null or ${t.authorUserId} is null`),
    check("lesson_comments_body_check", sql`char_length(${t.body}) between 1 and 2000`),
    index("lesson_comments_lesson_idx").on(t.lessonId, t.createdAt),
    index("lesson_comments_parent_idx").on(t.parentId),
    index("lesson_comments_sub_account_idx").on(t.subAccountId, t.createdAt),
  ],
);

/**
 * Bundles (docs/COURSES.md "Bundles"): a course whose access also opens other courses. Any active enrolment in the
 * bundle (payment, automation, manual) grants each included course (source "bundle"); losing it takes them away
 * unless another bundle or a separate purchase still gives access. No bundles inside bundles.
 */
export const courseBundleItems = pgTable(
  "course_bundle_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    bundleId: uuid("bundle_id").notNull(),
    courseId: uuid("course_id").notNull(),
    position: integer("position").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("course_bundle_items_key").on(t.bundleId, t.courseId),
    foreignKey({ name: "course_bundle_items_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    foreignKey({ name: "course_bundle_items_bundle_fk", columns: [t.bundleId, t.subAccountId], foreignColumns: [courses.id, courses.subAccountId] }).onDelete("cascade"),
    foreignKey({ name: "course_bundle_items_course_fk", columns: [t.courseId, t.subAccountId], foreignColumns: [courses.id, courses.subAccountId] }).onDelete("cascade"),
    check("course_bundle_items_self_check", sql`${t.bundleId} <> ${t.courseId}`),
    index("course_bundle_items_course_idx").on(t.courseId),
  ],
);

/** An https image link (null or https, no spaces or quotes, at most 1,000 characters), as on other image columns. */
const httpsImage = (col: unknown) => sql`${col} is null or (${col} ~ '^https://[^[:space:]"<>]+$' and length(${col}) <= 1000)`;
/** Fonts the portal can use (Google Fonts, loaded like page fonts); null is the app's own. */
export const PORTAL_FONTS = ["Inter", "Poppins", "Montserrat", "Lato", "Open Sans", "Roboto", "Nunito", "DM Sans", "Playfair Display", "Merriweather"] as const;

/**
 * A member portal's look (docs/COURSES.md "Portal branding", Courses & Community Phase 3): one row per portal.
 * Every field is optional and falls back to the brand kit, then the agency (app.portal_look). Read with Courses or
 * Community, written by account admins.
 */
export const portalSettings = pgTable(
  "portal_settings",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ...tenantColumns,
    /** The portal this look is for (docs/MULTI-PORTAL.md): one row per portal. */
    portalId: portalColumn(),
    portalName: text("portal_name"),
    tagline: text("tagline"),
    logoUrl: text("logo_url"),
    logoDarkUrl: text("logo_dark_url"),
    /** Square: the app icon and favicon. */
    iconUrl: text("icon_url"),
    /** 1600×500 header banner. */
    coverUrl: text("cover_url"),
    /** 1680×600 on the Community tab. */
    welcomeBannerUrl: text("welcome_banner_url"),
    loginBackgroundUrl: text("login_background_url"),
    /** 1200×630 link previews. */
    ogImageUrl: text("og_image_url"),
    brandColor: text("brand_color"),
    accentColor: text("accent_color"),
    defaultTheme: text("default_theme").notNull().default("light"),
    font: text("font"),
    memberAlias: text("member_alias"),
    teamAlias: text("team_alias"),
    welcomeMessage: text("welcome_message"),
    /** Signed-out visitors to the portal see the About page (docs/COURSES.md "About page") instead of only signing in. */
    aboutPage: boolean("about_page").notNull().default(false),
    /** The About page's text (plain, up to 4,000 characters), under the name and tagline. */
    aboutText: text("about_text"),
    /**
     * Onboarding (docs/COURSES.md "Onboarding"): a welcome pop-up each member sees once, community guidelines they accept
     * once (and again when the text changes: guidelines_updated_at, set by a trigger) and a first-week checklist.
     */
    welcomePopup: boolean("welcome_popup").notNull().default(false),
    welcomeTitle: text("welcome_title"),
    welcomeText: text("welcome_text"),
    guidelines: text("guidelines"),
    guidelinesUpdatedAt: timestamp("guidelines_updated_at", { withTimezone: true }),
    checklist: boolean("checklist").notNull().default(false),
    /**
     * The portal's address without its own domain (docs/COURSES.md "Portal address"): <app address>/learn/<slug> instead of
     * the account's id. Unique across all accounts; 3–32 lowercase letters, numbers and hyphens, so never an id.
     */
    slug: text("slug"),
    /**
     * The portal's one custom theme (docs/PORTAL-THEME.md): preset, colours, background, radius and font, checked by
     * core's parsePortalTheme. Null: drawn from brand_color, accent_color, default_theme and font as before.
     */
    theme: jsonb("theme"),
    /** Extra tabs in the portal's top bar (docs/PORTAL-THEME.md "Menu tabs"): [{ label, icon, url }]. */
    menuTabs: jsonb("menu_tabs").notNull().default(sql`'[]'::jsonb`),
    /** The card pinned at the bottom of the portal's left sidebar (docs/COMMUNITY.md "Sidebar"); null: none. */
    sidebarPromo: jsonb("sidebar_promo"),
    ...timestamps,
  },
  (t) => [
    unique("portal_settings_portal_key").on(t.portalId),
    check("portal_settings_theme_shape_check", sql`${t.theme} is null or jsonb_typeof(${t.theme}) = 'object'`),
    check("portal_settings_menu_tabs_check", sql`jsonb_typeof(${t.menuTabs}) = 'array' and jsonb_array_length(${t.menuTabs}) <= 12`),
    check("portal_settings_sidebar_promo_check", sql`${t.sidebarPromo} is null or jsonb_typeof(${t.sidebarPromo}) = 'object'`),
    foreignKey({ name: "portal_settings_portal_fk", columns: [t.portalId, t.subAccountId], foreignColumns: [portals.id, portals.subAccountId] }).onDelete("cascade"),
    uniqueIndex("portal_settings_slug_key").on(t.slug),
    check("portal_settings_slug_check", sql`${t.slug} is null or ${t.slug} ~ '^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$'`),
    foreignKey({ name: "portal_settings_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    check(
      "portal_settings_images_check",
      sql`(${httpsImage(t.logoUrl)}) and (${httpsImage(t.logoDarkUrl)}) and (${httpsImage(t.iconUrl)}) and (${httpsImage(t.coverUrl)}) and (${httpsImage(t.welcomeBannerUrl)}) and (${httpsImage(t.loginBackgroundUrl)}) and (${httpsImage(t.ogImageUrl)})`,
    ),
    check("portal_settings_colors_check", sql`(${t.brandColor} is null or ${t.brandColor} ~ '^#[0-9a-f]{6}$') and (${t.accentColor} is null or ${t.accentColor} ~ '^#[0-9a-f]{6}$')`),
    check("portal_settings_theme_check", sql`${t.defaultTheme} in ('light', 'dark', 'system')`),
    check("portal_settings_font_check", sql`${t.font} is null or ${t.font} in ('Inter', 'Poppins', 'Montserrat', 'Lato', 'Open Sans', 'Roboto', 'Nunito', 'DM Sans', 'Playfair Display', 'Merriweather')`),
    check(
      "portal_settings_text_check",
      sql`coalesce(length(${t.portalName}), 0) <= 80 and coalesce(length(${t.tagline}), 0) <= 160 and coalesce(length(${t.memberAlias}), 0) <= 40 and coalesce(length(${t.teamAlias}), 0) <= 40 and coalesce(length(${t.welcomeMessage}), 0) <= 2000 and coalesce(length(${t.aboutText}), 0) <= 4000 and coalesce(length(${t.welcomeTitle}), 0) <= 120 and coalesce(length(${t.welcomeText}), 0) <= 2000 and coalesce(length(${t.guidelines}), 0) <= 4000`,
    ),
  ],
);

/**
 * "A new module is open" emails sent to members (docs/COURSES.md "When a module opens"), one row per enrollment and
 * module, so nobody gets the same email twice. Written only by the jobs runner (app.module_unlock_mark).
 */
export const moduleUnlockNotices = pgTable(
  "module_unlock_notices",
  {
    ...tenantColumns,
    enrollmentId: uuid("enrollment_id")
      .notNull()
      .references(() => courseEnrollments.id, { onDelete: "cascade" }),
    moduleId: uuid("module_id")
      .notNull()
      .references(() => courseModules.id, { onDelete: "cascade" }),
    sentAt: timestamp("sent_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.enrollmentId, t.moduleId] }),
    foreignKey({ name: "module_unlock_notices_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    index("module_unlock_notices_sub_account_idx").on(t.subAccountId),
  ],
);
