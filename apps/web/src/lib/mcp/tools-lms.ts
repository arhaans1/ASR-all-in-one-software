import "server-only";
import {
  duplicateCourse,
  deleteCourse,
  deleteModule,
  deleteLesson,
  moveItem,
  duplicateLesson,
  importLesson,
  reorderCourse,
  setBundleCourses,
  setEnrollmentStatus,
  listStudents,
  addLesson,
  addModule,
  createCommunity,
  createCourse,
  createCourseGroup,
  courseAssignmentSubmissions,
  courseProgress,
  courseQuizResults,
  courseWatchReport,
  COMPLETION_BANDS,
  deleteLessonComment,
  listPortalMembers,
  MEMBER_SORTS,
  memberLearning,
  teamLessonProgress,
  teamResetCourse,
  getCommunity,
  getCourse,
  linkGroupToCourse,
  listCommunities,
  listCourseComments,
  listCourses,
  replyToLessonComment,
  reviewAssignment,
  saveChannel,
  updateCommunity,
  updateCourse,
  updateLesson,
  updateModule,
  libraryMediaUrl,
  portalUrl,
  UserFacingError,
  attachmentFileIds,
  describeLessonDownloads,
  lessonFileInfo,
} from "@asr/core";
import { isImageLink, isLibraryAttachment, type LessonAttachment } from "@asr/core/lesson-images";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { portalArg, usePortal } from "./tools-portals";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const lessonShape = z.object({
  title: z.string().trim().min(1).max(200),
  video_url: z.string().max(1000).optional().describe("https link: YouTube, Vimeo, Loom, Wistia, Bunny, Google Drive or a video file"),
  thumbnail_url: z.string().max(1000).optional().describe("Optional lesson thumbnail shown in the portal's lesson list (1280×720): an https image link (upload_media, or pick_library_media's url); for a YouTube lesson its own thumbnail is https://img.youtube.com/vi/<video id>/hqdefault.jpg; \"\" removes it"),
  body: z.string().max(20_000).optional().describe("The lesson text (plain text; line breaks are kept)"),
  attachments: z
    .array(
      z.object({
        name: z.string().max(120).optional().describe("The label members see. Required for a url; for a Library file leave it out to show the file's own name (kept up to date if it's renamed)"),
        url: z.string().max(1000).optional().describe("An https link (pass url or library_file_id, not both)"),
        library_file_id: z.uuid().optional().describe("A file in this client account's Library (documents, images, audio, archives; not videos, which go in the lesson's video): its id from list_library (search: \"pdf\", or by name) or upload_library_file"),
      }),
    )
    .max(20)
    .optional()
    .describe("Downloads, replacing the lesson's: web links (url) and/or Library files (library_file_id). A Library file is kept by its id (never an expiring link): members download it from the lesson only while they can open the lesson, with a fresh link each time, and it keeps working when the file is renamed or moved in the Library. Only this client account's own Library files are accepted. get_course shows each lesson's downloads, with status \"deleted\" for a file since deleted from the Library."),
  images: z.array(z.string().max(1000)).max(10).optional().describe("Image links (https, e.g. from upload_media) shown in the lesson under the text"),
  quiz: z
    .object({
      questions: z.array(z.object({ prompt: z.string(), options: z.array(z.string()).min(2).max(8), correct: z.array(z.number().int().min(0)).min(1) })).min(1).max(30),
      pass_percent: z.number().int().min(0).max(100).optional(),
      required: z.boolean().optional().describe("Completing the lesson needs a pass"),
    })
    .nullable()
    .optional()
    .describe("null removes the quiz"),
  assignment: z
    .object({
      prompt: z.string().min(1).max(2000).describe("What students should write"),
      required: z.boolean().optional().describe("Completing the lesson needs the team to approve the answer"),
      files: z.boolean().optional().describe("Students can attach up to 3 files (PDF, Word, Excel, PowerPoint or photos, 10 MB each) with their answer"),
    })
    .nullable()
    .optional()
    .describe("An assignment the team reviews in the course's Assignments tab (a written answer, optionally with files); null removes it"),
  free_preview: z.boolean().optional().describe("Free preview: anyone signed in to the portal can watch this lesson before buying the course"),
});
const moduleShape = z.object({
  title: z.string().trim().min(1).max(200),
  drip_days: z.number().int().min(0).max(3650).optional().describe("Days after enrolling before this module opens (0 = straight away)"),
  drip_on: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional()
    .describe("YYYY-MM-DD: the module opens on this date (midnight in the account's time zone) instead of after drip_days; null goes back to drip_days"),
  thumbnail_url: z.string().max(1000).optional().describe("Optional module image, shown as the module's header in the portal (1280×720): an https image link; \"\" removes it"),
  lessons: z.array(lessonShape).max(100).optional(),
});
const courseShape = {
  description: z.string().max(3000).optional(),
  cover_image_url: z.string().max(1000).optional().describe("https image link, e.g. from upload_media"),
  status: z.enum(["draft", "published"]).optional().describe("published shows it in the student portal"),
  certificate_enabled: z.boolean().optional(),
  certificate_signer: z.string().max(120).optional(),
  comments_enabled: z.boolean().optional(),
  lessons_in_order: z.boolean().optional().describe("Each lesson opens once the ones before it are complete"),
  unlock_emails: z.boolean().optional().describe("Email members when a module opens for them by drip (on by default); they also see it under the portal's bell"),
  video_completion: z.enum(["manual", "auto", "required"]).optional().describe("Lessons with a YouTube video or video file: manual (students mark them), auto (complete when the video ends) or required (Mark as complete shows once it ends)"),
  unlock_level: z.number().int().min(2).max(20).nullable().optional().describe("Members open the course themselves, free, once they reach this community level (2-20); null turns it off"),
  complete_at_percent: z.number().int().min(50).max(100).nullable().optional().describe("A video lesson counts as complete once members have watched this share of it (50-100; 90 suggested); skipping ahead doesn't count. null turns it off"),
  modules: z.array(moduleShape).max(50).optional().describe("Modules and lessons in order. Matched by title: missing ones are added, existing ones updated; nothing is deleted."),
  group: z.boolean().optional().describe("true: give the course its own discussion group (its students join it)"),
};
type CourseArgs = { title?: string } & { [K in keyof typeof courseShape]?: z.infer<(typeof courseShape)[K]> };
type Lesson = z.infer<typeof lessonShape>;

/** A tool's downloads as the lesson keeps them: a web link, or a Library file by id. */
function toAttachments(list: NonNullable<z.infer<typeof lessonShape>["attachments"]>): LessonAttachment[] {
  return list.map((a, i) => {
    if (a.url !== undefined && a.library_file_id) throw new UserFacingError(`Download ${i + 1}: pass url or library_file_id, not both.`);
    if (a.library_file_id) return { name: (a.name ?? "").trim(), file_id: a.library_file_id };
    if (!a.url) throw new UserFacingError(`Download ${i + 1}: pass a url (https link) or a library_file_id.`);
    if (!a.name?.trim()) throw new UserFacingError(`Download ${i + 1}: name the link (name).`);
    return { name: a.name, url: a.url };
  });
}
const attachmentKey = (a: LessonAttachment) => (isLibraryAttachment(a) ? `f:${a.file_id.toLowerCase()}` : `u:${a.url}`);

/**
 * Courses and communities as tools: one call builds a course with its modules, lessons, drip and
 * status, or a community with its channels. Admin-only like the app (courses_write and the community
 * policies are can_manage_sub_account); runs as the person, so RLS applies and the audit trigger logs it.
 */
export function lmsTools(tool: ToolFn, ctx: McpCtx) {
  async function admin(subAccountId: string | undefined, module: "courses" | "community") {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, module, { admin: module === "courses" ? "Only admins can change courses." : "Only admins can change the community settings." });
    return a;
  }
  type Access = Awaited<ReturnType<typeof admin>>;

  async function courseOut(tx: UserTx, sub: string, courseId: string) {
    const c = await getCourse(tx, sub, courseId);
    if (!c) throw new UserFacingError("No course with that id in this client account.");
    // Portal links at the course's own portal's address, like the emails (docs/COURSES.md "Portal address", docs/MULTI-PORTAL.md).
    const portal = await portalUrl(tx, c.portalId, ctx.origin);
    return {
      id: c.id,
      title: c.title,
      portalId: c.portalId,
      status: c.status,
      coverImageUrl: c.coverImageUrl,
      adminUrl: `${ctx.origin}/s/${sub}/learning/courses/${c.id}`,
      portalUrl: `${portal}/c/${c.id}`,
      group: c.group ? { ...c.group, adminUrl: `${ctx.origin}/s/${sub}/learning/community/${c.group.id}`, portalUrl: `${portal}/community/${c.group.id}` } : null,
      modules: c.modules.map((m) => ({ id: m.id, title: m.title, dripDays: m.dripDays, dripOn: m.dripOn, thumbnailUrl: m.thumbnailUrl, lessons: m.lessons.map((l) => ({ id: l.id, title: l.title, videoUrl: l.videoUrl, thumbnailUrl: l.thumbnailUrl, hasQuiz: !!l.quiz, hasAssignment: !!l.assignment, freePreview: l.freePreview })) })),
    };
  }

  async function saveLesson(tx: UserTx, sub: string, stored: { id: string; title: string; videoUrl: string | null; body: string | null; attachments: LessonAttachment[] }, l: Lesson) {
    const changed = l.video_url !== undefined || l.thumbnail_url !== undefined || l.body !== undefined || l.attachments !== undefined || l.images !== undefined || l.quiz !== undefined || l.assignment !== undefined || l.free_preview !== undefined || l.title !== stored.title;
    if (!changed) return;
    // Image links are kept as attachments (the portal shows them as pictures); passing images replaces only those.
    const files = l.attachments ? toAttachments(l.attachments) : stored.attachments.filter((a) => !isImageLink(a));
    const images: LessonAttachment[] = l.images ? l.images.map((url, i) => ({ name: `Image ${i + 1}`, url })) : stored.attachments.filter(isImageLink);
    const attachments = [...files, ...images].filter((f, i, all) => all.findIndex((x) => attachmentKey(x) === attachmentKey(f)) === i);
    await updateLesson(tx, sub, stored.id, {
      title: l.title,
      videoUrl: l.video_url ?? stored.videoUrl ?? "",
      ...(l.thumbnail_url !== undefined ? { thumbnailUrl: l.thumbnail_url } : {}),
      body: l.body ?? stored.body ?? "",
      attachments,
      ...(l.quiz === undefined
        ? {}
        : {
            quiz: l.quiz && {
              questions: l.quiz.questions.map((q, i) => ({ id: `q${i + 1}`, prompt: q.prompt, options: q.options, correct: q.correct })),
              passPercent: l.quiz.pass_percent ?? 70,
              required: l.quiz.required ?? false,
            },
          }),
      ...(l.assignment === undefined ? {} : { assignment: l.assignment && { prompt: l.assignment.prompt, required: l.assignment.required ?? false, files: l.assignment.files ?? false } }),
      ...(l.free_preview === undefined ? {} : { freePreview: l.free_preview }),
    });
  }

  /** Details first, then modules and lessons matched by title (added or updated, never deleted), then the group. */
  async function applyCourse(tx: UserTx, a: Access, courseId: string, args: CourseArgs, isNew: boolean) {
    const sub = a.scope.subAccountId;
    const t = { agencyId: a.scope.agencyId, subAccountId: sub };
    let c = await getCourse(tx, sub, courseId);
    if (!c) throw new UserFacingError("No course with that id in this client account.");
    const details = [args.title, args.description, args.cover_image_url, args.status, args.certificate_enabled, args.certificate_signer, args.comments_enabled, args.lessons_in_order, args.unlock_emails, args.video_completion, args.unlock_level, args.complete_at_percent];
    if (details.some((v) => v !== undefined)) {
      await updateCourse(tx, sub, courseId, {
        title: args.title ?? c.title,
        description: args.description ?? c.description ?? "",
        coverImageUrl: args.cover_image_url ?? c.coverImageUrl ?? "",
        status: args.status ?? (c.status as "draft" | "published"),
        certificateEnabled: args.certificate_enabled,
        certificateSigner: args.certificate_signer,
        commentsEnabled: args.comments_enabled,
        lessonsInOrder: args.lessons_in_order,
        unlockEmails: args.unlock_emails,
        videoCompletion: args.video_completion,
        unlockLevel: args.unlock_level,
        completeAtPercent: args.complete_at_percent,
      });
    }
    // A new course starts with an empty "Module 1": it becomes the first module asked for.
    const starter = isNew && args.modules?.length && c.modules.length === 1 && c.modules[0]!.lessons.length === 0 ? c.modules[0]! : null;
    for (const [i, m] of (args.modules ?? []).entries()) {
      const dripOn = m.drip_on === undefined ? {} : { dripOn: m.drip_on };
      let mod = c.modules.find((x) => same(x.title, m.title));
      if (!mod && i === 0 && starter) {
        await updateModule(tx, sub, starter.id, { title: m.title, dripDays: m.drip_days ?? 0, ...dripOn });
        mod = { ...starter, title: m.title, dripDays: m.drip_days ?? 0 };
      } else if (!mod) {
        await addModule(tx, t, courseId, m.title);
        c = (await getCourse(tx, sub, courseId))!;
        mod = c.modules.filter((x) => same(x.title, m.title)).at(-1)!;
        if (m.drip_days || m.drip_on) await updateModule(tx, sub, mod.id, { title: m.title, dripDays: m.drip_days ?? 0, ...dripOn });
      } else if ((m.drip_days !== undefined && m.drip_days !== mod.dripDays) || (m.drip_on !== undefined && m.drip_on !== mod.dripOn) || m.title !== mod.title) {
        await updateModule(tx, sub, mod.id, { title: m.title, dripDays: m.drip_days ?? mod.dripDays, ...dripOn });
      }
      if (m.thumbnail_url !== undefined && (m.thumbnail_url || null) !== (mod.thumbnailUrl ?? null)) {
        await updateModule(tx, sub, mod.id, { title: m.title, dripDays: m.drip_days ?? mod.dripDays, thumbnailUrl: m.thumbnail_url });
      }
      for (const l of m.lessons ?? []) {
        const found = mod.lessons.find((x) => same(x.title, l.title));
        const id = found?.id ?? (await addLesson(tx, t, courseId, mod.id, l.title));
        await saveLesson(tx, sub, found ?? { id, title: l.title, videoUrl: null, body: null, attachments: [] }, l);
      }
      c = (await getCourse(tx, sub, courseId))!;
    }
    if (args.group && !c.group) await createCourseGroup(tx, a.scope, courseId);
  }

  tool(
    "create_course",
    "Create a course in one call: details, cover image, modules (with drip days) and lessons (text, video link, images, attachments, quiz, assignment), and publish it. portal_id: the community (member portal) it goes in (list_member_portals; default the first). Idempotent: a course with the same title (in that community, when portal_id is given) is updated instead (created: false); modules and lessons are matched by title, added if missing and updated if there. Returns course, module and lesson ids, and the admin and student portal links.",
    { ...subArg, ...portalArg, title: z.string().trim().min(1).max(200), ...courseShape },
    async ({ sub_account_id, portal_id, ...args }) => {
      const a = await admin(sub_account_id, "courses");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const portalId = portal_id ? await usePortal(tx, sub, portal_id) : sub;
        const existing = (await listCourses(tx, sub)).find((c) => same(c.title, args.title));
        const id = existing?.id ?? (await createCourse(tx, { ...a.scope, portalId }, args.title));
        await applyCourse(tx, a, id, args, !existing);
        return { created: !existing, ...(await courseOut(tx, sub, id)) };
      });
    },
  );

  tool(
    "update_course",
    "Change a course: details, status (publish), modules and lessons (matched by title: added if missing, updated if there; nothing is deleted). Only what's passed changes.",
    { ...subArg, course_id: z.uuid(), title: z.string().trim().min(1).max(200).optional(), ...courseShape },
    async ({ sub_account_id, course_id, ...args }) => {
      const a = await admin(sub_account_id, "courses");
      return ctx.as(async (tx) => {
        await applyCourse(tx, a, course_id, args, false);
        return courseOut(tx, a.scope.subAccountId, course_id);
      });
    },
  );

  tool(
    "duplicate_course",
    "Copy a course as a new draft: its settings, modules (with drip) and lessons (video, notes, attachments, quiz, assignment, free preview), and a bundle's courses. Students, progress and comments stay with the original. Returns the copy like create_course.",
    { ...subArg, course_id: z.uuid() },
    async ({ sub_account_id, course_id }) => {
      const a = await admin(sub_account_id, "courses");
      return ctx.as(async (tx) => {
        const id = await duplicateCourse(tx, a.scope, course_id);
        return courseOut(tx, a.scope.subAccountId, id);
      });
    },
  );

  async function communityOut(tx: UserTx, sub: string, id: string) {
    const c = await getCommunity(tx, sub, id);
    if (!c) throw new UserFacingError("No community with that id in this client account.");
    const portal = await portalUrl(tx, c.portalId, ctx.origin);
    return {
      id: c.id,
      name: c.name,
      portalId: c.portalId,
      kind: c.kind,
      status: c.status,
      coverImageUrl: c.coverImageUrl,
      iconUrl: c.iconUrl,
      courseId: c.courseId,
      adminUrl: `${ctx.origin}/s/${sub}/learning/community/${c.id}`,
      portalUrl: `${portal}/community/${c.id}`,
      channels: c.channels.map((ch) => ({ id: ch.id, name: ch.name, teamOnly: ch.teamOnly, emoji: ch.emoji })),
    };
  }

  const communityShape = {
    description: z.string().max(2000).optional(),
    cover_image_url: z.string().max(1000).optional().describe("Cover image: on the main community's About card in the member portal (16:9) and across the top of the community or group (its middle band): an https image link (upload_media, or pick_library_media's url; 1600 × 900 recommended, main subject in the middle); \"\" removes it (the About card shows the brand colour)"),
    icon_url: z.string().max(1000).optional().describe("A square icon beside the community's name in the member portal: an https image link (about 280 × 280); \"\" removes it"),
    status: z.enum(["draft", "published"]).optional().describe("published shows it to members in the portal"),
    channels: z
      .array(
        z.object({
          name: z.string().trim().min(1).max(60),
          team_only: z.boolean().optional().describe("Only the team can post (e.g. Announcements)"),
          emoji: z.string().max(16).optional().describe("One emoji shown before the channel's name in the portal (e.g. 📣); \"\" shows # again"),
        }),
      )
      .max(30).optional().describe("Channels matched by name: missing ones are added; nothing is deleted. New communities start with Announcements, General and Wins."),
    course_id: z.uuid().nullable().optional().describe("Make this a course's group (its students join); null unlinks"),
  };
  type CommunityArgs = { name?: string } & { [K in keyof typeof communityShape]?: z.infer<(typeof communityShape)[K]> };

  async function applyCommunity(tx: UserTx, a: Access, id: string, args: CommunityArgs) {
    const sub = a.scope.subAccountId;
    const c = await getCommunity(tx, sub, id);
    if (!c) throw new UserFacingError("No community with that id in this client account.");
    if (args.name !== undefined || args.description !== undefined || args.status !== undefined || args.cover_image_url !== undefined || args.icon_url !== undefined) {
      await updateCommunity(tx, sub, id, { name: args.name ?? c.name, description: args.description ?? c.description ?? "", status: args.status ?? (c.status as "draft" | "published"), coverImageUrl: args.cover_image_url, iconUrl: args.icon_url });
    }
    for (const ch of args.channels ?? []) {
      const found = c.channels.find((x) => same(x.name, ch.name));
      if (!found) await saveChannel(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, id, { name: ch.name, teamOnly: ch.team_only ?? false, emoji: ch.emoji });
      else if ((ch.team_only !== undefined && ch.team_only !== found.teamOnly) || (ch.emoji !== undefined && (ch.emoji.trim() || null) !== found.emoji))
        await saveChannel(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, id, { id: found.id, name: found.name, teamOnly: ch.team_only ?? found.teamOnly, emoji: ch.emoji });
    }
    if (args.course_id !== undefined && args.course_id !== c.courseId) await linkGroupToCourse(tx, sub, id, args.course_id);
  }

  tool(
    "create_community",
    "Create a community group with its channels, optionally as a course's group (its students join), and publish it. portal_id: the community (member portal) it goes in (list_member_portals; default the first; a course's group is always in its course's). Idempotent: a group with the same name (in that community, when portal_id is given) is updated instead (created: false). Returns the id, channel ids and the admin and portal links. To sell access, link it to a product with set_product_access.",
    { ...subArg, ...portalArg, name: z.string().trim().min(1).max(120), ...communityShape },
    async ({ sub_account_id, portal_id, name, ...args }) => {
      const a = await admin(sub_account_id, "community");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const portalId = portal_id ? await usePortal(tx, sub, portal_id) : sub;
        const existing = (await listCommunities(tx, sub)).find((c) => same(c.name, name));
        const id = existing?.id ?? (await createCommunity(tx, { ...a.scope, portalId }, name));
        await applyCommunity(tx, a, id, args);
        return { created: !existing, ...(await communityOut(tx, sub, id)) };
      });
    },
  );

  tool(
    "update_community",
    "Change a community: name, description, cover image (cover_image_url), icon (icon_url), status, channels (matched by name: added if missing; nothing is deleted; each can have an emoji) and its course link. Only what's passed changes.",
    { ...subArg, community_id: z.uuid(), name: z.string().trim().min(1).max(120).optional(), ...communityShape },
    async ({ sub_account_id, community_id, ...args }) => {
      const a = await admin(sub_account_id, "community");
      return ctx.as(async (tx) => {
        await applyCommunity(tx, a, community_id, args);
        return communityOut(tx, a.scope.subAccountId, community_id);
      });
    },
  );

  tool(
    "list_communities",
    "Main communities and groups with member and post counts, the community (member portal, portalId) each is in, and their portal links. portal_id: only that community's (list_member_portals).",
    { ...subArg, ...portalArg },
    async ({ sub_account_id, portal_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "community");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (portal_id) await usePortal(tx, sub, portal_id);
        const list = await listCommunities(tx, sub);
        const links = new Map<string, string>();
        for (const id of new Set(list.map((c) => c.portalId))) links.set(id, await portalUrl(tx, id, ctx.origin));
        return list.map((c) => ({ ...c, portalUrl: `${links.get(c.portalId)}/community/${c.id}` }));
      });
    },
    { readOnly: true },
  );

  // ── Assignment answers (docs/COURSES.md "Assignments") ──
  tool(
    "list_assignment_submissions",
    "A course's assignment answers for the team to review, waiting ones first (up to 500): lesson, student, answer, attached files (name, size and type; the team downloads them from the course's Assignments tab), status (submitted, approved, changes) and feedback.",
    { ...subArg, course_id: z.uuid(), status: z.enum(["submitted", "approved", "changes"]).optional() },
    async ({ sub_account_id, course_id, status }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "courses");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (!(await getCourse(tx, sub, course_id))) throw new UserFacingError("No course with that id (list_courses shows them).");
        const rows = await courseAssignmentSubmissions(tx, course_id);
        return {
          submissions: rows.filter((r) => !status || r.status === status).map(({ files, ...r }) => ({ ...r, files: files.map((f) => ({ name: f.name, size: f.size, type: f.type })) })),
          url: `${ctx.origin}/s/${sub}/learning/courses/${course_id}?tab=assignments`,
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "review_assignment",
    'Review an assignment answer (needs "Edit courses"): approve it (the lesson is completed for the student) or ask for changes with feedback the student sees. Show the user the answer and your feedback before sending.',
    { ...subArg, submission_id: z.uuid(), decision: z.enum(["approved", "changes"]), feedback: z.string().max(5000).optional() },
    async ({ sub_account_id, submission_id, decision, feedback }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "courses");
      await ctx.as((tx) => reviewAssignment(tx, a.scope.subAccountId, submission_id, { status: decision, feedback: feedback ?? null }));
      return { ok: true, status: decision };
    },
  );

  // ── Lesson comments (docs/COURSES.md "Lesson comments") ──
  tool(
    "list_lesson_comments",
    "A course's lesson comments from students (the newest 100 threads, newest first) with their replies: lesson, author (student or team), text and time.",
    { ...subArg, course_id: z.uuid() },
    async ({ sub_account_id, course_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "courses");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const course = await getCourse(tx, sub, course_id);
        if (!course) throw new UserFacingError("No course with that id (list_courses shows them).");
        const threads = await listCourseComments(tx, course_id);
        return { commentsOn: course.commentsEnabled, threads, url: `${ctx.origin}/s/${sub}/learning/courses/${course_id}?tab=comments` };
      });
    },
    { readOnly: true },
  );

  tool(
    "reply_lesson_comment",
    'Reply to a student\'s lesson comment as the connected person (needs "Edit courses"); the student sees it under their comment in the portal. Show the user the reply before sending.',
    { ...subArg, comment_id: z.uuid(), text: z.string().min(1).max(2000) },
    async ({ sub_account_id, comment_id, text }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "courses");
      const id = await ctx.as((tx) => replyToLessonComment(tx, a.scope, comment_id, text));
      return { id };
    },
  );

  tool(
    "delete_lesson_comment",
    'Remove a lesson comment and its replies (needs "Edit courses", or it\'s your own reply). Ask the user first.',
    { ...subArg, comment_id: z.uuid() },
    async ({ sub_account_id, comment_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "courses");
      await ctx.as((tx) => deleteLessonComment(tx, a.scope.subAccountId, comment_id));
      return { ok: true };
    },
    { destructive: true },
  );

  // ── Progress and quiz results (docs/COURSES.md "Progress", "Quizzes") ──
  tool(
    "get_course_progress",
    "A course's progress: students with access now, how many started and finished, the average progress, how many finished each lesson in course order (where students drop off), completion bands (how many students are at 0%, 1–25% … 100%), each lesson's video watching (viewers, average % and minutes watched, how many watched 25/50/75/95%), and each student's best result on each quiz (attempts, best score, passed). The team's own access is never counted. Needs Courses.",
    { ...subArg, course_id: z.uuid() },
    async ({ sub_account_id, course_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "courses");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        if (!(await getCourse(tx, sub, course_id))) throw new UserFacingError("No course with that id (list_courses shows them).");
        const [progress, quizzes] = await Promise.all([courseProgress(tx, course_id), courseQuizResults(tx, course_id)]);
        const watch = await courseWatchReport(tx, sub, course_id);
        const round = (n: number | null) => (n == null ? null : Math.round(n * 10) / 10);
        return {
          ...progress,
          average: progress.average == null ? null : Math.round(progress.average * 1000) / 1000,
          completionBands: Object.fromEntries(COMPLETION_BANDS.map((b, i) => [b, watch.bands[i] ?? 0])),
          lessonWatch: watch.lessons.map((l) => ({
            lessonId: l.id,
            title: l.title,
            module: l.moduleTitle,
            hasVideo: l.hasVideo,
            completed: l.done,
            viewers: l.viewers,
            averagePercentWatched: round(l.averageWatched),
            averageMinutesWatched: round(l.averageMinutes),
            watched25: l.funnel[0],
            watched50: l.funnel[1],
            watched75: l.funnel[2],
            watched95: l.funnel[3],
          })),
          quizResults: quizzes.slice(0, 500),
          url: `${ctx.origin}/s/${sub}/learning/courses/${course_id}?tab=progress`,
        };
      });
    },
    { readOnly: true },
  );

  // ── Members table (docs/COURSES.md "Members table") ──
  tool(
    "list_learning_members",
    "The Courses & Community members table: everyone with a course or a group, with groups, courses (lessons done of total), progress %, courses / modules / lessons completed, minutes of video watched, last active, active days, posts, comments, likes received, community level, joined date and last post. Filter by name or email (q), group, course, role (member, team, moderator), not_started or inactive (30 days); sort by lastActive (default), name, progress, lessons, watch, activeDays, posts, level or joined. Needs Courses or Community; each side's numbers need its module.",
    {
      ...subArg,
      q: z.string().max(200).optional(),
      group_id: z.uuid().optional(),
      course_id: z.uuid().optional(),
      role: z.enum(["member", "team", "moderator"]).optional(),
      not_started: z.boolean().optional().describe("Has course access but hasn't finished a lesson."),
      inactive: z.boolean().optional().describe("Not seen and no post or comment in 30 days."),
      sort: z.enum(MEMBER_SORTS).optional(),
      direction: z.enum(["asc", "desc"]).optional(),
      limit: z.number().int().min(1).max(500).optional().describe("Default 100."),
      offset: z.number().int().min(0).max(1_000_000).optional().describe("Skip this many, for the next page (while `more` is true)."),
    },
    async ({ sub_account_id, q, group_id, course_id, role, not_started, inactive, sort, direction, limit, offset }) => {
      const a = await ctx.account(sub_account_id);
      try {
        requireModuleAccess(a, "courses");
      } catch (error) {
        try {
          requireModuleAccess(a, "community");
        } catch {
          throw error;
        }
      }
      const sub = a.scope.subAccountId;
      const max = limit ?? 100;
      const list = await ctx.as((tx) =>
        listPortalMembers(tx, sub, { q, group: group_id, course: course_id, role, notStarted: not_started, inactive, sort, dir: direction }, new Date(), max, offset),
      );
      return {
        total: list.total,
        matching: list.matching,
        shown: list.members.length,
        more: list.capped,
        members: list.members.map((m) => ({
          contactId: m.contactId,
          name: m.name,
          email: m.email,
          role: m.blocked ? "blocked" : m.team ? "team" : m.roles.length ? (m.roles.some((r) => r.role === "admin") ? "admin" : "moderator") : "member",
          groups: m.groups.map((g) => ({ id: g.id, name: g.name })),
          courses: m.courses.map((c) => ({ id: c.id, title: c.title, lessonsDone: c.done, lessons: c.total, source: c.source })),
          progressPercent: m.progress == null ? null : Math.round(m.progress * 100),
          coursesCompleted: m.stats.coursesCompleted,
          modulesCompleted: m.stats.modulesCompleted,
          lessonsCompleted: m.stats.lessonsCompleted,
          minutesWatched: Math.round(m.stats.watchSeconds / 60),
          lastActive: m.lastActive?.toISOString() ?? null,
          activeDays: m.stats.activeDays,
          posts: m.stats.posts,
          comments: m.stats.comments,
          likesReceived: m.stats.likesReceived,
          level: m.stats.level,
          points: m.stats.points,
          joinedAt: m.stats.joinedAt?.toISOString() ?? null,
          lastPostAt: m.stats.lastPostAt?.toISOString() ?? null,
        })),
        url: `${ctx.origin}/s/${sub}/learning/members`,
      };
    },
    { readOnly: true },
  );

  // ── One member's learning (docs/COURSES.md "Member detail") ──
  tool(
    "get_member_learning",
    "One contact's learning: each course they have (module by module, lesson by lesson: completed date, % of the video watched and minutes, best quiz score, assignment status), the course's completion date and certificate; their groups, posts and comments with dates (latest 50 each); community level and points; days they opened the portal. Needs Courses or Community; each side needs its module.",
    { ...subArg, contact_id: z.uuid() },
    async ({ sub_account_id, contact_id }) => {
      const a = await ctx.account(sub_account_id);
      try {
        requireModuleAccess(a, "courses");
      } catch (error) {
        try {
          requireModuleAccess(a, "community");
        } catch {
          throw error;
        }
      }
      const sub = a.scope.subAccountId;
      const m = await ctx.as((tx) => memberLearning(tx, sub, contact_id));
      if (!m) throw new UserFacingError("No contact with that id in this account (search_contacts finds them).");
      const iso = (d: Date | null) => d?.toISOString() ?? null;
      return {
        contactId: m.contactId,
        name: m.name,
        email: m.email,
        team: m.team,
        courses: m.courses.map((c) => ({
          courseId: c.courseId,
          title: c.title,
          source: c.source,
          enrolledAt: iso(c.enrolledAt),
          lastSeenAt: iso(c.lastSeenAt),
          lessonsDone: c.lessonsDone,
          lessons: c.lessons,
          completedAt: iso(c.completedAt),
          minutesWatched: Math.round(c.secondsWatched / 60),
          certificate: c.certificate ? { code: c.certificate.code, issuedAt: iso(c.certificate.issuedAt) } : null,
          modules: c.modules.map((mod) => ({
            id: mod.id,
            title: mod.title,
            done: mod.done,
            lessons: mod.lessons.map((l) => ({
              id: l.id,
              title: l.title,
              hasVideo: l.hasVideo,
              completedAt: iso(l.completedAt),
              percentWatched: l.percentWatched,
              minutesWatched: Math.round((l.secondsWatched / 60) * 10) / 10,
              lastWatchedAt: iso(l.lastWatchedAt),
              quiz: l.quiz,
              assignment: l.assignment,
            })),
          })),
        })),
        community: {
          groups: m.community.groups.map((g) => ({ id: g.id, name: g.name, joinedAt: iso(g.joinedAt) })),
          posts: m.community.posts.map((p) => ({ ...p, createdAt: iso(p.createdAt) })),
          comments: m.community.comments.map((k) => ({ ...k, createdAt: iso(k.createdAt) })),
          postCount: m.community.postCount,
          commentCount: m.community.commentCount,
          likesReceived: m.community.likesReceived,
        },
        level: m.level,
        points: m.points,
        toNextLevel: m.toNextLevel,
        activeDays: m.activeDays,
        lastVisitAt: iso(m.lastVisitAt),
        url: `${ctx.origin}/s/${sub}/learning/members/${m.contactId}`,
      };
    },
    { readOnly: true },
  );

  tool(
    "set_member_lesson_progress",
    'Mark one lesson complete for a member (their required quiz or assignment is skipped) or reset it (its completion, watch time and video position are cleared). Needs "Edit courses and give access"; it\'s logged and a contact note is added. Ask the user before resetting.',
    { ...subArg, contact_id: z.uuid(), lesson_id: z.uuid(), action: z.enum(["complete", "reset"]) },
    async ({ sub_account_id, contact_id, lesson_id, action }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "courses");
      const ok = await ctx.as((tx) => teamLessonProgress(tx, a.scope.subAccountId, contact_id, lesson_id, action));
      if (!ok) throw new UserFacingError("They don't have that lesson's course now (get_member_learning shows their courses).");
      return { ok: true };
    },
  );

  tool(
    "reset_member_course",
    'Reset a member\'s progress in one course: every completed lesson, their watch time and video positions are cleared (quiz results and certificates are kept). Needs "Edit courses and give access"; it\'s logged and a contact note is added. Ask the user first.',
    { ...subArg, contact_id: z.uuid(), course_id: z.uuid() },
    async ({ sub_account_id, contact_id, course_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "courses");
      const n = await ctx.as((tx) => teamResetCourse(tx, a.scope.subAccountId, contact_id, course_id));
      if (n == null) throw new UserFacingError("They don't have that course now (get_member_learning shows their courses).");
      return { ok: true, lessonsCleared: n };
    },
    { destructive: true },
  );

  // ── Course structure, bundles and students' access (the course builder and Students tab) ──
  /** The course (as getCourse returns it) after the admin / Courses checks; refuses a course from elsewhere. */
  const editableCourse = async (sub_account_id: string | undefined, course_id: string) => {
    const a = await ctx.account(sub_account_id);
    requireModuleAccess(a, "courses", { admin: "Only admins can change courses." });
    const course = await ctx.as((tx) => getCourse(tx, a.scope.subAccountId, course_id));
    if (!course) throw new UserFacingError("No course with that id (list_courses shows them).");
    return { a, sub: a.scope.subAccountId, course };
  };
  const outline = (c: NonNullable<Awaited<ReturnType<typeof getCourse>>>) =>
    c.modules.map((m) => ({ id: m.id, title: m.title, lessons: m.lessons.map((l) => ({ id: l.id, title: l.title })) }));

  tool(
    "delete_course",
    "Delete a course for good: its modules, lessons, students' access and progress, comments and certificates. Ask the user first. Products that gave access to it stop giving it. Its discussion group stays, unlinked, unless delete_group is true.",
    { ...subArg, course_id: z.uuid(), delete_group: z.boolean().optional().describe("Also delete the course's discussion group, with its posts (default false: the group stays, unlinked)") },
    async ({ sub_account_id, course_id, delete_group }) => {
      const { sub } = await editableCourse(sub_account_id, course_id);
      await ctx.as((tx) => deleteCourse(tx, sub, course_id, { withGroup: delete_group }));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "delete_course_content",
    "Delete a module (with its lessons) or a lesson from a course, with students' progress on it. A course keeps at least one module. Ask the user first. Ids from get_course.",
    { ...subArg, course_id: z.uuid(), kind: z.enum(["module", "lesson"]), id: z.uuid() },
    async ({ sub_account_id, course_id, kind, id }) => {
      const { sub, course } = await editableCourse(sub_account_id, course_id);
      if (kind === "module") {
        if (!course.modules.some((m) => m.id === id)) throw new UserFacingError("No module with that id in this course.");
        if (course.modules.length === 1) throw new UserFacingError("A course needs at least one module. Add another before deleting this one.");
        await ctx.as((tx) => deleteModule(tx, sub, id));
      } else {
        if (!course.modules.some((m) => m.lessons.some((l) => l.id === id))) throw new UserFacingError("No lesson with that id in this course.");
        await ctx.as((tx) => deleteLesson(tx, sub, id));
      }
      const after = await ctx.as((tx) => getCourse(tx, sub, course_id));
      return { modules: after ? outline(after) : [] };
    },
    { destructive: true },
  );

  tool(
    "move_course_content",
    "Move a module up or down in its course, or a lesson up or down in its module, by `steps` places (stops at the ends). Returns the new order.",
    { ...subArg, course_id: z.uuid(), kind: z.enum(["module", "lesson"]), id: z.uuid(), direction: z.enum(["up", "down"]), steps: z.number().int().min(1).max(50).default(1) },
    async ({ sub_account_id, course_id, kind, id, direction, steps }) => {
      const { sub, course } = await editableCourse(sub_account_id, course_id);
      const found = kind === "module" ? course.modules.some((m) => m.id === id) : course.modules.some((m) => m.lessons.some((l) => l.id === id));
      if (!found) throw new UserFacingError(`No ${kind} with that id in this course.`);
      await ctx.as(async (tx) => {
        for (let i = 0; i < (steps ?? 1); i++) await moveItem(tx, sub, kind, id, direction === "up" ? -1 : 1);
      });
      const after = await ctx.as((tx) => getCourse(tx, sub, course_id));
      return { modules: after ? outline(after) : [] };
    },
  );

  tool(
    "set_course_order",
    "Set the whole order of a course at once, as the course builder's drag and drop does: every module in order, each with all its lesson ids in order. A lesson may be listed under another module of the same course to move it there. Every module and lesson must be listed exactly once (get_course shows them).",
    { ...subArg, course_id: z.uuid(), modules: z.array(z.object({ id: z.uuid(), lesson_ids: z.array(z.uuid()).max(500) })).min(1).max(200) },
    async ({ sub_account_id, course_id, modules }) => {
      const { sub } = await editableCourse(sub_account_id, course_id);
      await ctx.as((tx) => reorderCourse(tx, sub, course_id, modules.map((m) => ({ id: m.id, lessons: m.lesson_ids }))));
      const after = await ctx.as((tx) => getCourse(tx, sub, course_id));
      return { modules: after ? outline(after) : [] };
    },
  );

  tool(
    "duplicate_lesson",
    "Copy a lesson (video, text, downloads, quiz, assignment, free preview) right below it, named \"… (copy)\". Students' progress isn't copied.",
    { ...subArg, course_id: z.uuid(), lesson_id: z.uuid() },
    async ({ sub_account_id, course_id, lesson_id }) => {
      const { a, sub, course } = await editableCourse(sub_account_id, course_id);
      if (!course.modules.some((m) => m.lessons.some((l) => l.id === lesson_id))) throw new UserFacingError("No lesson with that id in this course.");
      const id = await ctx.as((tx) => duplicateLesson(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, lesson_id));
      return { lessonId: id };
    },
  );

  tool(
    "import_lesson",
    "Copy a lesson from another course in the same client account to the end of a module of this course (video, text, downloads, quiz, assignment, free preview; not students' progress).",
    { ...subArg, course_id: z.uuid().describe("The course to copy into"), module_id: z.uuid(), lesson_id: z.uuid().describe("A lesson of any course in the account") },
    async ({ sub_account_id, course_id, module_id, lesson_id }) => {
      const { a, sub } = await editableCourse(sub_account_id, course_id);
      const id = await ctx.as((tx) => importLesson(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, course_id, module_id, lesson_id));
      return { lessonId: id };
    },
  );

  // One module or lesson at a time, by id (create_course / update_course match by title and can't rename).
  const moduleFields = {
    drip_days: moduleShape.shape.drip_days,
    drip_on: moduleShape.shape.drip_on,
    thumbnail_url: moduleShape.shape.thumbnail_url,
    thumbnail_library_file_id: z.uuid().optional().describe("An image in the Library (pick_library_media kind image) to use as the module image, instead of thumbnail_url"),
  };
  const { title: _lessonTitle, ...lessonRest } = lessonShape.shape;
  const lessonFields = {
    ...lessonRest,
    video_library_file_id: z.uuid().optional().describe("A video in the Library (pick_library_media kind video) to use as the lesson video, instead of video_url"),
    thumbnail_library_file_id: z.uuid().optional().describe("An image in the Library (pick_library_media kind image) to use as the lesson thumbnail, instead of thumbnail_url"),
  };
  type ModuleFields = { drip_days?: number; drip_on?: string | null; thumbnail_url?: string; thumbnail_library_file_id?: string };
  type LessonFields = Omit<Lesson, "title"> & { video_library_file_id?: string; thumbnail_library_file_id?: string };

  /** Library file ids become the file's public address, read as the person (RLS). */
  async function fromLibrary<T extends { video_url?: string; thumbnail_url?: string; video_library_file_id?: string; thumbnail_library_file_id?: string }>(sub: string, f: T): Promise<T> {
    if (f.video_library_file_id && f.video_url !== undefined) throw new UserFacingError("Pass video_url or video_library_file_id, not both.");
    if (f.thumbnail_library_file_id && f.thumbnail_url !== undefined) throw new UserFacingError("Pass thumbnail_url or thumbnail_library_file_id, not both.");
    const out = { ...f };
    if (f.video_library_file_id) out.video_url = await ctx.as((tx) => libraryMediaUrl(tx, sub, f.video_library_file_id!, "video"));
    if (f.thumbnail_library_file_id) out.thumbnail_url = await ctx.as((tx) => libraryMediaUrl(tx, sub, f.thumbnail_library_file_id!, "image"));
    return out;
  }

  async function saveModule(sub: string, stored: { id: string; title: string; dripDays: number }, title: string, f: ModuleFields) {
    const m = await fromLibrary(sub, f);
    if (title === stored.title && m.drip_days === undefined && m.drip_on === undefined && m.thumbnail_url === undefined) return;
    await ctx.as((tx) =>
      updateModule(tx, sub, stored.id, {
        title,
        dripDays: m.drip_days ?? stored.dripDays,
        ...(m.drip_on === undefined ? {} : { dripOn: m.drip_on }),
        ...(m.thumbnail_url === undefined ? {} : { thumbnailUrl: m.thumbnail_url }),
      }),
    );
  }

  const lessonOut = async (sub: string, courseId: string, lessonId: string) => {
    const c = await ctx.as((tx) => getCourse(tx, sub, courseId));
    for (const m of c?.modules ?? []) {
      const l = m.lessons.find((x) => x.id === lessonId);
      if (l) {
        const info = await ctx.as((tx) => lessonFileInfo(tx, sub, attachmentFileIds(l.attachments)));
        const downloads = describeLessonDownloads(l.attachments, info);
        return { moduleId: m.id, id: l.id, title: l.title, videoUrl: l.videoUrl, thumbnailUrl: l.thumbnailUrl, downloads, hasQuiz: !!l.quiz, hasAssignment: !!l.assignment, freePreview: l.freePreview, adminUrl: `${ctx.origin}/s/${sub}/learning/courses/${courseId}` };
      }
    }
    throw new UserFacingError("The lesson wasn't saved.");
  };

  tool(
    "create_module",
    "Add one module at the end of a course: title, drip (drip_days after enrolling, or a drip_on date) and an optional module image (thumbnail_url, or thumbnail_library_file_id from the Library). Returns the module's id; add lessons with create_lesson. update_course can also add several modules and lessons at once.",
    { ...subArg, course_id: z.uuid(), title: z.string().trim().min(1).max(200), ...moduleFields },
    async ({ sub_account_id, course_id, title, ...f }) => {
      const { a, sub } = await editableCourse(sub_account_id, course_id);
      const id = await ctx.as((tx) => addModule(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, course_id, title));
      await saveModule(sub, { id, title, dripDays: 0 }, title, f);
      const c = await ctx.as((tx) => getCourse(tx, sub, course_id));
      const m = c?.modules.find((x) => x.id === id);
      return { moduleId: id, module: m && { id: m.id, title: m.title, dripDays: m.dripDays, dripOn: m.dripOn, thumbnailUrl: m.thumbnailUrl }, outline: c ? outline(c) : [] };
    },
  );

  tool(
    "update_module",
    "Change one module by id: rename it (title), its drip (drip_days, or drip_on YYYY-MM-DD; null goes back to drip_days) or its module image (thumbnail_url, \"\" removes it, or thumbnail_library_file_id). Only what's passed changes. Reorder with move_course_content; delete with delete_course_content.",
    { ...subArg, course_id: z.uuid(), module_id: z.uuid(), title: z.string().trim().min(1).max(200).optional(), ...moduleFields },
    async ({ sub_account_id, course_id, module_id, title, ...f }) => {
      const { sub, course } = await editableCourse(sub_account_id, course_id);
      const stored = course.modules.find((m) => m.id === module_id);
      if (!stored) throw new UserFacingError("No module with that id in this course (get_course shows them).");
      await saveModule(sub, stored, title ?? stored.title, f);
      const c = await ctx.as((tx) => getCourse(tx, sub, course_id));
      const m = c?.modules.find((x) => x.id === module_id);
      return { module: m && { id: m.id, title: m.title, dripDays: m.dripDays, dripOn: m.dripOn, thumbnailUrl: m.thumbnailUrl } };
    },
  );

  tool(
    "create_lesson",
    "Add one lesson at the end of a module: title, video (video_url: YouTube, Vimeo, Loom, Wistia, Bunny, Google Drive or a video file; or video_library_file_id for a Library video), text (body), thumbnail (thumbnail_url or thumbnail_library_file_id), downloads, images, quiz, assignment and free preview. Returns the lesson. update_lesson changes it later.",
    { ...subArg, course_id: z.uuid(), module_id: z.uuid(), title: z.string().trim().min(1).max(200), ...lessonFields },
    async ({ sub_account_id, course_id, module_id, title, ...f }) => {
      const { a, sub, course } = await editableCourse(sub_account_id, course_id);
      if (!course.modules.some((m) => m.id === module_id)) throw new UserFacingError("No module with that id in this course (get_course shows them).");
      const l = await fromLibrary(sub, f as LessonFields);
      const id = await ctx.as((tx) => addLesson(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, course_id, module_id, title));
      await ctx.as((tx) => saveLesson(tx, sub, { id, title, videoUrl: null, body: null, attachments: [] }, { ...l, title }));
      return { lesson: await lessonOut(sub, course_id, id) };
    },
  );

  tool(
    "update_lesson",
    "Change one lesson by id: rename it (title), its video (video_url, \"\" removes it, or video_library_file_id), text (body), thumbnail (thumbnail_url, \"\" removes it, or thumbnail_library_file_id), downloads (attachments replaces them), images, quiz or assignment (null removes it) and free preview. Only what's passed changes. Move it with move_course_content; delete it with delete_course_content.",
    { ...subArg, course_id: z.uuid(), lesson_id: z.uuid(), title: z.string().trim().min(1).max(200).optional(), ...lessonFields },
    async ({ sub_account_id, course_id, lesson_id, title, ...f }) => {
      const { sub, course } = await editableCourse(sub_account_id, course_id);
      const stored = course.modules.flatMap((m) => m.lessons).find((x) => x.id === lesson_id);
      if (!stored) throw new UserFacingError("No lesson with that id in this course (get_course shows them).");
      const l = await fromLibrary(sub, f as LessonFields);
      await ctx.as((tx) => saveLesson(tx, sub, stored, { ...l, title: title ?? stored.title }));
      return { lesson: await lessonOut(sub, course_id, lesson_id) };
    },
  );

  tool(
    "set_bundle_courses",
    "Make a course a bundle of other courses, in order (replaces the list): students with the bundle get added courses at once and lose removed ones unless something else gives them access. An empty list makes it a normal course again. A bundle can't include another bundle.",
    { ...subArg, bundle_id: z.uuid().describe("The course that becomes the bundle"), course_ids: z.array(z.uuid()).max(50) },
    async ({ sub_account_id, bundle_id, course_ids }) => {
      const { a, sub } = await editableCourse(sub_account_id, bundle_id);
      await ctx.as((tx) => setBundleCourses(tx, { agencyId: a.scope.agencyId, subAccountId: sub }, bundle_id, course_ids));
      const after = await ctx.as((tx) => getCourse(tx, sub, bundle_id));
      return { bundleCourseIds: after?.bundleCourseIds ?? [], url: `${ctx.origin}/s/${sub}/learning/courses/${bundle_id}` };
    },
  );

  tool(
    "set_student_access",
    "Take away a student's access to a course (revoked: they can't open it; progress is kept) or give it back (active). enrollment_id is a student's id from get_course.",
    { ...subArg, course_id: z.uuid(), enrollment_id: z.uuid(), access: z.enum(["active", "revoked"]) },
    async ({ sub_account_id, course_id, enrollment_id, access }) => {
      const { sub, course } = await editableCourse(sub_account_id, course_id);
      await ctx.as(async (tx) => {
        const students = await listStudents(tx, course.id);
        if (!students.some((s) => s.id === enrollment_id)) throw new UserFacingError("No student with that enrollment id in this course (get_course lists them).");
        await setEnrollmentStatus(tx, sub, enrollment_id, access);
      });
      return { ok: true, access };
    },
  );
}
