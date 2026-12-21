import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Community growth groundwork (1490-1492): hybrid and paid-programme levels, the new points rules, channel points and
 * one daily check-in across the button, a check-in channel and mini apps, replays watched, hand-marked attendance,
 * points rewards and locks, the member journey and mini apps. Same-portal checks, who may read and change it all
 * (anon nothing), and that members' existing points and levels don't move.
 */

let t: TestDb;
const u = {} as Record<"owner" | "viewer" | "stranger", string>;
let agencyId: string;
let subId: string;
let general: string;
let channel: string;
let course: string;
let mod: string;
let lesson: string;
let otherPortal: string;
let otherChannel: string;
let basic: string;
let pro: string;
let otherTier: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const q = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await q<T>(query))[0];
const call = async <T>(query: ReturnType<typeof sql>) => svc(async (tx) => (await tx.execute<{ r: T }>(sql`select ${query} as r`))[0]!.r);
const id = async (query: ReturnType<typeof sql>) => (await one<{ id: string }>(query))!.id;
const rows = (user: string, query: ReturnType<typeof sql>) => as(user, (tx) => tx.execute(query)).then((r) => [...r].length);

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
const total = async (contact: string) =>
  (await one<{ points: number }>(sql`select points from community_points_totals where portal_id = ${subId} and contact_id = ${contact}`))?.points ?? 0;
const level = (contact: string) => call<number>(sql`app.member_level(${subId}, ${contact})`);
const addLevel = (lvl: number, minPoints: number, extra: ReturnType<typeof sql> = sql`'points', null`) =>
  id(sql`insert into community_levels (agency_id, sub_account_id, portal_id, level, name, min_points, unlock_mode, required_tier_id)
    values (${agencyId}, ${subId}, ${subId}, ${lvl}, ${"L" + lvl}, ${minPoints}, ${extra}) returning id`);
const addRequirement = (levelId: string, kind: string, config: object) =>
  t.admin.execute(sql`insert into community_level_requirements (agency_id, sub_account_id, portal_id, level_id, kind, config)
    values (${agencyId}, ${subId}, ${subId}, ${levelId}, ${kind}, ${JSON.stringify(config)}::jsonb)`);
const ledger = (contact: string, points: number) =>
  t.admin.execute(sql`insert into community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, points, source_type, source_id, day)
    values (${agencyId}, ${subId}, ${subId}, ${contact}, 'post', ${points}, 'test', gen_random_uuid(), current_date)`);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("grow-owner@example.com");
  u.viewer = await t.createUser("grow-viewer@example.com");
  u.stranger = await t.createUser("grow-stranger@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'grow-agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  await as(u.stranger, (tx) => tx.execute(sql`select app.create_agency('Other', 'grow-other')`));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.viewer, role: "user", modules: ["community"] });
  general = (await one<{ id: string }>(sql`select app.ensure_general_community(${subId}) as id`))!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${general}`);
  channel = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${general}, 'chat') returning id`);
  course = await id(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Course', 'published') returning id`);
  mod = await id(sql`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subId}, ${course}, 'M') returning id`);
  lesson = await id(sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title) values (${agencyId}, ${subId}, ${course}, ${mod}, 'L1') returning id`);
  otherPortal = await id(sql`insert into portals (agency_id, sub_account_id, name) values (${agencyId}, ${subId}, 'Second') returning id`);
  const elsewhere = await id(sql`insert into communities (agency_id, sub_account_id, portal_id, name, kind, status) values (${agencyId}, ${subId}, ${otherPortal}, 'Elsewhere', 'group', 'published') returning id`);
  otherChannel = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${elsewhere}, 'there') returning id`);
  basic = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${subId}, 'Basic', 1) returning id`);
  pro = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${subId}, 'Pro', 2) returning id`);
  otherTier = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${otherPortal}, 'Far', 1) returning id`);
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("additive", () => {
  it("existing members keep their points and level; new columns default off", async () => {
    const m = await member("same@example.com");
    await ledger(m, 70);
    // No custom levels: the default nine, as before.
    expect(await call<number>(sql`app.portal_level(${subId}, 70)`)).toBe(4);
    expect(await level(m)).toBe(4);
    expect(await call<number>(sql`app.member_gated_level(${subId}, ${m})`)).toBe(1);
    expect(await total(m)).toBe(70);
    const defaults = await q<{ rule_key: string; points: number }>(sql`select rule_key, points from app.points_rule_defaults() order by sort`);
    expect(defaults.slice(0, 9).map((d) => [d.rule_key, d.points])).toEqual([
      ["post", 2], ["comment", 1], ["like_received", 1], ["lesson_completed", 1], ["daily_check_in", 1],
      ["event_rsvp", 1], ["event_attended", 5], ["challenge_task_done", 2], ["challenge_completed", 10],
    ]);
    expect(defaults.slice(9).map((d) => d.rule_key)).toEqual(["intro_post", "module_completed", "course_completed", "replay_watched"]);
    const cols = await one<{ lock: string; tiers: string[]; reward_locked: boolean }>(sql`select
      (select read_lock_mode from community_channels where id = ${channel}) as lock,
      (select read_tier_ids from community_channels where id = ${channel}) as tiers,
      (select reward_locked from course_lessons where id = ${lesson}) as reward_locked`);
    expect(cols).toMatchObject({ lock: "none", tiers: [], reward_locked: false });
  });

  it("widens level unlocks from 2..9 to 2..20", async () => {
    await t.admin.execute(sql`update courses set unlock_level = 15 where id = ${course}`);
    expect(await pgError(t.admin.execute(sql`update courses set unlock_level = 21 where id = ${course}`))).toBe("23514");
    expect(await pgError(t.admin.execute(sql`update courses set unlock_level = 1 where id = ${course}`))).toBe("23514");
    await t.admin.execute(sql`update courses set unlock_level = null where id = ${course}`);
  });
});

describe("hybrid and paid-programme levels", () => {
  it("steps, both and tiers only raise a member's level; points alone never reach a gated one", async () => {
    await addLevel(1, 0);
    await addLevel(2, 10);
    const steps = await addLevel(3, 0, sql`'steps', null`);
    const both = await addLevel(4, 50, sql`'both', null`);
    await addLevel(5, 100, sql`'points', ${pro}`);
    // Level 1 can't be gated; tiers come from the same portal.
    expect(await pgError(t.admin.execute(sql`update community_levels set unlock_mode = 'steps' where portal_id = ${subId} and level = 1`))).toBe("23514");
    expect(await pgError(t.admin.execute(sql`update community_levels set required_tier_id = ${otherTier} where id = ${both}`))).toBe("23503");

    await addRequirement(steps, "lesson_completed", { lesson_id: lesson });
    await addRequirement(both, "checkin_streak", { days: 1 });
    // Requirements point at this portal's own things, with sane numbers.
    expect(await pgError(addRequirement(steps, "channel_post_count", { channel_id: otherChannel, count: 1 }))).toBe("22023");
    expect(await pgError(addRequirement(steps, "checkin_streak", { days: 0 }))).toBe("22023");
    expect(await pgError(addRequirement(steps, "nonsense", {}))).toBe("23514");

    const m = await member("climber@example.com");
    await ledger(m, 200);
    // 200 points: level 2 by points (3 and 4 are gated, 5 needs Pro).
    expect(await call<number>(sql`app.portal_level(${subId}, 200)`)).toBe(2);
    expect(await level(m)).toBe(2);

    // The lesson: level 3 by steps.
    const e = await id(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${course}, ${m}) returning id`);
    await t.admin.execute(sql`insert into lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id) values (${agencyId}, ${subId}, ${e}, ${lesson})`);
    expect(await level(m)).toBe(3);
    // A check-in streak (and 50+ points): level 4.
    await call(sql`app.record_checkin(${subId}, ${m}, 'button')`);
    expect(await level(m)).toBe(4);
    // Pro: level 5; Basic isn't enough.
    await t.admin.execute(sql`insert into community_member_tiers (agency_id, sub_account_id, portal_id, contact_id, tier_id) values (${agencyId}, ${subId}, ${subId}, ${m}, ${basic})`);
    expect(await level(m)).toBe(4);
    await t.admin.execute(sql`update community_member_tiers set tier_id = ${pro} where contact_id = ${m}`);
    expect(await level(m)).toBe(5);

    // A 'steps' level with no requirements is never reached.
    const empty = await addLevel(6, 0, sql`'steps', null`);
    expect(await level(m)).toBe(5);
    await t.admin.execute(sql`delete from community_levels where id = ${empty}`);

    // Without the portal's own levels: the default nine by points (200 points is level 5), as before.
    await t.admin.execute(sql`delete from community_levels where portal_id = ${subId}`);
    expect(await level(m)).toBe(5);
  });

  it("member_unlock_level keeps the grandfathered level and adds gated levels", async () => {
    const m = await member("grand@example.com");
    await t.admin.execute(sql`insert into community_points_grandfather (agency_id, sub_account_id, portal_id, contact_id, points, level) values (${agencyId}, ${subId}, ${subId}, ${m}, 9999, 7)`);
    const unlock = () => svc(async (tx) => {
      await tx.execute(sql`select set_config('app.portal_id', ${subId}, true)`);
      return (await tx.execute<{ r: number }>(sql`select app.member_unlock_level(${subId}, ${m}) as r`))[0]!.r;
    });
    expect(await unlock()).toBe(7);
  });
});

describe("points, channels and one daily check-in", () => {
  it("allows the new rule keys and the team's own rules", async () => {
    await as(u.owner, (tx) => tx.execute(sql`insert into community_points_rules (agency_id, sub_account_id, portal_id, rule_key, label, points) values (${agencyId}, ${subId}, ${subId}, 'intro_post', 'Say hi', 5)`));
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_points_rules (agency_id, sub_account_id, portal_id, rule_key, label, points) values (${agencyId}, ${subId}, ${subId}, 'nope', 'x', 5)`)))).toBe("23514");
    await as(u.owner, (tx) => tx.execute(sql`insert into community_custom_point_actions (agency_id, sub_account_id, portal_id, action_key, label, points) values (${agencyId}, ${subId}, ${subId}, 'shared_win', 'Shared a win', 3)`));
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_custom_point_actions (agency_id, sub_account_id, portal_id, action_key, label) values (${agencyId}, ${subId}, ${subId}, 'Bad Key', 'x')`)))).toBe("23514");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_channel_points_rules (agency_id, sub_account_id, portal_id, channel_id) values (${agencyId}, ${subId}, ${subId}, ${otherChannel})`)))).toBe("23503");
    expect(await pgError(as(u.stranger, (tx) => tx.execute(sql`insert into community_custom_point_actions (agency_id, sub_account_id, portal_id, action_key, label) values (${agencyId}, ${subId}, ${subId}, 'sneaky', 'x')`)))).toBe("42501");
  });

  it("checks a member in once a day from the button, a check-in channel or a mini app", async () => {
    const wins = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${general}, 'daily') returning id`);
    await as(u.owner, (tx) => tx.execute(sql`insert into community_channel_points_rules (agency_id, sub_account_id, portal_id, channel_id, points, counts_as_checkin) values (${agencyId}, ${subId}, ${subId}, ${wins}, 0, true)`));
    const m = await member("daily@example.com");
    await t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${general}, ${wins}, ${m}, 'Day 1')`);
    expect(await one(sql`select source from community_checkins where contact_id = ${m}`)).toEqual({ source: "channel_post" });
    expect(await call(sql`app.student_checkin(${subId}, ${m})`)).toMatchObject({ ok: true, new: false, points: 0 });
    expect(await call(sql`app.record_checkin(${subId}, ${m}, 'app_event')`)).toMatchObject({ ok: true, new: false, points: 0 });
    await t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${general}, ${wins}, ${m}, 'Again')`);
    const checkins = await one<{ n: number; pts: number }>(sql`select count(*)::int as n, coalesce(sum(points), 0)::int as pts from community_points_ledger where contact_id = ${m} and rule_key = 'daily_check_in'`);
    expect(checkins).toEqual({ n: 1, pts: 1 });
    // The button first still works as before.
    const b = await member("button@example.com");
    expect(await call(sql`app.student_checkin(${subId}, ${b})`)).toMatchObject({ ok: true, new: true, points: 1, streak: 1 });
    expect(await one(sql`select source from community_checkins where contact_id = ${b}`)).toEqual({ source: "button" });
    expect(await pgError(call(sql`app.record_checkin(${subId}, ${b}, 'carrier_pigeon')`))).toBe("22023");
    // Not a check-in channel: no check-in.
    const c = await member("chatty@example.com");
    await t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${general}, ${channel}, ${c}, 'Hi')`);
    expect(await q(sql`select 1 from community_checkins where contact_id = ${c}`)).toEqual([]);
  });

  it("replays watched and hand-marked attendance", async () => {
    const m = await member("watcher@example.com");
    const ev = await id(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes, join_type, youtube_url)
      values (${agencyId}, ${subId}, ${general}, 'Call', now() - interval '2 hours', 60, 'youtube_live', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ') returning id`);
    await t.admin.execute(sql`insert into community_event_replay_watches (agency_id, sub_account_id, event_id, contact_id, seconds_watched) values (${agencyId}, ${subId}, ${ev}, ${m}, 300)`);
    expect(await rows(u.owner, sql`select 1 from community_event_replay_watches where event_id = ${ev}`)).toBe(1);
    expect(await rows(u.stranger, sql`select 1 from community_event_replay_watches where event_id = ${ev}`)).toBe(0);
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_event_replay_watches (agency_id, sub_account_id, event_id, contact_id) values (${agencyId}, ${subId}, ${ev}, ${m})`)))).toBe("42501");

    const at = (await one<{ s: string }>(sql`select starts_at::text as s from community_events where id = ${ev}`))!.s;
    await as(u.owner, (tx) => tx.execute(sql`insert into community_event_attendance (agency_id, sub_account_id, event_id, contact_id, occurs_at, source, marked_by, note)
      values (${agencyId}, ${subId}, ${ev}, ${m}, ${at}::timestamptz, 'manual', ${u.owner}, 'Was on Zoom')`));
    expect(await one(sql`select source, note, marked_by from community_event_attendance where event_id = ${ev}`)).toEqual({ source: "manual", note: "Was on Zoom", marked_by: u.owner });
    // Only 'manual' rows, as yourself; the heartbeat's rows stay the portal's.
    const w = await member("live@example.com");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_event_attendance (agency_id, sub_account_id, event_id, contact_id, occurs_at, seconds)
      values (${agencyId}, ${subId}, ${ev}, ${w}, ${at}::timestamptz, 600)`)))).toBe("42501");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_event_attendance (agency_id, sub_account_id, event_id, contact_id, occurs_at, source, marked_by)
      values (${agencyId}, ${subId}, ${ev}, ${w}, ${at}::timestamptz, 'manual', ${u.viewer})`)))).toBe("42501");
    expect(await pgError(as(u.stranger, (tx) => tx.execute(sql`insert into community_event_attendance (agency_id, sub_account_id, event_id, contact_id, occurs_at, source, marked_by)
      values (${agencyId}, ${subId}, ${ev}, ${w}, ${at}::timestamptz, 'manual', ${u.stranger})`)))).toBe("42501");
    // Hand-marked attendance counts for 'events_attended'.
    expect(await call<boolean>(sql`app.level_requirement_met(${subId}, ${m}, 'events_attended', '{"count": 1}'::jsonb)`)).toBe(true);
    expect(await call<boolean>(sql`app.level_requirement_met(${subId}, ${w}, 'events_attended', '{"count": 1}'::jsonb)`)).toBe(false);
  });
});

describe("points rewards and locks", () => {
  it("rewards point at this portal's own badge, channel or lesson; the team may grant by hand", async () => {
    const badge = await id(sql`insert into community_badges (agency_id, sub_account_id, portal_id, name, criteria) values (${agencyId}, ${subId}, ${subId}, 'Gold', 'manual') returning id`);
    const reward = await id(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, badge_id)
      values (${agencyId}, ${subId}, ${subId}, 'Gold badge', 100, 'badge', ${badge}) returning id`);
    await t.admin.execute(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, lesson_id)
      values (${agencyId}, ${subId}, ${subId}, 'Bonus lesson', 200, 'unlock_lesson', ${lesson})`);
    await t.admin.execute(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, team_message)
      values (${agencyId}, ${subId}, ${subId}, 'Call them', 500, 'notify_team', 'Offer the VIP call')`);
    // The target matches the type, and is in this portal.
    expect(await pgError(t.admin.execute(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type)
      values (${agencyId}, ${subId}, ${subId}, 'Nothing', 10, 'badge')`))).toBe("23514");
    expect(await pgError(t.admin.execute(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, channel_id)
      values (${agencyId}, ${subId}, ${subId}, 'Far', 10, 'unlock_channel', ${otherChannel})`))).toBe("23503");

    const m = await member("rewarded@example.com");
    await as(u.owner, (tx) => tx.execute(sql`insert into community_member_rewards (agency_id, sub_account_id, reward_id, contact_id, grant_source, granted_by)
      values (${agencyId}, ${subId}, ${reward}, ${m}, 'manual', ${u.owner})`));
    const n = await member("auto@example.com");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_member_rewards (agency_id, sub_account_id, reward_id, contact_id, grant_source, granted_by)
      values (${agencyId}, ${subId}, ${reward}, ${n}, 'auto', ${u.owner})`)))).toBe("42501");
    expect(await pgError(as(u.stranger, (tx) => tx.execute(sql`insert into community_member_rewards (agency_id, sub_account_id, reward_id, contact_id, grant_source, granted_by)
      values (${agencyId}, ${subId}, ${reward}, ${n}, 'manual', ${u.stranger})`)))).toBe("42501");
    await t.admin.execute(sql`insert into community_member_rewards (agency_id, sub_account_id, reward_id, contact_id, grant_source) values (${agencyId}, ${subId}, ${reward}, ${n}, 'retroactive')`);
    expect(await rows(u.viewer, sql`select 1 from community_member_rewards where reward_id = ${reward}`)).toBe(2);
    await as(u.owner, (tx) => tx.execute(sql`delete from community_member_rewards where reward_id = ${reward} and contact_id = ${n}`));
    // Deleting the badge takes its reward (and the grants) with it.
    await t.admin.execute(sql`delete from community_badges where id = ${badge}`);
    expect(await q(sql`select 1 from community_member_rewards where reward_id = ${reward}`)).toEqual([]);

    // The team's alert for 'notify_team' rewards.
    await t.admin.execute(sql`insert into team_notifications (agency_id, sub_account_id, user_id, kind, title, body) values (${agencyId}, ${subId}, ${u.owner}, 'community_reward', 'Reward', 'A member reached 500')`);
  });

  it("channel read locks list this portal's tiers, and forget a deleted tier", async () => {
    await as(u.owner, (tx) => tx.execute(sql`update community_channels set read_lock_mode = 'tier', read_tier_ids = array[${basic}, ${pro}]::uuid[] where id = ${channel}`));
    expect(await pgError(t.admin.execute(sql`update community_channels set read_tier_ids = array[${otherTier}]::uuid[] where id = ${channel}`))).toBe("23503");
    expect(await pgError(t.admin.execute(sql`update community_channels set read_lock_mode = 'secret' where id = ${channel}`))).toBe("23514");
    const temp = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${subId}, 'Temp', 3) returning id`);
    await t.admin.execute(sql`update community_channels set read_tier_ids = read_tier_ids || ${temp}::uuid where id = ${channel}`);
    await t.admin.execute(sql`delete from community_tiers where id = ${temp}`);
    expect(await one(sql`select read_tier_ids from community_channels where id = ${channel}`)).toEqual({ read_tier_ids: [basic, pro] });
    await as(u.owner, (tx) => tx.execute(sql`update course_lessons set reward_locked = true where id = ${lesson}`));
    expect(await one(sql`select reward_locked from course_lessons where id = ${lesson}`)).toEqual({ reward_locked: true });
    await t.admin.execute(sql`update community_channels set read_lock_mode = 'none', read_tier_ids = '{}' where id = ${channel}`);
  });
});

describe("member journey", () => {
  it("automatic steps need a valid rule; the team ticks steps by hand as themselves", async () => {
    const step = await id(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title, completion_type, rule_kind, rule_config)
      values (${agencyId}, ${subId}, ${subId}, 'Start', 'Finish lesson 1', 'auto', 'lesson_completed', ${JSON.stringify({ lesson_id: lesson })}::jsonb) returning id`);
    const manual = await id(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title, required_tier_id)
      values (${agencyId}, ${subId}, ${subId}, 'Start', 'Book your kickoff call', ${pro}) returning id`);
    expect(await pgError(t.admin.execute(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title, completion_type)
      values (${agencyId}, ${subId}, ${subId}, 'Start', 'No rule', 'auto')`))).toBe("23514");
    expect(await pgError(t.admin.execute(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title, completion_type, rule_kind, rule_config)
      values (${agencyId}, ${subId}, ${subId}, 'Start', 'Far', 'auto', 'channel_post_count', ${JSON.stringify({ channel_id: otherChannel })}::jsonb)`))).toBe("22023");
    expect(await pgError(t.admin.execute(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title, required_tier_id)
      values (${agencyId}, ${subId}, ${subId}, 'Start', 'Far tier', ${otherTier})`))).toBe("23503");

    const m = await member("journey@example.com");
    await as(u.viewer, (tx) => tx.execute(sql`insert into community_member_journey_progress (agency_id, sub_account_id, step_id, contact_id, completed_source, completed_by, note)
      values (${agencyId}, ${subId}, ${manual}, ${m}, 'manual', ${u.viewer}, 'Booked')`));
    expect(await pgError(as(u.viewer, (tx) => tx.execute(sql`insert into community_member_journey_progress (agency_id, sub_account_id, step_id, contact_id)
      values (${agencyId}, ${subId}, ${step}, ${m})`)))).toBe("42501");
    expect(await rows(u.stranger, sql`select 1 from community_member_journey_progress`)).toBe(0);
    expect(await rows(u.owner, sql`select 1 from community_member_journey_progress where contact_id = ${m}`)).toBe(1);
  });
});

describe("mini apps", () => {
  it("apps, their tiers, members' state and events stay in their portal and within limits", async () => {
    const app = await id(sql`insert into community_apps (agency_id, sub_account_id, portal_id, slug, name, html, allowed_events)
      values (${agencyId}, ${subId}, ${subId}, 'habit-tracker', 'Habit tracker', '<div></div>', '{habit.done,checkin}') returning id`);
    expect(await one(sql`select placements, status, version from community_apps where id = ${app}`)).toEqual({ placements: ["community", "courses"], status: "draft", version: 1 });
    expect(await pgError(t.admin.execute(sql`insert into community_apps (agency_id, sub_account_id, portal_id, slug, name) values (${agencyId}, ${subId}, ${subId}, 'Bad Slug', 'x')`))).toBe("23514");
    expect(await pgError(t.admin.execute(sql`insert into community_apps (agency_id, sub_account_id, portal_id, slug, name, allowed_events) values (${agencyId}, ${subId}, ${subId}, 'ev', 'x', '{"Bad Event"}')`))).toBe("23514");
    expect(await pgError(t.admin.execute(sql`insert into community_apps (agency_id, sub_account_id, portal_id, slug, name, placements) values (${agencyId}, ${subId}, ${subId}, 'pl', 'x', '{everywhere}')`))).toBe("23514");
    expect(await pgError(t.admin.execute(sql`insert into community_apps (agency_id, sub_account_id, portal_id, slug, name) values (${agencyId}, ${subId}, ${subId}, 'habit-tracker', 'Again')`))).toBe("23505");

    await as(u.owner, (tx) => tx.execute(sql`insert into community_app_tiers (agency_id, sub_account_id, portal_id, app_id, tier_id) values (${agencyId}, ${subId}, ${subId}, ${app}, ${pro})`));
    expect(await pgError(t.admin.execute(sql`insert into community_app_tiers (agency_id, sub_account_id, portal_id, app_id, tier_id) values (${agencyId}, ${subId}, ${subId}, ${app}, ${otherTier})`))).toBe("23503");

    const m = await member("apps@example.com");
    await t.admin.execute(sql`insert into community_app_state (agency_id, sub_account_id, app_id, contact_id, state_key, value) values (${agencyId}, ${subId}, ${app}, ${m}, 'habits', '{"water": 3}')`);
    expect(await pgError(t.admin.execute(sql`insert into community_app_state (agency_id, sub_account_id, app_id, contact_id, state_key, value)
      values (${agencyId}, ${subId}, ${app}, ${m}, 'big', to_jsonb(repeat('x', 17000)))`))).toBe("23514");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_app_state (agency_id, sub_account_id, app_id, contact_id, state_key, value) values (${agencyId}, ${subId}, ${app}, ${m}, 'k', '1')`)))).toBe("42501");

    await t.admin.execute(sql`insert into community_app_events (agency_id, sub_account_id, app_id, contact_id, event_key, payload, day) values (${agencyId}, ${subId}, ${app}, ${m}, 'habit.done', '{"habit": "water"}', current_date)`);
    await t.admin.execute(sql`insert into community_app_events (agency_id, sub_account_id, app_id, contact_id, event_key, day) values (${agencyId}, ${subId}, ${app}, ${m}, 'habit.done', current_date)`);
    expect(await call<boolean>(sql`app.level_requirement_met(${subId}, ${m}, 'app_event', ${JSON.stringify({ event_key: "habit.done", count: 2 })}::jsonb)`)).toBe(true);
    expect(await call<boolean>(sql`app.level_requirement_met(${subId}, ${m}, 'app_event', ${JSON.stringify({ event_key: "habit.done", count: 3 })}::jsonb)`)).toBe(false);
    expect(await rows(u.viewer, sql`select 1 from community_app_events where app_id = ${app}`)).toBe(2);
    expect(await rows(u.stranger, sql`select 1 from community_app_events where app_id = ${app}`)).toBe(0);
    // Deleting the app takes its tiers, state and events with it.
    await t.admin.execute(sql`delete from community_apps where id = ${app}`);
    expect(await q(sql`select 1 from community_app_state where app_id = ${app} union all select 1 from community_app_events where app_id = ${app}`)).toEqual([]);
  });
});

describe("access", () => {
  it("row-level security is on everywhere; signed-out visitors get nothing; strangers can't change settings", async () => {
    const tables = ["community_level_requirements", "community_channel_points_rules", "community_custom_point_actions", "community_event_replay_watches",
      "community_point_rewards", "community_member_rewards", "community_journey_steps", "community_member_journey_progress", "community_apps",
      "community_app_tiers", "community_app_state", "community_app_events"];
    const bad = await q<{ t: string }>(sql`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relname in ${tables}
        and (not c.relrowsecurity or has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('anon', c.oid, 'INSERT'))`);
    expect(bad).toEqual([]);
    expect((await one<{ n: number }>(sql`select count(*)::int as n from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'public' and c.relname in ${tables}`))!.n).toBe(tables.length);
    for (const table of ["community_level_requirements", "community_point_rewards", "community_journey_steps", "community_apps"]) {
      expect(await rows(u.stranger, sql`select 1 from ${sql.identifier(table)}`)).toBe(0);
    }
    expect(await pgError(as(u.stranger, (tx) => tx.execute(sql`insert into community_apps (agency_id, sub_account_id, portal_id, slug, name) values (${agencyId}, ${subId}, ${subId}, 'x1', 'x')`)))).toBe("42501");
    // The portal's functions are app_service's only.
    const fns = await one<{ a: boolean; b: boolean }>(sql`select has_function_privilege('authenticated', 'app.record_checkin(uuid, uuid, text, timestamptz)', 'EXECUTE') as a,
      has_function_privilege('anon', 'app.member_level(uuid, uuid)', 'EXECUTE') as b`);
    expect(fns).toEqual({ a: false, b: false });
  });
});
