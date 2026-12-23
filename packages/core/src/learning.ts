import { communityMembers, contacts, courseEnrollments, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { levelFor } from "./community";
import { getLevels, levelOf } from "./community-points";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";
import { GROUP_COURSE_RULE_LABEL, GROUP_COURSE_RULES, type GroupCourseRule } from "./group-course-rules";

/**
 * The "Courses & Community" area (docs/COURSES.md "Courses & Community area"): its Overview counts and "Needs
 * attention", and Members & access, one list of everyone in the portal. Everything is read as the signed-in person
 * (RLS): without the Courses module the course parts come back empty, without Community the community parts.
 */

type Scope = { agencyId: string; subAccountId: string; userId: string };
const rows = <T>(r: unknown) => r as T[];

export type LearningOverview = {
  /**
   * Everyone on the portal's Members tab (app.portal_people, 1160): people with active course access or an active group
   * membership, and the team's own portal profiles, so it matches the portal's Members count and About card.
   */
  members: number;
  /** How many of `members` are the team's own portal profiles. */
  teamMembers: number;
  /** Of `members`, those who opened the portal or a lesson, or posted or commented, in the last 7 days. */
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
    people: { members: number; team: number; active: number } | null;
  }>(
    await tx.execute(sql`
    with e as (
      select e.id, e.contact_id, e.course_id, e.last_seen_at from course_enrollments e join courses co on co.id = e.course_id
      where e.sub_account_id = ${subAccountId} and e.status = 'active' and e.source <> 'team' and app.in_portal(co.portal_id)
    ),
    m as (
      select m.contact_id from community_members m join communities x on x.id = m.community_id
      where m.sub_account_id = ${subAccountId} and m.status = 'active' and m.source <> 'team' and app.in_portal(x.portal_id)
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
      (select count(*)::int from courses where sub_account_id = ${subAccountId} and app.in_portal(portal_id)) as courses,
      (select count(*)::int from courses where sub_account_id = ${subAccountId} and status = 'published' and app.in_portal(portal_id)) as published,
      (select avg(least(done / total, 1))::float8 from per where total > 0) as average,
      (select count(*)::int from community_pending_posts w join communities x on x.id = w.community_id where w.sub_account_id = ${subAccountId} and app.in_portal(x.portal_id)) as waiting,
      (select count(*)::int from community_join_requests j join communities x on x.id = j.community_id where j.sub_account_id = ${subAccountId} and app.in_portal(x.portal_id)) as requests,
      (select count(*)::int from assignment_submissions a join course_lessons l on l.id = a.lesson_id join courses co on co.id = l.course_id
        where a.sub_account_id = ${subAccountId} and a.status = 'submitted' and app.in_portal(co.portal_id)) as assignments,
      (select count(*)::int from lesson_comments q join course_lessons l on l.id = q.lesson_id join courses co on co.id = l.course_id
        where q.sub_account_id = ${subAccountId} and app.in_portal(co.portal_id) and q.parent_id is null and q.author_contact_id is not null
        and not exists (select 1 from lesson_comments a where a.parent_id = q.id and a.author_user_id is not null)) as questions,
      exists (select 1 from communities where sub_account_id = ${subAccountId} and status = 'published' and app.in_portal(portal_id)) as community_live,
      exists (select 1 from community_posts p join communities x on x.id = p.community_id
        where p.sub_account_id = ${subAccountId} and x.kind = 'general' and p.author_user_id is not null and app.in_portal(x.portal_id)) as welcome,
      app.team_portal_counts(${subAccountId}) as people
  `),
  );
  // The same people as the portal's Members tab (app.portal_people); the older student-only count without access to it.
  const members = r?.people?.members ?? r?.members ?? 0;
  return {
    members,
    teamMembers: r?.people?.team ?? 0,
    activeThisWeek: r?.people?.active ?? r?.active ?? 0,
    courses: r?.courses ?? 0,
    publishedCourses: r?.published ?? 0,
    averageCompletion: r?.average == null ? null : Number(r.average),
    attention: { waitingPosts: r?.waiting ?? 0, joinRequests: r?.requests ?? 0, assignmentsToReview: r?.assignments ?? 0, unansweredQuestions: r?.questions ?? 0 },
    checklist: { coursePublished: (r?.published ?? 0) > 0, communityLive: !!r?.community_live, welcomePost: !!r?.welcome, firstMember: members > 0 },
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
  /** Latest of a portal page load, a course visit, a post or a comment. */
  lastActive: Date | null;
  stats: PortalMemberStats;
};

/** The Members table's counts (docs/COURSES.md "Members table"). Course numbers need Courses, community ones Community. */
export type PortalMemberStats = {
  coursesCompleted: number;
  /** Modules whose lessons are all done. */
  modulesCompleted: number;
  /** Lessons done in the courses they have now. */
  lessonsCompleted: number;
  /** Seconds of video watched (docs/COURSES.md "Watch time"). */
  watchSeconds: number;
  /** Days they opened the portal (docs/COURSES.md "Portal visits"). */
  activeDays: number;
  posts: number;
  comments: number;
  /** Likes on their posts and comments from other people. */
  likesReceived: number;
  /** Community level, from the same points as the portal's leaderboard. */
  level: number;
  points: number;
  /** When they first got a course or joined a group. */
  joinedAt: Date | null;
  lastPostAt: Date | null;
};

export const MEMBER_SORTS = ["lastActive", "name", "progress", "lessons", "watch", "activeDays", "posts", "level", "joined"] as const;
export type MemberSort = (typeof MEMBER_SORTS)[number];

export const portalMemberFilters = z.object({
  q: z.string().trim().max(200).optional().catch(undefined),
  group: z.uuid().optional().catch(undefined),
  course: z.uuid().optional().catch(undefined),
  role: z.enum(["member", "team", "moderator"]).optional().catch(undefined),
  /** Has course access but hasn't finished a lesson yet. */
  notStarted: z.boolean().optional().catch(undefined),
  /** Not seen in the portal or a course and no post or comment in 30 days. */
  inactive: z.boolean().optional().catch(undefined),
  /** Joined between these moments (`to` left out): the first course or group they got. */
  joined: z.object({ from: z.date().optional(), to: z.date().optional() }).optional().catch(undefined),
  sort: z.enum(MEMBER_SORTS).optional().catch(undefined),
  /** Sort direction; each column has its own default (names A to Z, numbers and dates highest first). */
  dir: z.enum(["asc", "desc"]).optional().catch(undefined),
});
export type PortalMemberFilters = z.infer<typeof portalMemberFilters>;

/** Most people the list loads; the page says when there are more. */
export const PORTAL_MEMBERS_MAX = 2000;
/** Most people the CSV export has. */
export const PORTAL_MEMBERS_EXPORT_MAX = 10_000;

/**
 * An everyday member to preview the portal as (docs/COURSES.md "Preview as member"): not the team, not blocked and with no
 * community role; someone with points first, then the most recently active. Null when there's none.
 */
export async function normalPortalMember(tx: UserTx, subAccountId: string): Promise<string | null> {
  const { members } = await listPortalMembers(tx, subAccountId);
  const seen = (m: PortalMember) => m.lastActive?.getTime() ?? 0;
  const [first] = members
    .filter((m) => !m.team && !m.blocked && !m.roles.length)
    .sort((a, b) => Number(b.stats.points > 0) - Number(a.stats.points > 0) || seen(b) - seen(a));
  return first?.contactId ?? null;
}

/**
 * Everyone in the portal: each contact with active course access or an active group membership, with their courses
 * (and lessons done), groups, progress and when they were last active. Team contacts are included with `team` (the
 * role filter tells them apart). Filters run here; `total` is before them.
 */
export async function listPortalMembers(
  tx: UserTx,
  subAccountId: string,
  filters: PortalMemberFilters = {},
  now = new Date(),
  max = PORTAL_MEMBERS_MAX,
): Promise<{ members: PortalMember[]; total: number; capped: boolean }> {
  const enrolled = rows<{ contact_id: string; course_id: string; title: string; source: string; last_seen_at: string | null; enrolled_at: string; done: number; total: number }>(
    await tx.execute(sql`
      select e.contact_id, e.course_id, co.title, e.source, e.last_seen_at, e.enrolled_at,
        (select count(*) from lesson_progress p join course_lessons l on l.id = p.lesson_id where p.enrollment_id = e.id and l.course_id = e.course_id)::int as done,
        (select count(*) from course_lessons l where l.course_id = e.course_id)::int as total
      from course_enrollments e join courses co on co.id = e.course_id
      where e.sub_account_id = ${subAccountId} and e.status = 'active' and app.in_portal(co.portal_id)
      order by co.title
      limit 20000
    `),
  );
  const grouped = rows<{ contact_id: string; community_id: string; name: string; kind: string; source: string; joined_at: string }>(
    await tx.execute(sql`
      select m.contact_id, m.community_id, x.name, x.kind, m.source, m.joined_at
      from community_members m join communities x on x.id = m.community_id
      where m.sub_account_id = ${subAccountId} and m.status = 'active' and app.in_portal(x.portal_id)
      order by x.kind, x.name
      limit 20000
    `),
  );
  // Without the community module RLS shows no roles.
  const roled = rows<{ contact_id: string; community_id: string; name: string; role: string }>(
    await tx.execute(sql`
      select r.contact_id, r.community_id, x.name, r.role
      from community_roles r join communities x on x.id = r.community_id
      where r.sub_account_id = ${subAccountId} and app.in_portal(x.portal_id)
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
  const stats = await memberStatsFor(tx, subAccountId);
  // Levels as the portal in view names and counts them (its own levels, else the default nine).
  const [scope] = rows<{ portal: string | null }>(await tx.execute(sql`select coalesce(app.current_portal(), app.portal_or_first(${subAccountId})) as portal`));
  const levels = scope?.portal ? (await getLevels(tx, subAccountId, scope.portal)).levels : null;
  // Everyone in the portal is in its main community, with or without a membership row (members join groups; the main
  // community is the portal's own), so it's listed with their groups.
  const [main] = scope?.portal
    ? rows<{ id: string; name: string }>(await tx.execute(sql`select x.id, x.name from communities x where x.sub_account_id = ${subAccountId} and x.portal_id = ${scope.portal} and x.kind = 'general' order by x.created_at limit 1`))
    : [];
  const monthAgo = now.getTime() - 30 * 86_400_000;
  const time = (d: string | null | undefined) => (d ? new Date(d).getTime() : null);
  const all: PortalMember[] = people.map((p) => {
    const mine = enrolled.filter((e) => e.contact_id === p.id);
    const own = grouped.filter((g) => g.contact_id === p.id);
    const groups = main && !own.some((g) => g.community_id === main.id) ? [{ contact_id: p.id, community_id: main.id, name: main.name, kind: "general", source: p.team ? "team" : "portal", joined_at: "" }, ...own] : own;
    const withLessons = mine.filter((e) => e.total > 0);
    const s = stats.get(p.id);
    const seen = [p.posted_at, s?.posted_at, s?.visited_at, ...mine.map((e) => e.last_seen_at)].map(time).filter((t): t is number => t != null);
    const joined = [...mine.map((e) => e.enrolled_at), ...own.map((g) => g.joined_at)].map(time).filter((t): t is number => t != null);
    const lessonsCompleted = mine.reduce((n, e) => n + Math.min(e.done, e.total), 0);
    // The points ledger's total (team profiles never earn), so the level matches the portal's.
    const points = s?.points ?? 0;
    return {
      contactId: p.id,
      name: p.name,
      email: p.email,
      team: p.team,
      blocked: p.blocked,
      courses: mine.map((e) => ({ id: e.course_id, title: e.title, source: e.source, done: Math.min(e.done, e.total), total: e.total })),
      groups: groups.map((g) => ({ id: g.community_id, name: g.name, kind: g.kind, source: g.source })),
      roles: roled.filter((r) => r.contact_id === p.id).map((r) => ({ communityId: r.community_id, name: r.name, role: r.role })),
      progress: withLessons.length ? withLessons.reduce((n, e) => n + Math.min(e.done / e.total, 1), 0) / withLessons.length : null,
      lastActive: seen.length ? new Date(Math.max(...seen)) : null,
      stats: {
        coursesCompleted: withLessons.filter((e) => e.done >= e.total).length,
        modulesCompleted: s?.modules ?? 0,
        lessonsCompleted,
        watchSeconds: s?.watch ?? 0,
        activeDays: s?.days ?? 0,
        posts: s?.posts ?? 0,
        comments: s?.comments ?? 0,
        likesReceived: s?.likes ?? 0,
        level: levels ? levelOf(levels, points) : levelFor(points).level,
        points,
        joinedAt: joined.length ? new Date(Math.min(...joined)) : null,
        lastPostAt: s?.posted_at ? new Date(s.posted_at) : null,
      },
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
    .filter((m) => !(filters.joined?.from || filters.joined?.to) || (!!m.stats.joinedAt && (!filters.joined.from || m.stats.joinedAt >= filters.joined.from) && (!filters.joined.to || m.stats.joinedAt < filters.joined.to)))
    .sort(memberOrder(filters.sort ?? "lastActive", filters.dir));
  return { members: members.slice(0, max), total: all.length, capped: members.length > max };
}

/** The Members table's sort: names A to Z by default, everything else highest (or latest) first; ties by name. */
function memberOrder(sort: MemberSort, dir: "asc" | "desc" | undefined) {
  const key = (m: PortalMember): number | string | null => {
    switch (sort) {
      case "name":
        return m.name.toLowerCase();
      case "progress":
        return m.progress;
      case "lessons":
        return m.stats.lessonsCompleted;
      case "watch":
        return m.stats.watchSeconds;
      case "activeDays":
        return m.stats.activeDays;
      case "posts":
        return m.stats.posts + m.stats.comments;
      case "level":
        return m.stats.points;
      case "joined":
        return m.stats.joinedAt?.getTime() ?? null;
      default:
        return m.lastActive?.getTime() ?? null;
    }
  };
  const sign = (dir ?? (sort === "name" ? "asc" : "desc")) === "asc" ? 1 : -1;
  return (a: PortalMember, b: PortalMember) => {
    const x = key(a);
    const y = key(b);
    // Empty values go last either way.
    if (x == null || y == null) return x == null && y == null ? a.name.localeCompare(b.name) : x == null ? 1 : -1;
    const c = typeof x === "string" ? x.localeCompare(String(y)) : x - (y as number);
    return c * sign || a.name.localeCompare(b.name);
  };
}

type StatRow = { contact_id: string; modules: number; lessons_ever: number; watch: number; days: number; visited_at: string | null; posts: number; comments: number; likes: number; posted_at: string | null; points: number | null };

/**
 * Per contact in the account: modules completed, lessons ever completed (for points), watch time, portal days, posts,
 * comments and likes received. One query read as the person (RLS): each part is empty without its module.
 */
async function memberStatsFor(tx: UserTx, subAccountId: string): Promise<Map<string, StatRow>> {
  const r = rows<StatRow>(
    await tx.execute(sql`
      with tz as (
        select coalesce((select nullif(s.timezone, '') from sub_accounts s where s.id = ${subAccountId}), 'Asia/Kolkata') as z
      ), modules as (
        select x.contact_id, count(*)::int as n from (
          select e.contact_id
          from course_enrollments e
          join course_lessons l on l.course_id = e.course_id
          left join lesson_progress p on p.enrollment_id = e.id and p.lesson_id = l.id
          where e.sub_account_id = ${subAccountId} and e.status = 'active'
          group by e.id, e.contact_id, l.module_id
          having count(*) = count(p.lesson_id)
        ) x group by x.contact_id
      ), lessons as (
        select e.contact_id, count(*)::int as n
        from lesson_progress p join course_enrollments e on e.id = p.enrollment_id
        where p.sub_account_id = ${subAccountId}
        group by e.contact_id
      ), watch as (
        select e.contact_id, sum(w.seconds_watched)::int as n
        from lesson_watch_stats w join course_enrollments e on e.id = w.enrollment_id
        where w.sub_account_id = ${subAccountId}
        group by e.contact_id
      ), visits as (
        select v.contact_id, max(v.last_at) as last
        from portal_visits v where v.sub_account_id = ${subAccountId}
        group by v.contact_id
      ), post_rows as (
        -- Posts and comments by the contact in the portal, and the team's own written in the app (by their login,
        -- author_user_id), counted for their team contact.
        select p.author_contact_id as contact_id, p.id, p.created_at
        from community_posts p where p.sub_account_id = ${subAccountId} and p.author_contact_id is not null
        union all
        select c.id, p.id, p.created_at
        from community_posts p join contacts c on c.sub_account_id = p.sub_account_id and c.team_user_id = p.author_user_id
        where p.sub_account_id = ${subAccountId} and p.author_contact_id is null and p.author_user_id is not null
      ), comment_rows as (
        select k.author_contact_id as contact_id, k.id, k.created_at
        from community_comments k where k.sub_account_id = ${subAccountId} and k.author_contact_id is not null
        union all
        select c.id, k.id, k.created_at
        from community_comments k join contacts c on c.sub_account_id = k.sub_account_id and c.team_user_id = k.author_user_id
        where k.sub_account_id = ${subAccountId} and k.author_contact_id is null and k.author_user_id is not null
      ), posts as (
        select contact_id, count(*)::int as n, max(created_at) as last from post_rows group by contact_id
      ), comments as (
        select contact_id, count(*)::int as n from comment_rows group by contact_id
      ), likes as (
        -- Reactions of any kind (a like, love, celebrate...) on their posts and comments from other people.
        select x.contact_id, count(*)::int as n from (
          select pr.contact_id from community_reactions r join post_rows pr on pr.id = r.post_id
          where r.sub_account_id = ${subAccountId} and r.contact_id <> pr.contact_id
          union all
          select cr.contact_id from community_reactions r join comment_rows cr on cr.id = r.comment_id
          where r.sub_account_id = ${subAccountId} and r.contact_id <> cr.contact_id
        ) x group by x.contact_id
      ), days as (
        -- Days with any activity, in the account's time zone: a portal visit, a post, a comment or a finished lesson
        -- (the team's own portal visits aren't recorded, so their posts count).
        select d.contact_id, count(distinct d.day)::int as n from (
          select v.contact_id, v.day from portal_visits v where v.sub_account_id = ${subAccountId}
          union all
          select contact_id, (created_at at time zone (select z from tz))::date from post_rows
          union all
          select contact_id, (created_at at time zone (select z from tz))::date from comment_rows
          union all
          select e.contact_id, (p.completed_at at time zone (select z from tz))::date
          from lesson_progress p join course_enrollments e on e.id = p.enrollment_id where p.sub_account_id = ${subAccountId}
        ) d group by d.contact_id
      ), points as (
        -- The points ledger's totals in the portal in view (docs/COMMUNITY.md "Points"), as the portal shows them.
        select t.contact_id, t.points from community_points_totals t
        where t.sub_account_id = ${subAccountId} and t.portal_id = coalesce(app.current_portal(), app.portal_or_first(${subAccountId}))
      ), ids as (
        select contact_id from modules union select contact_id from lessons union select contact_id from watch
        union select contact_id from visits union select contact_id from posts union select contact_id from comments
        union select contact_id from likes union select contact_id from days union select contact_id from points
      )
      select ids.contact_id,
        coalesce(modules.n, 0) as modules, coalesce(lessons.n, 0) as lessons_ever, coalesce(watch.n, 0) as watch,
        coalesce(days.n, 0) as days, visits.last as visited_at,
        coalesce(posts.n, 0) as posts, coalesce(comments.n, 0) as comments, coalesce(likes.n, 0) as likes, posts.last as posted_at,
        points.points as points
      from ids
      left join modules using (contact_id) left join lessons using (contact_id) left join watch using (contact_id)
      left join visits using (contact_id) left join posts using (contact_id) left join comments using (contact_id)
      left join likes using (contact_id) left join days using (contact_id) left join points using (contact_id)
    `),
  );
  return new Map(r.map((x) => [x.contact_id, x]));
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
  paid: "Buy now (shows the price)",
};
export { GROUP_COURSE_RULES, GROUP_COURSE_RULE_LABEL, type GroupCourseRule } from "./group-course-rules";

export type GroupCourse = {
  communityId: string;
  communityName: string;
  courseId: string;
  courseTitle: string;
  courseStatus: string;
  mode: GroupCourseMode;
  level: number | null;
  /** `included` only: days after joining, or the date ("YYYY-MM-DD") it opens. */
  afterDays: number | null;
  opensOn: string | null;
  rule: GroupCourseRule;
};

const groupCourseSelect = sql`select a.community_id, g.name as community_name, a.course_id, co.title as course_title, co.status as course_status, a.mode, a.level, a.after_days, a.opens_on::text as opens_on
  from community_course_access a join communities g on g.id = a.community_id join courses co on co.id = a.course_id`;
const toGroupCourse = (r: { community_id: string; community_name: string; course_id: string; course_title: string; course_status: string; mode: GroupCourseMode; level: number | null; after_days: number | null; opens_on: string | null }): GroupCourse => ({
  communityId: r.community_id,
  communityName: r.community_name,
  courseId: r.course_id,
  courseTitle: r.course_title,
  courseStatus: r.course_status,
  mode: r.mode,
  level: r.level,
  afterDays: r.after_days,
  opensOn: r.opens_on,
  rule: r.mode !== "included" ? r.mode : r.after_days != null ? "after_days" : r.opens_on ? "on_date" : "included",
});

/** How a group gives a course, in a few words ("Everyone in the group, 7 days after joining"). */
export function groupCourseRuleText(g: Pick<GroupCourse, "rule" | "level" | "afterDays" | "opensOn">) {
  if (g.rule === "after_days") return `Everyone in the group, ${g.afterDays} ${g.afterDays === 1 ? "day" : "days"} after joining`;
  if (g.rule === "on_date" && g.opensOn) return `Everyone in the group, from ${new Date(`${g.opensOn}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}`;
  if (g.rule === "level") return `Unlocks at level ${g.level}`;
  return GROUP_COURSE_RULE_LABEL[g.rule];
}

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
  /** null: the group no longer gives it. `after_days` and `on_date` give it to everyone in the group, later. */
  mode: z.enum(GROUP_COURSE_RULES).nullable(),
  level: z.coerce.number().int().min(2, "Pick a level from 2 to 20").max(20, "Pick a level from 2 to 20").nullable().optional(),
  afterDays: z.coerce.number().int().min(1, "Pick 1 to 365 days").max(365, "Pick 1 to 365 days").nullable().optional(),
  opensOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick a date").nullable().optional(),
});

/**
 * Sets how a group gives a course, or stops it (mode null). Turning on `included` gives the course to the group's members
 * now; taking it off removes it from those who had it only through the group (the database's triggers, 0930).
 */
export async function setGroupCourse(tx: UserTx, scope: Omit<Scope, "userId">, input: z.input<typeof groupCourseInput>): Promise<void> {
  const v = groupCourseInput.parse(input);
  const level = v.mode === "level" ? (v.level ?? null) : null;
  if (v.mode === "level" && level == null) throw new UserFacingError("Pick the level the course unlocks at (2 to 20).");
  const afterDays = v.mode === "after_days" ? (v.afterDays ?? null) : null;
  if (v.mode === "after_days" && afterDays == null) throw new UserFacingError("Enter how many days after joining the group (1 to 365).");
  const opensOn = v.mode === "on_date" ? (v.opensOn ?? null) : null;
  if (v.mode === "on_date" && !opensOn) throw new UserFacingError("Pick the date the course opens.");
  const mode: GroupCourseMode | null = v.mode === "after_days" || v.mode === "on_date" ? "included" : v.mode;
  try {
    if (!mode) {
      await tx.execute(sql`delete from community_course_access where community_id = ${v.communityId} and course_id = ${v.courseId} and sub_account_id = ${scope.subAccountId}`);
      return;
    }
    await tx.execute(sql`insert into community_course_access (agency_id, sub_account_id, community_id, course_id, mode, level, after_days, opens_on, position)
      values (${scope.agencyId}, ${scope.subAccountId}, ${v.communityId}, ${v.courseId}, ${mode}, ${level}, ${afterDays}, ${opensOn}::date,
        (select coalesce(max(position) + 1, 0) from community_course_access where community_id = ${v.communityId}))
      on conflict (community_id, course_id) do update set mode = excluded.mode, level = excluded.level, after_days = excluded.after_days, opens_on = excluded.opens_on`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Giving courses through a group needs \"Edit courses and give access\" and \"Moderate the community\".");
    if (hasPgCode(error, "22023")) throw new UserFacingError("That's the course's own group: everyone with the course is in it already.");
    throw error;
  }
}

export type StudentGroupCourse = {
  id: string;
  title: string;
  cover_image_url: string | null;
  mode: GroupCourseMode;
  level: number | null;
  /** When a scheduled course opens for this member (days after joining, or a date); null when straight away. */
  opens_at: string | null;
  has_access: boolean;
};

/** The portal's "Courses in this group" for a member of the group (withService, after the signed session). */
export async function studentGroupCourses(tx: UserTx, sub: string, contactId: string, communityId: string): Promise<StudentGroupCourse[]> {
  if (!/^[0-9a-f-]{36}$/i.test(communityId)) return [];
  const [r] = rows<{ r: StudentGroupCourse[] | null }>(await tx.execute(sql`select app.student_group_courses(${sub}, ${contactId}, ${communityId}) as r`));
  return r?.r ?? [];
}

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;

/** The jobs tick: gives scheduled group courses (days after joining, on a date) to members whose time has come. */
export async function runGroupCourseSchedule(run: Runner): Promise<{ given: number }> {
  const [r] = rows<{ n: number }>(await run((tx) => tx.execute(sql`select app.run_group_course_schedule() as n`)));
  return { given: Number(r?.n ?? 0) };
}

export type CourseProduct = { id: string; name: string; amount: number; currency: string };

/** Active products that sell a course ("Buy now"), as the person (RLS). */
export async function courseProducts(tx: UserTx, subAccountId: string, courseId: string): Promise<CourseProduct[]> {
  return rows<CourseProduct>(
    await tx.execute(sql`select id, name, amount, currency from products where sub_account_id = ${subAccountId} and course_id = ${courseId} and status = 'active' order by created_at`),
  );
}

/**
 * Makes a course private (docs/COURSES.md "Who gets a course"): no group gives it, shows it or unlocks it, and no
 * community level opens it, so only people the team adds (or who buy through a link, a subscription or an
 * automation) get it. Members who have it keep it, except what a group gave them (taken away as when a group stops
 * giving it). Written as the person (RLS).
 */
export async function makeCoursePrivate(tx: UserTx, subAccountId: string, courseId: string): Promise<void> {
  try {
    await tx.execute(sql`delete from community_course_access where sub_account_id = ${subAccountId} and course_id = ${courseId}`);
    await tx.execute(sql`update courses set unlock_level = null where sub_account_id = ${subAccountId} and id = ${courseId}`);
    // RLS skips rows the person can't change, so check that nothing is left.
    const [left] = rows<{ n: number }>(
      await tx.execute(sql`select (select count(*) from community_course_access where course_id = ${courseId})::int + (select count(*) from courses where id = ${courseId} and unlock_level is not null)::int as n`),
    );
    if (left && left.n > 0) throw new UserFacingError("Making a course private needs \"Edit courses and give access\" and \"Moderate the community\".");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (isPermissionDenied(error)) throw new UserFacingError("Making a course private needs \"Edit courses and give access\" and \"Moderate the community\".");
    throw error;
  }
}
