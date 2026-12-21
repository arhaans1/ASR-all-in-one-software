import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * "Courses in this group" (0932/0933, docs/COURSES.md "Courses in a group"): a group gives a course to its members
 * (`included`, enrolments with source "group" that follow membership), unlocks it from a level (`level`) or shows it
 * with its price (`paid`). Leaving the group takes only what the group gave.
 */

let t: TestDb;
const u = {} as Record<"owner" | "helper" | "moderator", string>;
let agencyId: string;
let subId: string;
let courseA: string;
let courseB: string;
let groupX: string;
let groupY: string;
let student: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const q = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await q<T>(query))[0];

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

const enrolment = (contactId: string, courseId: string) =>
  one<{ status: string; source: string }>(sql`select status, source from course_enrollments where contact_id = ${contactId} and course_id = ${courseId}`);
const join = (communityId: string, contactId: string, source = "manual") =>
  t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id, source) values (${agencyId}, ${subId}, ${communityId}, ${contactId}, ${source})
    on conflict (community_id, contact_id) do update set status = 'active'`);
const leave = (communityId: string, contactId: string) =>
  t.admin.execute(sql`update community_members set status = 'removed' where community_id = ${communityId} and contact_id = ${contactId}`);
const give = (communityId: string, courseId: string, mode = "included", level: number | null = null) =>
  as(u.owner, (tx) => tx.execute(sql`insert into community_course_access (agency_id, sub_account_id, community_id, course_id, mode, level)
    values (${agencyId}, ${subId}, ${communityId}, ${courseId}, ${mode}, ${level})`));

async function newContact(email: string) {
  return (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'S', ${email}) returning id`))!.id;
}
async function newGroup(name: string) {
  return (await one<{ id: string }>(
    sql`insert into communities (agency_id, sub_account_id, name, kind, status) values (${agencyId}, ${subId}, ${name}, 'group', 'published') returning id`,
  ))!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("owner@example.com");
  u.helper = await t.createUser("helper@example.com");
  u.moderator = await t.createUser("moderator@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.helper, role: "user", modules: ["community"] });
  courseA = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'A', 'published') returning id`))!.id;
  courseB = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'B', 'published') returning id`))!.id;
  groupX = await newGroup("X");
  groupY = await newGroup("Y");
  student = await newContact("student@example.com");
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community_course_access", () => {
  it("RLS: read with Courses or Community, write needs courses.edit and community.moderate; audited", async () => {
    expect(await as(u.helper, async (tx) => (await tx.execute(sql`select * from community_course_access`)).length)).toBe(0);
    // A team member with Community only (no "Edit courses and give access") can't give courses through a group.
    expect(await pgError(as(u.helper, (tx) => tx.execute(sql`insert into community_course_access (agency_id, sub_account_id, community_id, course_id)
      values (${agencyId}, ${subId}, ${groupX}, ${courseA})`)))).toBe("42501");
    await give(groupX, courseA);
    expect(await as(u.helper, async (tx) => (await tx.execute(sql`select * from community_course_access`)).length)).toBe(1);
    const audit = await one<{ n: number }>(sql`select count(*)::int as n from audit_log where entity_type = 'community_course_access' and action = 'insert'`);
    expect(audit!.n).toBe(1);
  });

  it("a course's own group can't also give it; levels must be 2 to 20 and only with mode level", async () => {
    const own = (await one<{ id: string }>(sql`select id from communities where course_id = ${courseB}`))!.id;
    expect(await pgError(give(own, courseB))).toBe("22023");
    expect(await pgError(give(groupY, courseB, "level", null))).toBe("23514");
    expect(await pgError(give(groupY, courseB, "included", 3))).toBe("23514");
    expect(await pgError(give(groupY, courseB, "level", 21))).toBe("23514");
    expect(await pgError(give(groupY, courseB, "level", 1))).toBe("23514");
  });

  it("joining an included group gives the course; leaving takes only what the group gave", async () => {
    await join(groupX, student);
    expect(await enrolment(student, courseA)).toEqual({ status: "active", source: "group" });
    await leave(groupX, student);
    expect(await enrolment(student, courseA)).toEqual({ status: "revoked", source: "group" });
    // Bought it while in the group: the purchase takes over, so leaving the group keeps it.
    await join(groupX, student);
    await t.admin.execute(sql`select app.grant_course(${courseA}, ${student}, 'payment')`);
    expect(await enrolment(student, courseA)).toEqual({ status: "active", source: "payment" });
    await leave(groupX, student);
    expect(await enrolment(student, courseA)).toEqual({ status: "active", source: "payment" });
  });

  it("access from a purchase isn't touched, and another group that includes the course keeps it", async () => {
    const buyer = await newContact("buyer@example.com");
    await t.admin.execute(sql`select app.grant_course(${courseA}, ${buyer}, 'payment')`);
    await join(groupX, buyer);
    await leave(groupX, buyer);
    expect(await enrolment(buyer, courseA)).toEqual({ status: "active", source: "payment" });

    const both = await newContact("both@example.com");
    const groupZ = await newGroup("Z");
    await give(groupZ, courseA);
    await join(groupX, both);
    await join(groupZ, both);
    await leave(groupX, both);
    expect(await enrolment(both, courseA)).toEqual({ status: "active", source: "group" });
    await leave(groupZ, both);
    expect(await enrolment(both, courseA)).toEqual({ status: "revoked", source: "group" });
  });

  it("including a course later gives it to the members; taking it off removes it from those who had it only from the group", async () => {
    const member = await newContact("member@example.com");
    const buyer = await newContact("buyer2@example.com");
    await join(groupY, member);
    await join(groupY, buyer);
    await t.admin.execute(sql`select app.grant_course(${courseB}, ${buyer}, 'payment')`);
    expect(await enrolment(member, courseB)).toBeUndefined();
    await give(groupY, courseB);
    expect(await enrolment(member, courseB)).toEqual({ status: "active", source: "group" });
    // Changed to paid: nothing given, the group's access goes.
    await as(u.owner, (tx) => tx.execute(sql`update community_course_access set mode = 'paid' where community_id = ${groupY} and course_id = ${courseB}`));
    expect(await enrolment(member, courseB)).toEqual({ status: "revoked", source: "group" });
    expect(await enrolment(buyer, courseB)).toEqual({ status: "active", source: "payment" });
    // Back to included, then removed.
    await as(u.owner, (tx) => tx.execute(sql`update community_course_access set mode = 'included' where community_id = ${groupY} and course_id = ${courseB}`));
    expect(await enrolment(member, courseB)).toEqual({ status: "active", source: "group" });
    await as(u.owner, (tx) => tx.execute(sql`delete from community_course_access where community_id = ${groupY} and course_id = ${courseB}`));
    expect(await enrolment(member, courseB)).toEqual({ status: "revoked", source: "group" });
  });

  it("the team's own membership gives nothing through the group", async () => {
    const teamContact = await newContact("team@example.com");
    await join(groupX, teamContact, "team");
    expect(await enrolment(teamContact, courseA)).toBeUndefined();
  });

  it("level: the group's members can unlock it from the group's level; the portal lists the group's courses", async () => {
    const courseC = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'C', 'published') returning id`))!.id;
    const groupL = await newGroup("L");
    await give(groupL, courseC, "level", 2);
    const learner = await newContact("learner@example.com");
    await join(groupL, learner);
    const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
    const unlocks = await svc(async (tx) => (await tx.execute<{ r: { level: number; courses: Record<string, number> } }>(sql`select app.student_level_unlocks(${subId}, ${learner}) as r`))[0]!.r);
    expect(unlocks.courses[courseC]).toBe(2);
    expect(unlocks.level).toBe(1);
    expect(await svc(async (tx) => (await tx.execute<{ r: string }>(sql`select app.student_unlock_course(${subId}, ${learner}, ${courseC}) as r`))[0]!.r)).toBe("level");
    // Five points (level 2): two posts and a comment.
    const channel = (await one<{ id: string }>(sql`select id from community_channels where community_id = ${groupL} and not team_only limit 1`))?.id
      ?? (await one<{ id: string }>(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${groupL}, 'General') returning id`))!.id;
    for (let i = 0; i < 3; i++) {
      await t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${groupL}, ${channel}, ${learner}, ${`post ${i}`})`);
    }
    expect(await svc(async (tx) => (await tx.execute<{ r: string }>(sql`select app.student_unlock_course(${subId}, ${learner}, ${courseC}) as r`))[0]!.r)).toBe("unlocked");
    expect(await enrolment(learner, courseC)).toEqual({ status: "active", source: "level" });
    // Someone outside the group can't.
    const outsider = await newContact("outside@example.com");
    await t.admin.execute(sql`select app.grant_course(${courseA}, ${outsider}, 'payment')`);
    expect(await svc(async (tx) => (await tx.execute<{ r: string }>(sql`select app.student_unlock_course(${subId}, ${outsider}, ${courseC}) as r`))[0]!.r)).toBe("none");

    const list = await svc(async (tx) => (await tx.execute<{ r: { id: string; mode: string; level: number | null; has_access: boolean }[] | null }>(sql`select app.student_group_courses(${subId}, ${learner}, ${groupL}) as r`))[0]!.r);
    expect(list).toEqual([expect.objectContaining({ id: courseC, mode: "level", level: 2, has_access: true })]);
    expect(await svc(async (tx) => (await tx.execute<{ r: unknown }>(sql`select app.student_group_courses(${subId}, ${outsider}, ${groupL}) as r`))[0]!.r)).toBeNull();
  });

  it("is not readable by the signed-out portal role or callable by people", async () => {
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.student_group_courses(${subId}, ${student}, ${groupX})`)))).toBe("42501");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.grant_group_course(${courseA}, ${student})`)))).toBe("42501");
  });
});

describe("scheduled group courses (0996/0997, docs/COURSES.md \"Who gets a course\")", () => {
  const tick = () => withService(t.admin, async (tx) => (await tx.execute<{ n: number }>(sql`select app.run_group_course_schedule() as n`))[0]!.n);
  const schedule = (communityId: string, courseId: string, set: { after_days?: number | null; opens_on?: string | null }) =>
    as(u.owner, (tx) => tx.execute(sql`insert into community_course_access (agency_id, sub_account_id, community_id, course_id, mode, after_days, opens_on)
      values (${agencyId}, ${subId}, ${communityId}, ${courseId}, 'included', ${set.after_days ?? null}, ${set.opens_on ?? null}::date)
      on conflict (community_id, course_id) do update set mode = 'included', after_days = excluded.after_days, opens_on = excluded.opens_on`));
  const joinedDaysAgo = (communityId: string, contactId: string, days: number) =>
    t.admin.execute(sql`update community_members set joined_at = now() - make_interval(days => ${days}) where community_id = ${communityId} and contact_id = ${contactId}`);

  it("days after joining: nothing at first, the tick gives it once the days have passed", async () => {
    const g = await newGroup("Drip group");
    const c = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Later', 'published') returning id`))!.id;
    const early = await newContact("early@example.com");
    const fresh = await newContact("fresh@example.com");
    await join(g, early);
    await joinedDaysAgo(g, early, 10);
    // Setting the rule gives it at once to members already past it.
    await schedule(g, c, { after_days: 7 });
    expect(await enrolment(early, c)).toEqual({ status: "active", source: "group" });
    // A new member waits.
    await join(g, fresh);
    expect(await enrolment(fresh, c)).toBeUndefined();
    expect(await tick()).toBe(0);
    // The portal shows when it opens.
    const [list] = await q<{ r: { opens_at: string | null; has_access: boolean }[] }>(sql`select app.student_group_courses(${subId}, ${fresh}, ${g}) as r`);
    expect(list!.r[0]!.has_access).toBe(false);
    expect(new Date(list!.r[0]!.opens_at!).getTime()).toBeGreaterThan(Date.now() + 6.9 * 86_400_000);
    // Seven days on, the tick gives it, once.
    await joinedDaysAgo(g, fresh, 7);
    expect(await tick()).toBe(1);
    expect(await enrolment(fresh, c)).toEqual({ status: "active", source: "group" });
    expect(await tick()).toBe(0);
    // The team takes it away afterwards: the tick doesn't give it back.
    await t.admin.execute(sql`update course_enrollments set status = 'revoked', updated_at = now() where contact_id = ${fresh} and course_id = ${c}`);
    expect(await tick()).toBe(0);
    // Leaving takes it; coming back (joined long ago) gives it straight back.
    await leave(g, early);
    expect(await enrolment(early, c)).toMatchObject({ status: "revoked" });
    await join(g, early);
    expect(await enrolment(early, c)).toMatchObject({ status: "active" });
  });

  it("on a date: everyone gets it from that date; another group counts only once it has opened", async () => {
    const g1 = await newGroup("Cohort 1");
    const g2 = await newGroup("Cohort 2");
    const c = (await one<{ id: string }>(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Launch', 'published') returning id`))!.id;
    const s = await newContact("dated@example.com");
    await join(g1, s);
    await join(g2, s);
    await schedule(g1, c, { opens_on: "2099-01-01" });
    expect(await enrolment(s, c)).toBeUndefined();
    await schedule(g2, c, {});
    expect(await enrolment(s, c)).toEqual({ status: "active", source: "group" });
    // Leaving the group that gave it: the other group hasn't opened yet, so it goes.
    await leave(g2, s);
    expect(await enrolment(s, c)).toMatchObject({ status: "revoked" });
    // Once the date has come, the tick gives it.
    await schedule(g1, c, { opens_on: new Date(Date.now() - 86_400_000).toISOString().slice(0, 10) });
    expect(await enrolment(s, c)).toMatchObject({ status: "active" });
  });

  it("the rule is checked: only for everyone-in-the-group, days 1-365, not both", async () => {
    const g = await newGroup("Checks");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_course_access (agency_id, sub_account_id, community_id, course_id, mode, level, after_days) values (${agencyId}, ${subId}, ${g}, ${courseA}, 'level', 3, 5)`)))).toBe("23514");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_course_access (agency_id, sub_account_id, community_id, course_id, mode, after_days) values (${agencyId}, ${subId}, ${g}, ${courseA}, 'included', 0)`)))).toBe("23514");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_course_access (agency_id, sub_account_id, community_id, course_id, mode, after_days, opens_on) values (${agencyId}, ${subId}, ${g}, ${courseA}, 'included', 5, '2030-01-01')`)))).toBe("23514");
  });

  it("only the jobs runner runs the schedule", async () => {
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.run_group_course_schedule()`)))).toBe("42501");
  });
});
