import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";

// Courses & Community → Analytics (docs/COURSES.md "Analytics", Phase 5b). Every read runs as the signed-in team member
// (RLS: Courses shows the course parts, Community the community parts). The team's own portal identity
// (contacts.team_user_id, source 'team') is never counted.

type Rows<T> = T[];
const rows = async <T>(tx: UserTx, q: ReturnType<typeof sql>): Promise<Rows<T>> => (await tx.execute(q)) as unknown as T[];
/** A read that a person without one of the modules can't make (RLS refusing a function, say) gives nothing. */
const safe = async <T>(tx: UserTx, q: ReturnType<typeof sql>): Promise<Rows<T>> => {
  try {
    return await tx.transaction(async (sp) => rows<T>(sp as unknown as UserTx, q));
  } catch {
    return [];
  }
};

/** Members of the portal: people with a course (not the team's own) or in a community, and when they first got in. */
const membersCte = (sub: string) => sql`
  m0 as (
    select e.contact_id, e.enrolled_at as since from public.course_enrollments e
      where e.sub_account_id = ${sub} and e.status = 'active' and e.source <> 'team'
    union all
    select cm.contact_id, cm.joined_at from public.community_members cm
      where cm.sub_account_id = ${sub} and cm.status = 'active' and cm.source <> 'team'
  ),
  members as (
    select m0.contact_id, min(m0.since) as since from m0
    join public.contacts c on c.id = m0.contact_id and c.team_user_id is null
    group by m0.contact_id
  )`;

export type LearningOverviewStats = {
  members: number;
  newMembers: number;
  newMembersBefore: number;
  active7: number;
  active30: number;
  activeBefore30: number;
  averageCompletion: number | null;
  /** The last 12 weeks (Monday on the account's clock): posts, comments and members who visited. */
  weeks: { week: string; posts: number; comments: number; visitors: number }[];
  /** Activity in the last 90 days by weekday (0 Monday … 6 Sunday) and hour, on the account's clock. */
  heatmap: number[][];
};

export async function learningOverviewStats(tx: UserTx, subAccountId: string, timeZone: string): Promise<LearningOverviewStats> {
  const tz = timeZone || "Asia/Kolkata";
  const [t] = await rows<{ members: number; new_members: number; new_before: number; active7: number; active30: number; active_before: number; average: number | null }>(tx, sql`
    with ${membersCte(subAccountId)},
    v as (select contact_id, day from public.portal_visits where sub_account_id = ${subAccountId} and day > (now() at time zone ${tz})::date - 60),
    per as (
      select e.id, (select count(*) from public.course_lessons l where l.course_id = e.course_id)::numeric as lessons,
        (select count(*) from public.lesson_progress p join public.course_lessons l on l.id = p.lesson_id where p.enrollment_id = e.id and l.course_id = e.course_id)::numeric as done
      from public.course_enrollments e join public.contacts c on c.id = e.contact_id and c.team_user_id is null
      where e.sub_account_id = ${subAccountId} and e.status = 'active' and e.source <> 'team'
    )
    select
      (select count(*)::int from members) as members,
      (select count(*)::int from members where since > now() - interval '30 days') as new_members,
      (select count(*)::int from members where since > now() - interval '60 days' and since <= now() - interval '30 days') as new_before,
      (select count(distinct v.contact_id)::int from v join members using (contact_id) where v.day > (now() at time zone ${tz})::date - 7) as active7,
      (select count(distinct v.contact_id)::int from v join members using (contact_id) where v.day > (now() at time zone ${tz})::date - 30) as active30,
      (select count(distinct v.contact_id)::int from v join members using (contact_id) where v.day <= (now() at time zone ${tz})::date - 30) as active_before,
      (select avg(least(done / lessons, 1))::float8 from per where lessons > 0) as average`);
  const weeks = await rows<{ week: string; posts: number; comments: number; visitors: number }>(tx, sql`
    with w as (
      select generate_series(date_trunc('week', now() at time zone ${tz})::date - 77, date_trunc('week', now() at time zone ${tz})::date, interval '7 days')::date as week
    )
    select w.week::text as week,
      (select count(*)::int from public.community_posts p where p.sub_account_id = ${subAccountId} and p.author_contact_id is not null
        and (p.created_at at time zone ${tz})::date >= w.week and (p.created_at at time zone ${tz})::date < w.week + 7) as posts,
      (select count(*)::int from public.community_comments c where c.sub_account_id = ${subAccountId} and c.author_contact_id is not null
        and (c.created_at at time zone ${tz})::date >= w.week and (c.created_at at time zone ${tz})::date < w.week + 7) as comments,
      (select count(distinct v.contact_id)::int from public.portal_visits v where v.sub_account_id = ${subAccountId} and v.day >= w.week and v.day < w.week + 7) as visitors
    from w order by w.week`);
  const cells = await rows<{ dow: number; hour: number; n: number }>(tx, sql`
    with a as (
      select p.created_at as at from public.community_posts p where p.sub_account_id = ${subAccountId} and p.author_contact_id is not null and p.created_at > now() - interval '90 days'
      union all
      select c.created_at from public.community_comments c where c.sub_account_id = ${subAccountId} and c.author_contact_id is not null and c.created_at > now() - interval '90 days'
      union all
      select p.completed_at from public.lesson_progress p join public.course_enrollments e on e.id = p.enrollment_id and e.source <> 'team'
        where p.sub_account_id = ${subAccountId} and p.completed_at > now() - interval '90 days'
      union all
      select v.first_at from public.portal_visits v where v.sub_account_id = ${subAccountId} and v.first_at > now() - interval '90 days'
    )
    select (extract(isodow from at at time zone ${tz})::int - 1) as dow, extract(hour from at at time zone ${tz})::int as hour, count(*)::int as n
    from a group by 1, 2`);
  const heatmap = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const c of cells) heatmap[c.dow]![c.hour] = Number(c.n);
  return {
    members: t?.members ?? 0,
    newMembers: t?.new_members ?? 0,
    newMembersBefore: t?.new_before ?? 0,
    active7: t?.active7 ?? 0,
    active30: t?.active30 ?? 0,
    activeBefore30: t?.active_before ?? 0,
    averageCompletion: t?.average == null ? null : Number(t.average),
    weeks: weeks.map((w) => ({ week: w.week, posts: Number(w.posts), comments: Number(w.comments), visitors: Number(w.visitors) })),
    heatmap,
  };
}

export type CourseAnalyticsRow = {
  id: string;
  title: string;
  status: string;
  enrolled: number;
  started: number;
  completed: number;
  /** Average share of lessons done (0-1), null without students or lessons. */
  averageProgress: number | null;
  /** Average days from getting the course to finishing it, for those who finished. */
  averageDaysToComplete: number | null;
  /** New students and completions in the last 30 days, and the 30 before. */
  enrolled30: number;
  enrolledBefore30: number;
  completed30: number;
  completedBefore30: number;
};

/** Every course's numbers (Analytics → Courses). Needs Courses (RLS); without it, nothing. */
export async function courseAnalytics(tx: UserTx, subAccountId: string): Promise<CourseAnalyticsRow[]> {
  const list = await safe<{
    id: string; title: string; status: string; enrolled: number; started: number; completed: number; average: number | null; days: number | null;
    enrolled30: number; enrolled_before: number; completed30: number; completed_before: number;
  }>(tx, sql`
    with per as (
      select e.course_id, e.enrolled_at,
        (select count(*) from public.course_lessons l where l.course_id = e.course_id)::numeric as lessons,
        (select count(*) from public.lesson_progress p join public.course_lessons l on l.id = p.lesson_id where p.enrollment_id = e.id and l.course_id = e.course_id)::numeric as done,
        (select max(p.completed_at) from public.lesson_progress p where p.enrollment_id = e.id) as last_done
      from public.course_enrollments e join public.contacts c on c.id = e.contact_id and c.team_user_id is null
      where e.sub_account_id = ${subAccountId} and e.status = 'active' and e.source <> 'team'
    ),
    f as (select *, lessons > 0 and done >= lessons as finished from per)
    select co.id, co.title, co.status,
      count(f.course_id)::int as enrolled,
      count(f.course_id) filter (where f.done > 0)::int as started,
      count(f.course_id) filter (where f.finished)::int as completed,
      avg(least(f.done / nullif(f.lessons, 0), 1))::float8 as average,
      avg(extract(epoch from f.last_done - f.enrolled_at) / 86400) filter (where f.finished)::float8 as days,
      count(f.course_id) filter (where f.enrolled_at > now() - interval '30 days')::int as enrolled30,
      count(f.course_id) filter (where f.enrolled_at > now() - interval '60 days' and f.enrolled_at <= now() - interval '30 days')::int as enrolled_before,
      count(f.course_id) filter (where f.finished and f.last_done > now() - interval '30 days')::int as completed30,
      count(f.course_id) filter (where f.finished and f.last_done > now() - interval '60 days' and f.last_done <= now() - interval '30 days')::int as completed_before
    from public.courses co left join f on f.course_id = co.id
    where co.sub_account_id = ${subAccountId}
    group by co.id, co.title, co.status, co.created_at
    order by count(f.course_id) desc, co.created_at`);
  return list.map((r) => ({
    id: r.id,
    title: r.title,
    status: r.status,
    enrolled: Number(r.enrolled),
    started: Number(r.started),
    completed: Number(r.completed),
    averageProgress: r.average == null ? null : Number(r.average),
    averageDaysToComplete: r.days == null ? null : Math.max(0, Number(r.days)),
    enrolled30: Number(r.enrolled30),
    enrolledBefore30: Number(r.enrolled_before),
    completed30: Number(r.completed30),
    completedBefore30: Number(r.completed_before),
  }));
}

export const COMPLETION_BANDS = ["0%", "1–25%", "26–50%", "51–75%", "76–99%", "100%"] as const;

export type CourseWatchReport = {
  /** Students with access now in each completion band (COMPLETION_BANDS order). */
  bands: number[];
  lessons: {
    id: string;
    title: string;
    moduleTitle: string;
    hasVideo: boolean;
    /** Students who completed it. */
    done: number;
    /** Students who played its video at all. */
    viewers: number;
    /** Average share watched by those viewers (0-100). */
    averageWatched: number | null;
    /** Viewers who watched at least 25, 50, 75 and 95% of it. */
    funnel: [number, number, number, number];
    /** Average minutes watched per viewer. */
    averageMinutes: number | null;
  }[];
};

/** One course's completion bands and per-lesson watch numbers (Analytics → Courses → a course). Needs Courses. */
export async function courseWatchReport(tx: UserTx, subAccountId: string, courseId: string): Promise<CourseWatchReport> {
  const bands = await safe<{ band: number; n: number }>(tx, sql`
    with per as (
      select (select count(*) from public.course_lessons l where l.course_id = e.course_id)::numeric as lessons,
        (select count(*) from public.lesson_progress p join public.course_lessons l on l.id = p.lesson_id where p.enrollment_id = e.id and l.course_id = e.course_id)::numeric as done
      from public.course_enrollments e join public.contacts c on c.id = e.contact_id and c.team_user_id is null
      where e.sub_account_id = ${subAccountId} and e.course_id = ${courseId} and e.status = 'active' and e.source <> 'team'
    ),
    pct as (select case when lessons = 0 then 0 else least(done / lessons, 1) * 100 end as p from per)
    select case when p = 0 then 0 when p <= 25 then 1 when p <= 50 then 2 when p <= 75 then 3 when p < 100 then 4 else 5 end as band, count(*)::int as n
    from pct group by 1`);
  const counts = [0, 0, 0, 0, 0, 0];
  for (const b of bands) counts[b.band] = Number(b.n);
  const lessons = await safe<{
    id: string; title: string; module_title: string; has_video: boolean; done: number; viewers: number; average: number | null;
    f25: number; f50: number; f75: number; f95: number; minutes: number | null;
  }>(tx, sql`
    with e as (
      select en.id from public.course_enrollments en join public.contacts c on c.id = en.contact_id and c.team_user_id is null
      where en.sub_account_id = ${subAccountId} and en.course_id = ${courseId} and en.status = 'active' and en.source <> 'team'
    )
    select l.id, l.title, m.title as module_title, coalesce(btrim(l.video_url), '') <> '' as has_video,
      (select count(*)::int from public.lesson_progress p join e on e.id = p.enrollment_id where p.lesson_id = l.id) as done,
      count(w.enrollment_id)::int as viewers,
      avg(w.percent_watched)::float8 as average,
      count(*) filter (where w.percent_watched >= 25)::int as f25,
      count(*) filter (where w.percent_watched >= 50)::int as f50,
      count(*) filter (where w.percent_watched >= 75)::int as f75,
      count(*) filter (where w.percent_watched >= 95)::int as f95,
      (avg(w.seconds_watched) / 60)::float8 as minutes
    from public.course_lessons l
    join public.course_modules m on m.id = l.module_id
    left join public.lesson_watch_stats w on w.lesson_id = l.id and w.enrollment_id in (select id from e)
    where l.course_id = ${courseId} and l.sub_account_id = ${subAccountId}
    group by l.id, l.title, m.title, m.position, m.created_at, l.position, l.created_at
    order by m.position, m.created_at, l.position, l.created_at`);
  return {
    bands: counts,
    lessons: lessons.map((l) => ({
      id: l.id,
      title: l.title,
      moduleTitle: l.module_title,
      hasVideo: l.has_video,
      done: Number(l.done),
      viewers: Number(l.viewers),
      averageWatched: l.average == null ? null : Number(l.average),
      funnel: [Number(l.f25), Number(l.f50), Number(l.f75), Number(l.f95)],
      averageMinutes: l.minutes == null ? null : Number(l.minutes),
    })),
  };
}

/**
 * A lesson's retention curve: for each hundredth of its video, the share of viewers (0-1) who watched that part, from
 * their coverage maps. Null when nobody has watched it. Needs Courses.
 */
export async function lessonRetention(tx: UserTx, subAccountId: string, lessonId: string): Promise<{ viewers: number; curve: number[] } | null> {
  const [r] = await safe<{ viewers: number; curve: number[] | null }>(tx, sql`
    with w as (
      select w.coverage from public.lesson_watch_stats w
      join public.course_enrollments e on e.id = w.enrollment_id and e.source <> 'team'
      where w.sub_account_id = ${subAccountId} and w.lesson_id = ${lessonId}
    )
    select (select count(*)::int from w) as viewers,
      (select array_agg(s order by i) from (
        select i, (select count(*) from w where substr(w.coverage, i, 1) = '1')::float8 / nullif((select count(*) from w), 0) as s
        from generate_series(1, 100) i) x) as curve`);
  if (!r || !r.viewers || !r.curve) return null;
  return { viewers: Number(r.viewers), curve: r.curve.map((v) => Number(v ?? 0)) };
}

export type CourseLessonProgress = {
  lessons: { id: string; title: string; moduleTitle: string }[];
  students: {
    contactId: string;
    name: string;
    email: string | null;
    enrolledAt: Date;
    /** Per lesson (same order as `lessons`): when they completed it, and the share of its video they watched (0-100). */
    cells: { completedAt: Date | null; watched: number | null }[];
  }[];
};

/**
 * A course's lesson-by-lesson progress for every student with access now (not the team), for "Export lesson progress"
 * on Analytics → Courses → a course. Needs Courses.
 */
export async function courseLessonProgress(tx: UserTx, subAccountId: string, courseId: string, max = 10_000): Promise<CourseLessonProgress> {
  const lessons = await safe<{ id: string; title: string; module_title: string }>(tx, sql`
    select l.id, l.title, m.title as module_title
    from public.course_lessons l join public.course_modules m on m.id = l.module_id
    where l.course_id = ${courseId} and l.sub_account_id = ${subAccountId}
    order by m.position, m.created_at, l.position, l.created_at`);
  const students = await safe<{ enrollment_id: string; contact_id: string; name: string; email: string | null; enrolled_at: string }>(tx, sql`
    select e.id as enrollment_id, c.id as contact_id,
      coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Contact') as name, c.email, e.enrolled_at
    from public.course_enrollments e join public.contacts c on c.id = e.contact_id and c.team_user_id is null
    where e.sub_account_id = ${subAccountId} and e.course_id = ${courseId} and e.status = 'active' and e.source <> 'team'
    order by e.enrolled_at, c.id
    limit ${max}`);
  const done = await safe<{ enrollment_id: string; lesson_id: string; completed_at: string }>(tx, sql`
    select p.enrollment_id, p.lesson_id, p.completed_at from public.lesson_progress p
    join public.course_enrollments e on e.id = p.enrollment_id
    where e.sub_account_id = ${subAccountId} and e.course_id = ${courseId} and e.status = 'active'`);
  const watched = await safe<{ enrollment_id: string; lesson_id: string; percent_watched: number }>(tx, sql`
    select w.enrollment_id, w.lesson_id, w.percent_watched from public.lesson_watch_stats w
    join public.course_enrollments e on e.id = w.enrollment_id
    where e.sub_account_id = ${subAccountId} and e.course_id = ${courseId} and e.status = 'active'`);
  const doneAt = new Map(done.map((d) => [`${d.enrollment_id}:${d.lesson_id}`, new Date(d.completed_at)]));
  const share = new Map(watched.map((w) => [`${w.enrollment_id}:${w.lesson_id}`, Number(w.percent_watched)]));
  return {
    lessons: lessons.map((l) => ({ id: l.id, title: l.title, moduleTitle: l.module_title })),
    students: students.map((s) => ({
      contactId: s.contact_id,
      name: s.name,
      email: s.email,
      enrolledAt: new Date(s.enrolled_at),
      cells: lessons.map((l) => ({ completedAt: doneAt.get(`${s.enrollment_id}:${l.id}`) ?? null, watched: share.get(`${s.enrollment_id}:${l.id}`) ?? null })),
    })),
  };
}
