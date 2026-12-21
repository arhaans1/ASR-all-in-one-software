import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Community growth Track A (1493): the four new rules pay out (introduction, module and course finished, replay
 * watched), channel points replace the post points, the team gives custom actions, Join clicks and hand-marked
 * attendance count once, and the member's panel shows gated levels and the effort-only notice.
 */

let t: TestDb;
const u = {} as Record<"owner" | "viewer" | "stranger", string>;
let agencyId: string;
let subId: string;
let general: string;
let channel: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const q = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await q<T>(query))[0];
const call = async <T>(query: ReturnType<typeof sql>) => svc(async (tx) => (await tx.execute<{ r: T }>(sql`select ${query} as r`))[0]!.r);
const id = async (query: ReturnType<typeof sql>) => (await one<{ id: string }>(query))!.id;

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

async function member(email: string) {
  const c = await id(sql`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subId}, ${email.split("@")[0]}, 'Tester', ${email}) returning id`);
  await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${general}, ${c})`);
  return c;
}
const byRule = async (contact: string) =>
  Object.fromEntries(
    (await q<{ rule_key: string; pts: number }>(sql`select rule_key, sum(points)::int as pts from community_points_ledger where contact_id = ${contact} group by 1`)).map((r) => [r.rule_key, r.pts]),
  );
const post = (contact: string, ch: string = channel, body = "Hi") =>
  id(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${general}, ${ch}, ${contact}, ${body}) returning id`);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("ta-owner@example.com");
  u.viewer = await t.createUser("ta-viewer@example.com");
  u.stranger = await t.createUser("ta-stranger@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'ta-agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  await as(u.stranger, (tx) => tx.execute(sql`select app.create_agency('Other', 'ta-other')`));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.viewer, role: "user", modules: ["community"] });
  general = (await one<{ id: string }>(sql`select app.ensure_general_community(${subId}) as id`))!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${general}`);
  channel = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${general}, 'chat') returning id`);
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("posts", () => {
  it("pays intro_post for a member's very first post only, and post points as before", async () => {
    const m = await member("intro@example.com");
    const first = await post(m);
    expect(await byRule(m)).toEqual({ post: 2, intro_post: 5 });
    await post(m);
    expect(await byRule(m)).toEqual({ post: 4, intro_post: 5 });
    // Deleting the introduction takes back its post points; the introduction stays, and isn't paid again.
    await t.admin.execute(sql`delete from community_posts where id = ${first}`);
    await post(m);
    expect(await byRule(m)).toEqual({ post: 4, intro_post: 5 });
  });

  it("a channel rule pays its own points (with its cap) instead of the post points", async () => {
    const wins = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${general}, 'wins') returning id`);
    await as(u.owner, (tx) =>
      tx.execute(sql`insert into community_channel_points_rules (agency_id, sub_account_id, portal_id, channel_id, points, daily_cap) values (${agencyId}, ${subId}, ${subId}, ${wins}, 4, 6)`),
    );
    const m = await member("winner@example.com");
    await post(m); // their introduction, in #chat
    const p1 = await post(m, wins);
    await post(m, wins);
    await post(m, wins);
    expect(await byRule(m)).toEqual({ post: 2, intro_post: 5, [`channel:${wins}`]: 6 });
    // Deleting a post takes its channel points back.
    await t.admin.execute(sql`delete from community_posts where id = ${p1}`);
    expect((await byRule(m))[`channel:${wins}`]).toBe(2);
    // A rule that's off: the post points again.
    await t.admin.execute(sql`update community_channel_points_rules set enabled = false where channel_id = ${wins}`);
    await post(m, wins);
    expect((await byRule(m)).post).toBe(4);
  });

  it("a check-in channel with 0 points checks the member in, without double points", async () => {
    const daily = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${general}, 'daily') returning id`);
    await t.admin.execute(sql`insert into community_channel_points_rules (agency_id, sub_account_id, portal_id, channel_id, points, counts_as_checkin) values (${agencyId}, ${subId}, ${subId}, ${daily}, 0, true)`);
    const m = await member("checker@example.com");
    await post(m);
    await post(m, daily);
    await post(m, daily);
    expect(await call(sql`app.student_checkin(${subId}, ${m})`)).toMatchObject({ ok: true, new: false });
    expect(await byRule(m)).toEqual({ post: 2, intro_post: 5, daily_check_in: 1 });
  });
});

describe("lessons", () => {
  it("pays module_completed and course_completed once, and takes them back when a lesson is un-ticked", async () => {
    const course = await id(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Course', 'published') returning id`);
    const m1 = await id(sql`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subId}, ${course}, 'M1') returning id`);
    const m2 = await id(sql`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subId}, ${course}, 'M2') returning id`);
    const l1 = await id(sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title) values (${agencyId}, ${subId}, ${course}, ${m1}, 'L1') returning id`);
    const l2 = await id(sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title) values (${agencyId}, ${subId}, ${course}, ${m1}, 'L2') returning id`);
    const l3 = await id(sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title) values (${agencyId}, ${subId}, ${course}, ${m2}, 'L3') returning id`);
    const m = await member("learner@example.com");
    const e = await id(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${course}, ${m}) returning id`);
    const tick = (l: string) => t.admin.execute(sql`insert into lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id) values (${agencyId}, ${subId}, ${e}, ${l})`);
    await tick(l1);
    expect(await byRule(m)).toEqual({ lesson_completed: 1 });
    await tick(l2);
    expect(await byRule(m)).toEqual({ lesson_completed: 2, module_completed: 3 });
    await tick(l3);
    expect(await byRule(m)).toEqual({ lesson_completed: 3, module_completed: 6, course_completed: 10 });
    await t.admin.execute(sql`delete from lesson_progress where enrollment_id = ${e} and lesson_id = ${l2}`);
    expect(await byRule(m)).toEqual({ lesson_completed: 2, module_completed: 3, course_completed: 0 });
    // Ticked again: paid again (the net was taken back).
    await tick(l2);
    expect(await byRule(m)).toEqual({ lesson_completed: 3, module_completed: 6, course_completed: 10 });
  });
});

describe("custom point actions", () => {
  it("the team gives an enabled action (its points, its cap), as themselves", async () => {
    await as(u.owner, (tx) =>
      tx.execute(sql`insert into community_custom_point_actions (agency_id, sub_account_id, portal_id, action_key, label, points, daily_cap) values (${agencyId}, ${subId}, ${subId}, 'shared_win', 'Shared a win', 3, 5)`),
    );
    const m = await member("custom@example.com");
    const award = (user: string, key = "shared_win") => as(user, async (tx) => (await tx.execute<{ r: number }>(sql`select app.award_custom_action(${subId}, ${subId}, ${m}, ${key}, 'Great work') as r`))[0]!.r);
    expect(await award(u.owner)).toBe(3);
    expect(await award(u.owner)).toBe(2);
    expect(await award(u.owner)).toBe(0);
    expect(await byRule(m)).toEqual({ "custom:shared_win": 5 });
    expect(await one(sql`select note, created_by from community_points_ledger where contact_id = ${m} limit 1`)).toEqual({ note: "Great work", created_by: u.owner });
    // Counted by the custom_action step.
    expect(await call<boolean>(sql`app.level_requirement_met(${subId}, ${m}, 'custom_action', '{"action_key": "shared_win", "count": 2}'::jsonb)`)).toBe(true);
    // A team member with Community (who can moderate) may; a stranger may not; nor an unknown or switched-off action.
    expect(await award(u.viewer)).toBe(0);
    expect(await pgError(award(u.stranger))).toBe("42501");
    expect(await pgError(award(u.owner, "nope"))).toBe("P0002");
    await t.admin.execute(sql`update community_custom_point_actions set enabled = false where action_key = 'shared_win'`);
    expect(await pgError(award(u.owner))).toBe("22023");
    // anon can't call it.
    const grants = await one<{ anon: boolean }>(sql`select has_function_privilege('anon', 'app.award_custom_action(uuid, uuid, uuid, text, text)', 'execute') as anon`);
    expect(grants).toEqual({ anon: false });
  });
});

describe("attendance", () => {
  it("a Join click while a meeting-link event runs counts as attending, once", async () => {
    const ev = await id(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes, join_type, location)
      values (${agencyId}, ${subId}, ${general}, 'Zoom call', now() - interval '10 minutes', 60, 'link', 'https://zoom.us/j/123') returning id`);
    const later = await id(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes, join_type, location)
      values (${agencyId}, ${subId}, ${general}, 'Next week', now() + interval '7 days', 60, 'link', 'https://meet.google.com/abc') returning id`);
    const m = await member("joiner@example.com");
    expect(await call<string>(sql`app.student_event_join(${subId}, ${m}, ${ev})`)).toBe("https://zoom.us/j/123");
    expect(await call<string>(sql`app.student_event_join(${subId}, ${m}, ${ev})`)).toBe("https://zoom.us/j/123");
    expect(await one(sql`select source from community_event_attendance where event_id = ${ev} and contact_id = ${m}`)).toEqual({ source: "join_click" });
    expect(await byRule(m)).toEqual({ event_attended: 5 });
    // Clicking a week early only opens the link.
    expect(await call<string>(sql`app.student_event_join(${subId}, ${m}, ${later})`)).toBe("https://meet.google.com/abc");
    expect(await q(sql`select 1 from community_event_attendance where event_id = ${later}`)).toEqual([]);
    // Not a member of the group: nothing.
    const outsider = await id(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Out', 'out@example.com') returning id`);
    expect(await call<string | null>(sql`app.student_event_join(${subId}, ${outsider}, ${ev})`)).toBeNull();
  });

  it("the team marks attendance by hand for a real, started date and a member of the group; removing it takes the points back", async () => {
    const ev = await id(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes, join_type, location)
      values (${agencyId}, ${subId}, ${general}, 'Meet call', now() - interval '3 hours', 60, 'link', 'https://meet.google.com/xyz') returning id`);
    const at = (await one<{ s: string }>(sql`select starts_at::text as s from community_events where id = ${ev}`))!.s;
    const m = await member("marked@example.com");
    const mark = (contact: string, when: string = at, user = u.owner) =>
      as(user, (tx) =>
        tx.execute(sql`insert into community_event_attendance (agency_id, sub_account_id, event_id, contact_id, occurs_at, source, marked_by, note)
          values (${agencyId}, ${subId}, ${ev}, ${contact}, ${when}::timestamptz, 'manual', ${user}, 'On the call')`),
      );
    await mark(m);
    expect(await byRule(m)).toEqual({ event_attended: 5 });
    // A date the event didn't have, or one still to come.
    const n = await member("other@example.com");
    expect(await pgError(mark(n, new Date(Date.now() - 3600_000).toISOString()))).toBe("22023");
    const future = await id(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes, join_type, location)
      values (${agencyId}, ${subId}, ${general}, 'Soon', now() + interval '1 day', 60, 'link', 'https://meet.google.com/soon') returning id`);
    const soon = (await one<{ s: string }>(sql`select starts_at::text as s from community_events where id = ${future}`))!.s;
    expect(
      await pgError(
        as(u.owner, (tx) =>
          tx.execute(sql`insert into community_event_attendance (agency_id, sub_account_id, event_id, contact_id, occurs_at, source, marked_by)
            values (${agencyId}, ${subId}, ${future}, ${n}, ${soon}::timestamptz, 'manual', ${u.owner})`),
        ),
      ),
    ).toBe("22023");
    // Someone outside the group.
    const outsider = await id(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Out', 'out2@example.com') returning id`);
    expect(await pgError(mark(outsider))).toBe("22023");
    // Removing it takes the points back.
    await as(u.owner, (tx) => tx.execute(sql`delete from community_event_attendance where event_id = ${ev} and contact_id = ${m}`));
    expect(await byRule(m)).toEqual({ event_attended: 0 });
  });
});

describe("replays", () => {
  it("opening a replay through the portal records the watch and pays replay_watched once per event", async () => {
    const ev = await id(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes, join_type, location, replay_url)
      values (${agencyId}, ${subId}, ${general}, 'Recorded', now() - interval '1 day', 60, 'link', 'https://zoom.us/j/9', 'https://youtu.be/abc') returning id`);
    const m = await member("replay@example.com");
    expect(await call<string>(sql`app.student_replay_open(${subId}, ${m}, ${ev})`)).toBe("https://youtu.be/abc");
    expect(await call<string>(sql`app.student_replay_open(${subId}, ${m}, ${ev})`)).toBe("https://youtu.be/abc");
    expect(await byRule(m)).toEqual({ replay_watched: 2 });
    expect(await q(sql`select 1 from community_event_replay_watches where event_id = ${ev} and contact_id = ${m}`)).toHaveLength(1);
    const noReplay = await id(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes, join_type, location)
      values (${agencyId}, ${subId}, ${general}, 'None', now() - interval '1 day', 60, 'link', 'https://zoom.us/j/8') returning id`);
    expect(await call<string | null>(sql`app.student_replay_open(${subId}, ${m}, ${noReplay})`)).toBeNull();
  });
});

describe("the member's panel", () => {
  it("shows gated levels reached and the effort-only notice", async () => {
    const m = await member("panel@example.com");
    expect(await call<{ level: number; effort_only: boolean; effort_only_notice: string | null }>(sql`app.student_engagement(${subId}, ${m})`)).toMatchObject({
      level: 1,
      effort_only: false,
      effort_only_notice: null,
    });
    await t.admin.execute(sql`insert into community_levels (agency_id, sub_account_id, portal_id, level, name, min_points) values (${agencyId}, ${subId}, ${subId}, 1, 'Start', 0), (${agencyId}, ${subId}, ${subId}, 2, 'Go', 1000)`);
    const gated = await id(sql`insert into community_levels (agency_id, sub_account_id, portal_id, level, name, min_points, unlock_mode) values (${agencyId}, ${subId}, ${subId}, 3, 'Doer', 0, 'steps') returning id`);
    await t.admin.execute(sql`insert into community_level_requirements (agency_id, sub_account_id, portal_id, level_id, kind, config) values (${agencyId}, ${subId}, ${subId}, ${gated}, 'checkin_streak', '{"days": 1}'::jsonb)`);
    await call(sql`app.student_checkin(${subId}, ${m})`);
    await t.admin.execute(sql`insert into community_engagement_settings (agency_id, sub_account_id, portal_id, effort_only_mode, effort_only_notice)
      values (${agencyId}, ${subId}, ${subId}, true, 'We celebrate effort here.') on conflict (portal_id) do update set effort_only_mode = true, effort_only_notice = 'We celebrate effort here.'`);
    const panel = await call<{ level: number; level_name: string; next_level: { level: number } | null; effort_only: boolean; effort_only_notice: string }>(
      sql`app.student_engagement(${subId}, ${m})`,
    );
    expect(panel).toMatchObject({ level: 3, level_name: "Doer", effort_only: true, effort_only_notice: "We celebrate effort here." });
    // Already past level 2 by steps: no higher points-only level to show next.
    expect(panel.next_level).toBeNull();
  });
});
