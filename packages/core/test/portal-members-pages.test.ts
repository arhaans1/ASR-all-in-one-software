import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  courseAnalytics,
  createAgency,
  createCourse,
  createSubAccount,
  enrollByEmail,
  getCourse,
  learningOverview,
  listCourses,
  listPortalMembers,
  MEMBER_SORTS,
  normalPortalMember,
  portalMemberAccess,
  recordPortalVisit,
  setCommunityRole,
  setLessonDone,
  updateCourse,
  type MemberSort,
  type PortalMember,
  type PortalMemberFilters,
} from "../src";

// The Members table filtered, sorted and paged in the database, and course averages counted once per account
// (docs/COURSES.md "Members table"): the same numbers as each person's own.
const PEOPLE = 12;
let t: TestDb;
let owner: string;
let sub: string;
let people: string[];
let group: string;
/** Two courses with lessons (3 and 2) and one without. */
const courses: string[] = [];
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn, sub);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const members = (f: PortalMemberFilters = {}, max?: number, offset?: number) => as((tx) => listPortalMembers(tx, sub, f, new Date(), max, offset));
/** Lessons done in each course: person i does i % 4 of the first and i % 3 of the second. */
const done = (i: number) => [i % 4, i % 3] as const;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as0((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as0((tx) => createSubAccount(tx, { agencyId, name: "Arali" }));
  const scope = { agencyId, subAccountId: sub, userId: owner };
  const lessons: string[][] = [];
  for (const [title, n] of [["Clay", 3], ["Glaze", 2], ["Empty", 0]] as const) {
    const id = await as((tx) => createCourse(tx, scope, title));
    const moduleId = (await as((tx) => getCourse(tx, sub, id)))!.modules[0]!.id;
    lessons.push([]);
    for (let l = 0; l < n; l++) lessons.at(-1)!.push(await as((tx) => addLesson(tx, scope, id, moduleId, `Lesson ${l + 1}`)));
    await as((tx) => updateCourse(tx, sub, id, { title, description: "", coverImageUrl: "", status: "published" }));
    courses.push(id);
  }
  group = (await as((tx) => getCourse(tx, sub, courses[0]!)))!.group!.id;
  people = [];
  for (let i = 0; i < PEOPLE; i++) {
    const who = { email: `p${String(i).padStart(2, "0")}@example.com`, name: `Person ${String.fromCharCode(65 + ((i * 5) % PEOPLE))}` };
    const id = await as((tx) => enrollByEmail(tx, scope, courses[0]!, who));
    if (i % 2) await as((tx) => enrollByEmail(tx, scope, courses[1]!, who));
    if (i % 3 === 0) await as((tx) => enrollByEmail(tx, scope, courses[2]!, who));
    for (const l of lessons[0]!.slice(0, done(i)[0])) await service((tx) => setLessonDone(tx, sub, id, l, true));
    if (i % 2) for (const l of lessons[1]!.slice(0, done(i)[1])) await service((tx) => setLessonDone(tx, sub, id, l, true));
    if (i % 5 === 0) await service((tx) => recordPortalVisit(tx, sub, id));
    people.push(id);
  }
  // Seen and joined at different times, two never seen; one blocked, one moderator.
  await t.admin.execute(sql`update course_enrollments e set last_seen_at = case when x.n < 10 then now() - make_interval(days => x.n * 6) end, enrolled_at = now() - make_interval(days => 3 * x.n)
    from (select id, (row_number() over (order by email))::int - 1 as n from contacts where sub_account_id = ${sub} and email like 'p%') x where x.id = e.contact_id`);
  await t.admin.execute(sql`update community_members set joined_at = now() where sub_account_id = ${sub}`);
  // Blocked but still with access ("Remove and block" would take the access away too).
  await t.admin.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`);
    await tx.execute(sql`update contacts set portal_blocked_at = now() where id = ${people[1]!}`);
  });
  await as((tx) => setCommunityRole(tx, scope, group, [people[2]!], "moderator"));
});
const as0 = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);

afterAll(async () => {
  await t?.cleanup();
});

const value: Record<MemberSort, (m: PortalMember) => number | string | null> = {
  name: (m) => m.name.toLowerCase(),
  progress: (m) => m.progress,
  lessons: (m) => m.stats.lessonsCompleted,
  watch: (m) => m.stats.watchSeconds,
  activeDays: (m) => m.stats.activeDays,
  posts: (m) => m.stats.posts + m.stats.comments,
  level: (m) => m.stats.points,
  joined: (m) => m.stats.joinedAt?.getTime() ?? null,
  lastActive: (m) => m.lastActive?.getTime() ?? null,
};

describe("the members table's pages", () => {
  it("give everyone once, in one order, however they're cut", async () => {
    const all = await members();
    expect(all).toMatchObject({ matching: all.total, capped: false });
    expect(all.members).toHaveLength(all.total);
    expect(people.every((id) => all.members.some((m) => m.contactId === id))).toBe(true);
    const pages: string[] = [];
    for (let at = 0; at < all.total; at += 5) {
      const page = await members({}, 5, at);
      expect(page).toMatchObject({ total: all.total, matching: all.total, capped: at + 5 < all.total });
      pages.push(...page.members.map((m) => m.contactId));
    }
    expect(pages).toEqual(all.members.map((m) => m.contactId));
    // Past the end: nobody, with the counts still there.
    expect(await members({}, 5, 500)).toEqual({ members: [], total: all.total, matching: all.total, capped: false });
  });

  it.each(MEMBER_SORTS)("are sorted by %s both ways, blanks last, by the numbers the table shows", async (sort) => {
    for (const dir of ["asc", "desc"] as const) {
      const { members: list, total } = await members({ sort, dir });
      expect(list).toHaveLength(total);
      const values = list.map(value[sort]);
      const filled = values.filter((v) => v != null);
      expect(values.slice(filled.length).every((v) => v == null)).toBe(true);
      for (let i = 1; i < filled.length; i++) {
        const [a, b] = [filled[i - 1]!, filled[i]!];
        expect(typeof a === "number" && typeof b === "number" && Math.abs(a - b) < 1e-9 ? true : dir === "asc" ? a <= b : a >= b, `${sort} ${dir} ${i}`).toBe(true);
      }
    }
  });

  it("filter the whole portal, not the page, and say how many match", async () => {
    const all = (await members()).members;
    const month = Date.now() - 30 * 86_400_000;
    const cases: [PortalMemberFilters, (m: PortalMember) => boolean][] = [
      [{ q: "person c" }, (m) => m.name === "Person C"],
      [{ q: "P1" }, (m) => !!m.email?.includes("p1")],
      [{ course: courses[1] }, (m) => m.courses.some((c) => c.id === courses[1])],
      [{ group }, (m) => m.groups.some((g) => g.id === group)],
      [{ role: "team" }, (m) => m.team],
      [{ role: "member" }, (m) => !m.team],
      [{ role: "moderator" }, (m) => m.roles.length > 0],
      [{ notStarted: true }, (m) => m.courses.some((c) => c.total > 0) && m.stats.lessonsCompleted === 0],
      [{ inactive: true }, (m) => !m.lastActive || m.lastActive.getTime() < month],
      [{ joined: { from: new Date(Date.now() - 20 * 86_400_000) }, role: "member" }, (m) => !m.team && m.stats.joinedAt!.getTime() >= Date.now() - 20 * 86_400_000],
    ];
    for (const [f, keep] of cases) {
      const want = all.filter(keep).map((m) => m.contactId);
      const got = await members(f);
      expect(got.members.map((m) => m.contactId), JSON.stringify(f)).toEqual(want);
      expect(got).toMatchObject({ total: all.length, matching: want.length });
      expect(await members(f, 1), JSON.stringify(f)).toMatchObject({ matching: want.length, capped: want.length > 1 });
    }
    expect((await members({ role: "moderator" })).members.map((m) => m.contactId)).toEqual([people[2]]);
    // A percent sign or underscore is text, not a wildcard.
    expect((await members({ q: "%" })).matching).toBe(0);
  });

  it("one person's courses and groups for the panel are the ones the list has", async () => {
    const { members: all } = await members();
    for (const m of all) {
      expect(await as((tx) => portalMemberAccess(tx, sub, m.contactId)), m.name).toEqual({ courses: m.courses, groups: m.groups });
    }
    // Everyone is in the main community, listed first, with or without a membership row.
    const five = (await as((tx) => portalMemberAccess(tx, sub, people[5]!)))!;
    expect(five.groups[0]).toMatchObject({ kind: "general" });
    expect(five.courses.map((c) => [c.title, c.done, c.total])).toEqual([["Clay", done(5)[0], 3], ["Glaze", done(5)[1], 2]]);
  });

  it("the panel shows nothing for someone without access, or to a person outside the account", async () => {
    const [c] = (await t.admin.execute(sql`insert into contacts (agency_id, sub_account_id, first_name) select agency_id, id, 'Lead' from sub_accounts where id = ${sub} returning id`)) as unknown as { id: string }[];
    expect(await as((tx) => portalMemberAccess(tx, sub, c!.id))).toBeNull();
    const stranger = await t.createUser("stranger@example.com");
    expect(await withUser(t.admin, { sub: stranger }, (tx) => portalMemberAccess(tx, sub, people[0]!), sub)).toBeNull();
  });

  it("the everyday member to preview as is no team member, moderator or blocked person", async () => {
    const id = await as((tx) => normalPortalMember(tx, sub));
    expect(people).toContain(id);
    expect([people[1], people[2]]).not.toContain(id);
  });
});

describe("course averages", () => {
  it("are each student's own share of lessons done, averaged", async () => {
    const shares = people.map((_, i) => ({ first: done(i)[0] / 3, second: i % 2 ? done(i)[1] / 2 : null }));
    const average = (list: number[]) => list.reduce((a, b) => a + b, 0) / list.length;
    const first = average(shares.map((s) => s.first));
    const second = average(shares.flatMap((s) => (s.second == null ? [] : [s.second])));
    const list = await as((tx) => listCourses(tx, sub));
    const by = (id: string) => list.find((c) => c.id === id)!;
    expect(by(courses[0]!)).toMatchObject({ lessons: 3, students: PEOPLE });
    expect(by(courses[0]!).completion).toBeCloseTo(first, 9);
    expect(by(courses[1]!)).toMatchObject({ lessons: 2, students: PEOPLE / 2 });
    expect(by(courses[1]!).completion).toBeCloseTo(second, 9);
    expect(by(courses[2]!)).toMatchObject({ lessons: 0, students: PEOPLE / 3, completion: null });
    const o = await as((tx) => learningOverview(tx, sub));
    expect(o.averageCompletion).toBeCloseTo(average(shares.flatMap((s) => [s.first, ...(s.second == null ? [] : [s.second])])), 9);
    expect(o).toMatchObject({ courses: 3, publishedCourses: 3 });
    const report = await as((tx) => courseAnalytics(tx, sub));
    expect(report.find((c) => c.id === courses[0])).toMatchObject({ enrolled: PEOPLE, started: people.filter((_, i) => done(i)[0] > 0).length, completed: people.filter((_, i) => done(i)[0] === 3).length });
    expect(report.find((c) => c.id === courses[2])).toMatchObject({ enrolled: PEOPLE / 3, started: 0, completed: 0, averageProgress: null });
    // Each person's own progress: the average over their courses with lessons.
    const m = (await members()).members.find((x) => x.contactId === people[5])!;
    expect(m.progress).toBeCloseTo((done(5)[0] / 3 + done(5)[1] / 2) / 2, 9);
  });
});
