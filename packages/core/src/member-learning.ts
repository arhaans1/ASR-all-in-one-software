import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { levelFor, POINTS_FOR } from "./community";
import { isPermissionDenied, UserFacingError } from "./errors";

// One member's learning (docs/COURSES.md "Member detail", Phase 5d): every course with module-by-module and
// lesson-by-lesson status, watch time, quiz results, assignments and the certificate; their community posts and
// comments; their level. Read as the team member (RLS: course parts need Courses, community parts Community). The team's
// actions (mark a lesson complete, reset a lesson, reset a course) go through app.team_lesson_progress and
// app.team_reset_course, which check "Edit courses and give access", are audited and leave a contact note.

const rows = async <T>(tx: UserTx, q: ReturnType<typeof sql>): Promise<T[]> => (await tx.execute(q)) as unknown as T[];
/** A read the person can't make (no module) gives nothing rather than failing the page. */
const safe = async <T>(tx: UserTx, q: ReturnType<typeof sql>): Promise<T[]> => {
  try {
    return await tx.transaction(async (sp) => rows<T>(sp as unknown as UserTx, q));
  } catch {
    return [];
  }
};

export type MemberLesson = {
  id: string;
  title: string;
  hasVideo: boolean;
  completedAt: Date | null;
  /** Share of the video watched (0-100), null if never played. */
  percentWatched: number | null;
  secondsWatched: number;
  lastWatchedAt: Date | null;
  /** Best quiz score and whether any attempt passed; null without attempts. */
  quiz: { attempts: number; bestScore: number; passed: boolean } | null;
  /** The latest assignment submission's status (submitted, approved, changes_requested…), null without one. */
  assignment: string | null;
};

export type MemberCourse = {
  courseId: string;
  title: string;
  source: string;
  enrolledAt: Date;
  lastSeenAt: Date | null;
  lessonsDone: number;
  lessons: number;
  /** When the last lesson was done, if every lesson is. */
  completedAt: Date | null;
  secondsWatched: number;
  certificate: { code: string; issuedAt: Date } | null;
  modules: { id: string; title: string; done: number; lessons: MemberLesson[] }[];
};

export type MemberLearning = {
  contactId: string;
  name: string;
  email: string | null;
  team: boolean;
  courses: MemberCourse[];
  community: {
    groups: { id: string; name: string; joinedAt: Date }[];
    posts: { id: string; communityId: string; space: string; title: string | null; excerpt: string; createdAt: Date }[];
    comments: { id: string; postId: string; communityId: string; space: string; excerpt: string; createdAt: Date }[];
    postCount: number;
    commentCount: number;
    likesReceived: number;
  };
  points: number;
  level: number;
  /** Points needed for the next level, null at the top. */
  toNextLevel: number | null;
  activeDays: number;
  lastVisitAt: Date | null;
};

const excerpt = (s: string) => (s.length > 160 ? `${s.slice(0, 157).trimEnd()}…` : s);
const date = (d: string | null) => (d ? new Date(d) : null);

/** One contact's learning, or null if there's no such contact in the account. */
export async function memberLearning(tx: UserTx, subAccountId: string, contactId: string): Promise<MemberLearning | null> {
  if (!z.uuid().safeParse(contactId).success) return null;
  const [person] = await rows<{ id: string; name: string; email: string | null; team: boolean }>(tx, sql`
    select c.id, coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Contact') as name,
      c.email, c.team_user_id is not null as team
    from contacts c where c.sub_account_id = ${subAccountId} and c.id = ${contactId}`);
  if (!person) return null;

  const enrollments = await safe<{ id: string; course_id: string; title: string; source: string; enrolled_at: string; last_seen_at: string | null }>(tx, sql`
    select e.id, e.course_id, co.title, e.source, e.enrolled_at, e.last_seen_at
    from course_enrollments e join courses co on co.id = e.course_id
    where e.sub_account_id = ${subAccountId} and e.contact_id = ${contactId} and e.status = 'active'
    order by e.enrolled_at`);
  const ids = enrollments.map((e) => e.id);
  const courseIds = [...new Set(enrollments.map((e) => e.course_id))];
  const list = (xs: string[]) => sql.join(xs.map((x) => sql`${x}::uuid`), sql`, `);
  const lessons = courseIds.length
    ? await safe<{ id: string; course_id: string; module_id: string; module_title: string; title: string; has_video: boolean }>(tx, sql`
        select l.id, l.course_id, l.module_id, m.title as module_title, l.title, coalesce(btrim(l.video_url), '') <> '' as has_video
        from course_lessons l join course_modules m on m.id = l.module_id
        where l.sub_account_id = ${subAccountId} and l.course_id in (${list(courseIds)})
        order by m.position, m.created_at, l.position, l.created_at`)
    : [];
  const [done, watched, quizzes, assignments, certificates] = ids.length
    ? await Promise.all([
        safe<{ enrollment_id: string; lesson_id: string; completed_at: string }>(tx, sql`
          select enrollment_id, lesson_id, completed_at from lesson_progress where enrollment_id in (${list(ids)})`),
        safe<{ enrollment_id: string; lesson_id: string; percent_watched: number; seconds_watched: number; last_watched_at: string | null }>(tx, sql`
          select enrollment_id, lesson_id, percent_watched, seconds_watched, last_watched_at from lesson_watch_stats where enrollment_id in (${list(ids)})`),
        safe<{ enrollment_id: string; lesson_id: string; attempts: number; best: number; passed: boolean }>(tx, sql`
          select enrollment_id, lesson_id, count(*)::int as attempts, max(score)::int as best, bool_or(passed) as passed
          from quiz_attempts where enrollment_id in (${list(ids)}) group by enrollment_id, lesson_id`),
        safe<{ enrollment_id: string; lesson_id: string; status: string }>(tx, sql`
          select distinct on (enrollment_id, lesson_id) enrollment_id, lesson_id, status
          from assignment_submissions where enrollment_id in (${list(ids)}) order by enrollment_id, lesson_id, submitted_at desc`),
        safe<{ enrollment_id: string; code: string; issued_at: string }>(tx, sql`
          select enrollment_id, code, issued_at from course_certificates where enrollment_id in (${list(ids)})`),
      ])
    : [[], [], [], [], []];
  const key = (e: string, l: string) => `${e}:${l}`;
  const doneAt = new Map(done.map((d) => [key(d.enrollment_id, d.lesson_id), new Date(d.completed_at)]));
  const watch = new Map(watched.map((w) => [key(w.enrollment_id, w.lesson_id), w]));
  const quiz = new Map(quizzes.map((q) => [key(q.enrollment_id, q.lesson_id), q]));
  const assignment = new Map(assignments.map((a) => [key(a.enrollment_id, a.lesson_id), a.status]));

  const courses: MemberCourse[] = enrollments.map((e) => {
    const mine = lessons.filter((l) => l.course_id === e.course_id);
    const modules: MemberCourse["modules"] = [];
    for (const l of mine) {
      let m = modules.find((x) => x.id === l.module_id);
      if (!m) modules.push((m = { id: l.module_id, title: l.module_title, done: 0, lessons: [] }));
      const w = watch.get(key(e.id, l.id));
      const q = quiz.get(key(e.id, l.id));
      const completedAt = doneAt.get(key(e.id, l.id)) ?? null;
      if (completedAt) m.done++;
      m.lessons.push({
        id: l.id,
        title: l.title,
        hasVideo: l.has_video,
        completedAt,
        percentWatched: w ? Number(w.percent_watched) : null,
        secondsWatched: w ? Number(w.seconds_watched) : 0,
        lastWatchedAt: date(w?.last_watched_at ?? null),
        quiz: q ? { attempts: Number(q.attempts), bestScore: Number(q.best), passed: !!q.passed } : null,
        assignment: assignment.get(key(e.id, l.id)) ?? null,
      });
    }
    const all = modules.flatMap((m) => m.lessons);
    const finished = all.filter((l) => l.completedAt);
    const cert = certificates.find((c) => c.enrollment_id === e.id);
    return {
      courseId: e.course_id,
      title: e.title,
      source: e.source,
      enrolledAt: new Date(e.enrolled_at),
      lastSeenAt: date(e.last_seen_at),
      lessonsDone: finished.length,
      lessons: all.length,
      completedAt: all.length && finished.length === all.length ? new Date(Math.max(...finished.map((l) => l.completedAt!.getTime()))) : null,
      secondsWatched: all.reduce((n, l) => n + l.secondsWatched, 0),
      certificate: cert ? { code: cert.code, issuedAt: new Date(cert.issued_at) } : null,
      modules,
    };
  });

  const [groups, posts, comments, counts, visits] = await Promise.all([
    safe<{ id: string; name: string; joined_at: string }>(tx, sql`
      select x.id, x.name, m.joined_at from community_members m join communities x on x.id = m.community_id
      where m.sub_account_id = ${subAccountId} and m.contact_id = ${contactId} and m.status = 'active' order by x.kind, x.name`),
    safe<{ id: string; community_id: string; space: string; title: string | null; body: string; created_at: string }>(tx, sql`
      select p.id, p.community_id, x.name as space, p.title, p.body, p.created_at
      from community_posts p join communities x on x.id = p.community_id
      where p.sub_account_id = ${subAccountId} and p.author_contact_id = ${contactId} order by p.created_at desc limit 50`),
    safe<{ id: string; post_id: string; community_id: string; space: string; body: string; created_at: string }>(tx, sql`
      select k.id, k.post_id, p.community_id, x.name as space, k.body, k.created_at
      from community_comments k join community_posts p on p.id = k.post_id join communities x on x.id = p.community_id
      where k.sub_account_id = ${subAccountId} and k.author_contact_id = ${contactId} order by k.created_at desc limit 50`),
    safe<{ posts: number; comments: number; likes: number; lessons: number }>(tx, sql`
      select
        (select count(*)::int from community_posts p where p.sub_account_id = ${subAccountId} and p.author_contact_id = ${contactId}) as posts,
        (select count(*)::int from community_comments k where k.sub_account_id = ${subAccountId} and k.author_contact_id = ${contactId}) as comments,
        (select count(*)::int from community_likes l join community_posts p on p.id = l.post_id
          where l.sub_account_id = ${subAccountId} and p.author_contact_id = ${contactId} and l.contact_id <> ${contactId})
        + (select count(*)::int from community_comment_likes l join community_comments k on k.id = l.comment_id
          where l.sub_account_id = ${subAccountId} and k.author_contact_id = ${contactId} and l.contact_id <> ${contactId}) as likes,
        (select count(*)::int from lesson_progress lp join course_enrollments e on e.id = lp.enrollment_id
          where lp.sub_account_id = ${subAccountId} and e.contact_id = ${contactId}) as lessons`),
    safe<{ days: number; last: string | null }>(tx, sql`
      select count(*)::int as days, max(last_at) as last from portal_visits where sub_account_id = ${subAccountId} and contact_id = ${contactId}`),
  ]);
  const c = counts[0] ?? { posts: 0, comments: 0, likes: 0, lessons: 0 };
  const points = c.posts * POINTS_FOR.post + c.comments * POINTS_FOR.comment + c.likes * POINTS_FOR.likeReceived + c.lessons * POINTS_FOR.lesson;
  const level = levelFor(points);
  return {
    contactId: person.id,
    name: person.name,
    email: person.email,
    team: person.team,
    courses,
    community: {
      groups: groups.map((g) => ({ id: g.id, name: g.name, joinedAt: new Date(g.joined_at) })),
      posts: posts.map((p) => ({ id: p.id, communityId: p.community_id, space: p.space, title: p.title, excerpt: excerpt(p.body), createdAt: new Date(p.created_at) })),
      comments: comments.map((k) => ({ id: k.id, postId: k.post_id, communityId: k.community_id, space: k.space, excerpt: excerpt(k.body), createdAt: new Date(k.created_at) })),
      postCount: c.posts,
      commentCount: c.comments,
      likesReceived: c.likes,
    },
    points,
    level: level.level,
    toNextLevel: level.toNext,
    activeDays: visits[0]?.days ?? 0,
    lastVisitAt: date(visits[0]?.last ?? null),
  };
}

const progressError = (error: unknown): never => {
  if (isPermissionDenied(error)) throw new UserFacingError("Changing a member's progress needs \"Edit courses and give access\".");
  throw error;
};

/**
 * The team marks a lesson complete for a member (their required quiz or assignment is skipped) or resets it (its
 * completion, watch time and video position). False when the member doesn't have that course now.
 */
export async function teamLessonProgress(tx: UserTx, subAccountId: string, contactId: string, lessonId: string, action: "complete" | "reset"): Promise<boolean> {
  const ids = z.object({ contactId: z.uuid(), lessonId: z.uuid(), action: z.enum(["complete", "reset"]) }).parse({ contactId, lessonId, action });
  try {
    const [r] = await rows<{ ok: boolean }>(tx, sql`select app.team_lesson_progress(${subAccountId}, ${ids.contactId}, ${ids.lessonId}, ${ids.action}) as ok`);
    return !!r?.ok;
  } catch (error) {
    return progressError(error);
  }
}

/** The team resets a member's whole course. Returns how many lessons had been done, or null without the course. */
export async function teamResetCourse(tx: UserTx, subAccountId: string, contactId: string, courseId: string): Promise<number | null> {
  const ids = z.object({ contactId: z.uuid(), courseId: z.uuid() }).parse({ contactId, courseId });
  try {
    const [r] = await rows<{ n: number | null }>(tx, sql`select app.team_reset_course(${subAccountId}, ${ids.contactId}, ${ids.courseId}) as n`);
    return r?.n == null ? null : Number(r.n);
  } catch (error) {
    return progressError(error);
  }
}
