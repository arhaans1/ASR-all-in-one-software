import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Community Phases 4 and 5 (1449-1452, docs/COMMUNITY.md "Points", "Levels and badges", "Leaderboard", "Event RSVPs
 * and live rooms", "Challenges"): the points ledger's awards, reversals and caps, start-fresh with grandfathered
 * unlocks, custom levels, badges (streaks too), leaderboard periods, filters and hidden names, RSVPs, attendance,
 * challenge check-ins, and who may read and change it all (anon nothing).
 */

let t: TestDb;
const u = {} as Record<"owner" | "viewer" | "stranger", string>;
let agencyId: string;
let subId: string;
let general: string;
let channel: string;
let course: string;
let lesson: string;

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
const total = async (contact: string) =>
  (await one<{ points: number }>(sql`select points from community_points_totals where portal_id = ${subId} and contact_id = ${contact}`))?.points ?? 0;
const post = (contact: string | null) =>
  id(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${general}, ${channel}, ${contact}, 'Hi') returning id`);
const today = async () => (await one<{ d: string }>(sql`select app.account_day(${subId}, now())::text as d`))!.d;
const ledger = (contact: string, rule: string, points: number, day: string) =>
  t.admin.execute(sql`insert into community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, points, source_type, source_id, day)
    values (${agencyId}, ${subId}, ${subId}, ${contact}, ${rule}, ${points}, 'test', gen_random_uuid(), ${day}::date)`);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("eng-owner@example.com");
  u.viewer = await t.createUser("eng-viewer@example.com");
  u.stranger = await t.createUser("eng-stranger@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  await as(u.stranger, (tx) => tx.execute(sql`select app.create_agency('Other', 'other-agency')`));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.viewer, role: "user", modules: ["community"] });
  general = (await one<{ id: string }>(sql`select app.ensure_general_community(${subId}) as id`))!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${general}`);
  channel = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${general}, 'chat') returning id`);
  course = await id(sql`insert into courses (agency_id, sub_account_id, title, status) values (${agencyId}, ${subId}, 'Course', 'published') returning id`);
  const mod = await id(sql`insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subId}, ${course}, 'M') returning id`);
  lesson = await id(sql`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title) values (${agencyId}, ${subId}, ${course}, ${mod}, 'L1') returning id`);
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("points ledger", () => {
  it("awards posts, comments and likes, never for the team or liking your own, and reverses on delete", async () => {
    const a = await member("a@example.com");
    const b = await member("b@example.com");
    const p = await post(a);
    expect(await total(a)).toBe(7); // 2 for the post, 5 for their introduction (their first post)
    await post(null); // the team's post earns nobody anything
    await t.admin.execute(sql`insert into community_likes (agency_id, sub_account_id, post_id, contact_id) values (${agencyId}, ${subId}, ${p}, ${a})`);
    expect(await total(a)).toBe(7); // own like
    await t.admin.execute(sql`insert into community_likes (agency_id, sub_account_id, post_id, contact_id) values (${agencyId}, ${subId}, ${p}, ${b})`);
    expect(await total(a)).toBe(8);
    // Idempotent per source: the same like can't award twice.
    expect((await one<{ n: number }>(sql`select app.points_award(${subId}, ${a}, 'like_received', 'post_like', ${p}, ${b}::text) as n`))!.n).toBe(0);
    await t.admin.execute(sql`delete from community_likes where post_id = ${p} and contact_id = ${b}`);
    expect(await total(a)).toBe(7);
    await t.admin.execute(sql`insert into community_likes (agency_id, sub_account_id, post_id, contact_id) values (${agencyId}, ${subId}, ${p}, ${b})`);
    expect(await total(a)).toBe(8); // a like again after unliking counts again
    const c = await id(sql`insert into community_comments (agency_id, sub_account_id, post_id, author_contact_id, body) values (${agencyId}, ${subId}, ${p}, ${b}, 'Nice') returning id`);
    expect(await total(b)).toBe(1);
    await t.admin.execute(sql`insert into community_comment_likes (agency_id, sub_account_id, comment_id, contact_id) values (${agencyId}, ${subId}, ${c}, ${a})`);
    expect(await total(b)).toBe(2);
    // Deleting the post takes back its points, its likes' and (with them) its comments'; the introduction stays.
    await t.admin.execute(sql`delete from community_posts where id = ${p}`);
    expect(await total(a)).toBe(5);
    expect(await total(b)).toBe(0);
    const net = await one<{ n: number }>(sql`select coalesce(sum(points), 0)::int as n from community_points_ledger where contact_id in (${a}, ${b}) and rule_key <> 'intro_post'`);
    expect(net!.n).toBe(0);
  });

  it("awards a finished lesson and takes it back when un-ticked", async () => {
    const s = await member("lesson@example.com");
    const e = await id(sql`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subId}, ${course}, ${s}) returning id`);
    await t.admin.execute(sql`insert into lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id) values (${agencyId}, ${subId}, ${e}, ${lesson})`);
    expect(await total(s)).toBe(14); // the lesson 1, and (the course's only lesson) its module 3 and the course 10
    await t.admin.execute(sql`delete from lesson_progress where enrollment_id = ${e}`);
    expect(await total(s)).toBe(0);
  });

  it("follows the portal's rules: points, off, and a daily cap on the account's clock", async () => {
    const s = await member("cap@example.com");
    await t.admin.execute(sql`insert into community_points_rules (agency_id, sub_account_id, portal_id, rule_key, label, points, daily_cap) values (${agencyId}, ${subId}, ${subId}, 'post', 'Post', 3, 5)`);
    await post(s);
    await post(s);
    await post(s);
    expect(await total(s)).toBe(10); // 3 + 2 (capped) + 0, and 5 for their introduction
    const [d] = await q<{ points: number }>(sql`select points from community_points_daily where contact_id = ${s} and day = ${await today()}::date`);
    expect(d!.points).toBe(10);
    await t.admin.execute(sql`update community_points_rules set enabled = false where portal_id = ${subId} and rule_key = 'comment'`);
    await t.admin.execute(sql`insert into community_points_rules (agency_id, sub_account_id, portal_id, rule_key, label, points, enabled) values (${agencyId}, ${subId}, ${subId}, 'comment', 'Comment', 1, false)`);
    const p = await post(null);
    await t.admin.execute(sql`insert into community_comments (agency_id, sub_account_id, post_id, author_contact_id, body) values (${agencyId}, ${subId}, ${p}, ${s}, 'x')`);
    expect(await total(s)).toBe(10);
    await t.admin.execute(sql`delete from community_points_rules where portal_id = ${subId}`);
  });

  it("starts fresh: old points aren't counted, but a grandfathered level still unlocks courses", async () => {
    const s = await member("old@example.com");
    expect((await call<{ points: number; level: number }>(sql`app.student_level_unlocks(${subId}, ${s})`)).points).toBe(0);
    await t.admin.execute(sql`insert into community_points_grandfather (agency_id, sub_account_id, portal_id, contact_id, points, level) values (${agencyId}, ${subId}, ${subId}, ${s}, 200, 5)`);
    const locked = await id(sql`insert into courses (agency_id, sub_account_id, title, status, unlock_level) values (${agencyId}, ${subId}, 'Level 4 course', 'published', 4) returning id`);
    expect((await call<{ level: number }>(sql`app.student_level_unlocks(${subId}, ${s})`)).level).toBe(5);
    expect(await call<string>(sql`app.student_unlock_course(${subId}, ${s}, ${locked})`)).toBe("unlocked");
    // The grandfathered level is never shown or ranked.
    expect((await call<{ me: { level: number; points: number } }>(sql`app.student_leaderboard(${subId}, ${s}, 'all')`)).me).toMatchObject({ points: 0, level: 1 });
    const other = await member("new@example.com");
    expect(await call<string>(sql`app.student_unlock_course(${subId}, ${other}, ${locked})`)).toBe("level");
  });
});

describe("levels and badges", () => {
  it("uses the portal's own levels when it has them", async () => {
    expect((await one<{ l: number }>(sql`select app.portal_level(${subId}, 20) as l`))!.l).toBe(3);
    await t.admin.execute(sql`insert into community_levels (agency_id, sub_account_id, portal_id, level, name, min_points) values
      (${agencyId}, ${subId}, ${subId}, 1, 'Newbie', 0), (${agencyId}, ${subId}, ${subId}, 2, 'Regular', 10), (${agencyId}, ${subId}, ${subId}, 3, 'Star', 100)`);
    expect((await one<{ l: number }>(sql`select app.portal_level(${subId}, 20) as l`))!.l).toBe(2);
    expect((await one<{ l: number }>(sql`select app.portal_level(${subId}, 150) as l`))!.l).toBe(3);
    expect(await pgError(t.admin.execute(sql`insert into community_levels (agency_id, sub_account_id, portal_id, level, name, min_points) values (${agencyId}, ${subId}, ${subId}, 4, 'Bad', -1)`))).toBe("23514");
    await t.admin.execute(sql`delete from community_levels where portal_id = ${subId}`);
    expect((await one<{ l: number }>(sql`select app.portal_level(${subId}, 150) as l`))!.l).toBe(4); // back to the default nine
  });

  it("seeds the streak badges per portal and awards badges by points and streaks", async () => {
    const seeded = await q<{ builtin_key: string }>(sql`select builtin_key from community_badges where portal_id = ${subId} and builtin_key is not null order by threshold`);
    expect(seeded.map((r) => r.builtin_key)).toEqual(["streak_7", "streak_21", "streak_45"]);
    const pointsBadge = await id(sql`insert into community_badges (agency_id, sub_account_id, portal_id, name, criteria, threshold) values (${agencyId}, ${subId}, ${subId}, 'Ten', 'points', 10) returning id`);
    const s = await member("streak@example.com");
    const day0 = await today();
    for (let i = 6; i >= 0; i--) {
      await t.admin.execute(sql`insert into community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, points, source_type, source_id, day)
        values (${agencyId}, ${subId}, ${subId}, ${s}, 'post', 2, 'test', gen_random_uuid(), ${day0}::date - ${i}::int)`);
    }
    const streak = await one<{ current: number; longest: number }>(sql`select current, longest from community_member_streaks where contact_id = ${s} and kind = 'activity'`);
    expect(streak).toEqual({ current: 7, longest: 7 });
    const held = await q<{ name: string }>(sql`select b.name from community_member_badges mb join community_badges b on b.id = mb.badge_id where mb.contact_id = ${s} order by b.name`);
    expect(held.map((h) => h.name)).toEqual(["7-day streak", "Ten"]);
    // Shown once as a celebration.
    const eng = await call<{ celebrate: { badges: { id: string }[] } }>(sql`app.student_engagement(${subId}, ${s})`);
    expect(eng.celebrate.badges).toHaveLength(2);
    await call(sql`app.student_celebrated(${subId}, ${s}, null, ${`{${eng.celebrate.badges.map((b) => b.id).join(",")}}`}::uuid[])`);
    expect((await call<{ celebrate: { badges: unknown[] } }>(sql`app.student_engagement(${subId}, ${s})`)).celebrate.badges).toHaveLength(0);
    await t.admin.execute(sql`delete from community_badges where id = ${pointsBadge}`);
  });

  it("check-in: once a day, with its streak and points", async () => {
    const s = await member("checkin@example.com");
    const first = await call<{ new: boolean; points: number; streak: number }>(sql`app.student_checkin(${subId}, ${s})`);
    expect(first).toMatchObject({ new: true, points: 1, streak: 1 });
    const again = await call<{ new: boolean; points: number }>(sql`app.student_checkin(${subId}, ${s})`);
    expect(again).toMatchObject({ new: false, points: 0 });
    expect((await call<{ checked_in_today: boolean }>(sql`app.student_engagement(${subId}, ${s})`)).checked_in_today).toBe(true);
  });
});

describe("leaderboard", () => {
  it("ranks by week, month and all time on the account's clock, with filters and hidden names", async () => {
    const x = await member("x@example.com");
    const y = await member("y@example.com");
    const d = await today();
    await ledger(x, "post", 50, d);
    // y's points are from before this month and this week (a week can start in the month before): in All time only.
    await ledger(y, "post", 80, (await one<{ d: string }>(sql`select (least(date_trunc('month', ${d}::date), date_trunc('week', ${d}::date)) - interval '7 days')::date::text as d`))!.d);
    type Board = { rows: { name: string; points: number; contact_id: string | null; hidden: boolean }[]; me: { rank: number | null } };
    const month = await call<Board>(sql`app.student_board(${subId}, ${x}, 'month', null, null, 50)`);
    expect(month.rows.find((r) => r.points === 80)).toBeUndefined();
    const all = await call<Board>(sql`app.student_board(${subId}, ${x}, 'all', null, null, 50)`);
    expect(all.rows.findIndex((r) => r.contact_id === y)).toBeLessThan(all.rows.findIndex((r) => r.contact_id === x));
    // The old ?p=7d link: this calendar week.
    const week = await call<{ top: { contact_id: string }[] }>(sql`app.student_leaderboard(${subId}, ${x}, '7d')`);
    expect(week.top.some((r) => r.contact_id === x)).toBe(true);
    expect(week.top.some((r) => r.contact_id === y)).toBe(false);
    // Hide my name: others see "Anonymous" without a link; I still see mine.
    expect(await call<boolean>(sql`app.student_set_board_prefs(${subId}, ${y}, true)`)).toBe(true);
    const seen = await call<Board>(sql`app.student_board(${subId}, ${x}, 'all', null, null, 50)`);
    const hidden = seen.rows.find((r) => r.points === 80)!;
    expect(hidden).toMatchObject({ name: "Anonymous", contact_id: null, hidden: true });
    const mine = await call<Board>(sql`app.student_board(${subId}, ${y}, 'all', null, null, 50)`);
    expect(mine.rows.find((r) => r.points === 80)!.name).not.toBe("Anonymous");
    // Team mini-board.
    const team = await id(sql`insert into community_teams (agency_id, sub_account_id, portal_id, name) values (${agencyId}, ${subId}, ${subId}, 'Red') returning id`);
    await t.admin.execute(sql`insert into community_team_members (agency_id, sub_account_id, portal_id, contact_id, team_id) values (${agencyId}, ${subId}, ${subId}, ${x}, ${team})`);
    const teamBoard = await call<Board & { members: number }>(sql`app.student_board(${subId}, ${x}, 'all', 'team', ${team}, 50)`);
    expect(teamBoard.members).toBe(1);
    expect(teamBoard.rows.map((r) => r.contact_id)).toEqual([x]);
  });

  it("never ranks the team's own portal profiles", async () => {
    const teamContact = await t.admin.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.team_sync', 'on', true)`);
      return (await tx.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email, team_user_id, source) values (${agencyId}, ${subId}, 'Team', 'teamp@example.com', ${u.owner}, 'team') returning id`))[0]!.id;
    });
    expect((await one<{ n: number }>(sql`select app.points_award(${subId}, ${teamContact}, 'post', 'post', gen_random_uuid(), null) as n`))!.n).toBe(0);
  });
});

describe("events", () => {
  async function event(startsInMinutes: number, extra: { rsvp?: boolean; limit?: number; youtube?: boolean } = {}) {
    return id(sql`insert into community_events (agency_id, sub_account_id, community_id, title, starts_at, duration_minutes, rsvp_enabled, rsvp_limit, join_type, youtube_url, reminders)
      values (${agencyId}, ${subId}, ${general}, 'Call', now() + make_interval(mins => ${startsInMinutes}), 60, ${extra.rsvp ?? false}, ${extra.limit ?? null},
        ${extra.youtube ? "youtube_live" : "link"}, ${extra.youtube ? "https://www.youtube.com/watch?v=dQw4w9WgXcQ" : null}, '{1h}') returning id`);
  }
  const startOf = async (ev: string) => (await one<{ s: string }>(sql`select starts_at::text as s from community_events where id = ${ev}`))!.s;

  it("RSVPs: up to the limit, points given and taken back, only future starts, reminders only to who RSVP'd", async () => {
    const ev = await event(30, { rsvp: true, limit: 1 });
    const at = await startOf(ev);
    const a = await member("rsvp-a@example.com");
    const b = await member("rsvp-b@example.com");
    expect(await call(sql`app.student_event_rsvp(${subId}, ${a}, ${ev}, ${at}::timestamptz, true)`)).toMatchObject({ ok: true, points: 1, rsvps: 1 });
    expect(await call(sql`app.student_event_rsvp(${subId}, ${b}, ${ev}, ${at}::timestamptz, true)`)).toMatchObject({ ok: false, reason: "full" });
    const due = await svc(async (tx) => [...(await tx.execute<{ contact_id: string; event_id: string }>(sql`select * from app.community_event_reminders_due(500)`))]);
    expect(due.filter((r) => r.event_id === ev).map((r) => r.contact_id)).toEqual([a]);
    const before = await total(a);
    expect(await call(sql`app.student_event_rsvp(${subId}, ${a}, ${ev}, ${at}::timestamptz, false)`)).toMatchObject({ ok: true, points: -1, rsvps: 0 });
    expect(await total(a)).toBe(before - 1);
    expect(await call(sql`app.student_event_rsvp(${subId}, ${a}, ${ev}, now() + interval '3 days', true)`)).toMatchObject({ ok: false, reason: "past" });
    const outsider = await id(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Out', 'out@example.com') returning id`);
    expect(await call(sql`app.student_event_rsvp(${subId}, ${outsider}, ${ev}, ${at}::timestamptz, true)`)).toMatchObject({ ok: false, reason: "not_found" });
  });

  it("live room: chat, attendance time and the attended points once", async () => {
    const ev = await event(-5, { youtube: true });
    const at = await startOf(ev);
    const s = await member("live@example.com");
    expect(await call(sql`app.student_event_post(${subId}, ${s}, ${ev}, ${at}::timestamptz, 'question', 'Can you hear me?')`)).toMatchObject({ ok: true });
    expect(await call(sql`app.student_event_post(${subId}, ${s}, ${ev}, ${at}::timestamptz, 'chat', 'again')`)).toMatchObject({ ok: false, reason: "slow_down" });
    const room = await call<{ messages: { kind: string; mine: boolean }[]; youtube_url: string; live: boolean }>(sql`app.student_event_room(${subId}, ${s}, ${ev}, ${at}::timestamptz, null)`);
    expect(room.live).toBe(true);
    expect(room.youtube_url).toContain("youtube.com");
    expect(room.messages).toEqual([expect.objectContaining({ kind: "question", mine: true })]);
    await call(sql`app.student_event_beat(${subId}, ${s}, ${ev}, ${at}::timestamptz)`);
    for (let i = 0; i < 2; i++) {
      await t.admin.execute(sql`update community_event_attendance set last_seen = now() - interval '61 seconds' where event_id = ${ev} and contact_id = ${s}`);
      await call(sql`app.student_event_beat(${subId}, ${s}, ${ev}, ${at}::timestamptz)`);
    }
    await t.admin.execute(sql`update community_event_attendance set last_seen = now() - interval '61 seconds' where event_id = ${ev} and contact_id = ${s}`);
    expect(await call(sql`app.student_event_beat(${subId}, ${s}, ${ev}, ${at}::timestamptz)`)).toMatchObject({ points: 0, seconds: 180 });
    const attended = await q(sql`select 1 from community_points_ledger where contact_id = ${s} and rule_key = 'event_attended'`);
    expect(attended).toHaveLength(1);
    const list = await call<{ events: { id: string; live: boolean }[] }>(sql`app.student_event_list(${subId}, ${s}, 'upcoming')`);
    expect(list.events.find((e) => e.id === ev)?.live).toBe(true);
  });
});

describe("challenges", () => {
  it("ticks tasks whose day has come, completes once, and un-ticks back", async () => {
    const ch = await id(sql`insert into community_challenges (agency_id, sub_account_id, portal_id, title, status, starts_on, days) values (${agencyId}, ${subId}, ${subId}, '7 days', 'published', ${await today()}::date, 7) returning id`);
    const t1 = await id(sql`insert into community_challenge_tasks (agency_id, sub_account_id, challenge_id, day, title) values (${agencyId}, ${subId}, ${ch}, 1, 'One') returning id`);
    const t2 = await id(sql`insert into community_challenge_tasks (agency_id, sub_account_id, challenge_id, day, title) values (${agencyId}, ${subId}, ${ch}, 1, 'Two') returning id`);
    const later = await id(sql`insert into community_challenge_tasks (agency_id, sub_account_id, challenge_id, day, title) values (${agencyId}, ${subId}, ${ch}, 3, 'Later') returning id`);
    const s = await member("challenge@example.com");
    expect(await call(sql`app.student_challenge_check(${subId}, ${s}, ${ch}, ${later}, true, null)`)).toMatchObject({ ok: false, reason: "not_yet" });
    expect(await call(sql`app.student_challenge_check(${subId}, ${s}, ${ch}, ${t1}, true, 'secret note')`)).toMatchObject({ ok: true, points: 2, completed: false });
    // Notes are off by default: progress only.
    expect((await one<{ note: string | null }>(sql`select note from community_challenge_checkins where task_id = ${t1}`))!.note).toBeNull();
    await t.admin.execute(sql`delete from community_challenge_tasks where id = ${later}`);
    expect(await call(sql`app.student_challenge_check(${subId}, ${s}, ${ch}, ${t2}, true, null)`)).toMatchObject({ ok: true, points: 12, completed: true });
    const detail = await call<{ done: number; completed_at: string | null; progress: { done: number; me: boolean }[] }>(sql`app.student_challenge(${subId}, ${s}, ${ch})`);
    expect(detail.done).toBe(2);
    expect(detail.completed_at).not.toBeNull();
    expect(detail.progress).toEqual([expect.objectContaining({ done: 2, me: true })]);
    expect(await call(sql`app.student_challenge_check(${subId}, ${s}, ${ch}, ${t2}, false, null)`)).toMatchObject({ ok: true, points: -12 });
    expect(await total(s)).toBe(2);
    // A draft isn't visible to members.
    const draft = await id(sql`insert into community_challenges (agency_id, sub_account_id, portal_id, title, starts_on, days) values (${agencyId}, ${subId}, ${subId}, 'Draft', ${await today()}::date, 3) returning id`);
    expect(await call(sql`app.student_challenge(${subId}, ${s}, ${draft})`)).toBeNull();
  });
});

describe("effort-only privacy mode", () => {
  it("is off by default; the wins channel must be in the portal, and is cleared when the channel goes", async () => {
    const upsert = (cols: ReturnType<typeof sql>) =>
      as(u.owner, (tx) => tx.execute(sql`insert into community_engagement_settings (agency_id, sub_account_id, portal_id) values (${agencyId}, ${subId}, ${subId})
        on conflict (portal_id) do update set ${cols}`));
    await upsert(sql`updated_at = now()`);
    const row = () => one<{ effort_only_mode: boolean; wins_channel_id: string | null; effort_only_notice: string | null }>(
      sql`select effort_only_mode, wins_channel_id, effort_only_notice from community_engagement_settings where portal_id = ${subId}`);
    expect(await row()).toEqual({ effort_only_mode: false, wins_channel_id: null, effort_only_notice: null });

    const wins = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${general}, 'wins') returning id`);
    await upsert(sql`effort_only_mode = true, wins_channel_id = ${wins}, effort_only_notice = 'Share your effort, not your numbers.'`);
    expect(await row()).toEqual({ effort_only_mode: true, wins_channel_id: wins, effort_only_notice: "Share your effort, not your numbers." });
    expect(await pgError(upsert(sql`effort_only_notice = ${"x".repeat(2001)}`))).toBe("23514");

    // Another portal's channel (same account), or another account's channel, is refused.
    const otherPortal = await id(sql`insert into portals (agency_id, sub_account_id, name) values (${agencyId}, ${subId}, 'Effort elsewhere') returning id`);
    const elsewhere = await id(sql`insert into communities (agency_id, sub_account_id, portal_id, name, kind, status) values (${agencyId}, ${subId}, ${otherPortal}, 'Elsewhere', 'group', 'published') returning id`);
    const otherChannel = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${elsewhere}, 'wins') returning id`);
    expect(await pgError(upsert(sql`wins_channel_id = ${otherChannel}`))).toBe("23503");
    const strangerAgency = (await one<{ id: string }>(sql`select id from agencies where slug = 'other-agency'`))!.id;
    const strangerSub = await id(sql`insert into sub_accounts (agency_id, name) values (${strangerAgency}, 'Other client') returning id`);
    const strangerCommunity = (await one<{ id: string }>(sql`select app.ensure_general_community(${strangerSub}) as id`))!.id;
    const strangerChannel = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${strangerAgency}, ${strangerSub}, ${strangerCommunity}, 'wins') returning id`);
    expect(await pgError(upsert(sql`wins_channel_id = ${strangerChannel}`))).toBe("23503");
    expect((await row())!.wins_channel_id).toBe(wins);

    // The replay channel check still applies.
    expect(await pgError(upsert(sql`replay_channel_id = ${strangerChannel}`))).toBe("23503");

    // Deleting the wins channel clears it; the mode stays on.
    await t.admin.execute(sql`delete from community_channels where id = ${wins}`);
    expect(await row()).toEqual({ effort_only_mode: true, wins_channel_id: null, effort_only_notice: "Share your effort, not your numbers." });

    // Strangers can't turn it on.
    expect(await pgError(as(u.stranger, (tx) => tx.execute(sql`update community_engagement_settings set effort_only_mode = false where portal_id = ${subId} returning 1`)).then((r) => {
      if ([...r].length === 0) throw Object.assign(new Error("no rows"), { code: "no-rows" });
    }))).toBe("no-rows");
    await upsert(sql`effort_only_mode = false, effort_only_notice = null`);
  });
});

describe("access", () => {
  it("the team reads with Community and changes with managing the account; strangers and anon get nothing", async () => {
    const rules = (user: string) => as(user, (tx) => tx.execute(sql`select 1 from community_badges where sub_account_id = ${subId}`)).then((r) => [...r].length);
    expect(await rules(u.owner)).toBeGreaterThan(0);
    expect(await rules(u.viewer)).toBeGreaterThan(0);
    expect(await rules(u.stranger)).toBe(0);
    // The viewer has Community with its default (moderating) permissions; someone outside the account can't write.
    expect(await pgError(as(u.stranger, (tx) => tx.execute(sql`insert into community_levels (agency_id, sub_account_id, portal_id, level, name, min_points) values (${agencyId}, ${subId}, ${subId}, 1, 'X', 0)`)))).toBe("42501");
    expect((await one<{ r: boolean }>(sql`select app.user_can(${subId}, ${u.viewer}, 'community.moderate') as r`))!.r).toBe(true);
    await as(u.owner, (tx) => tx.execute(sql`insert into community_teams (agency_id, sub_account_id, portal_id, name) values (${agencyId}, ${subId}, ${subId}, 'Blue')`));
    // Members' own rows: read-only for the team (written by the portal's functions).
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_checkins (agency_id, sub_account_id, portal_id, contact_id, day) select ${agencyId}, ${subId}, ${subId}, id, current_date from contacts where sub_account_id = ${subId} limit 1`)))).toBe("42501");
    // Manual adjustments only, as yourself.
    const s = await member("manual@example.com");
    await as(u.owner, (tx) => tx.execute(sql`insert into community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, points, source_type, note, created_by, day)
      values (${agencyId}, ${subId}, ${subId}, ${s}, 'manual', 25, 'manual', 'Great answer', ${u.owner}, current_date)`));
    expect(await total(s)).toBe(25);
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_points_ledger (agency_id, sub_account_id, portal_id, contact_id, rule_key, points, source_type, created_by, day)
      values (${agencyId}, ${subId}, ${subId}, ${s}, 'post', 25, 'post', ${u.owner}, current_date)`)))).toBe("42501");
    // The portal's functions are app_service's only.
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.student_checkin(${subId}, ${s})`)))).toBe("42501");
    const anonRights = await q<{ t: string }>(sql`select c.relname as t from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and (c.relname like 'community_points%' or c.relname in ('community_levels', 'community_badges',
        'community_member_badges', 'community_member_streaks', 'community_checkins', 'community_teams', 'community_team_members',
        'community_leaderboard_prefs', 'community_engagement_settings', 'community_event_rsvps', 'community_event_attendance', 'community_event_messages',
        'community_challenges', 'community_challenge_tasks', 'community_challenge_members', 'community_challenge_checkins', 'community_funnel_events'))
        and (has_table_privilege('anon', c.oid, 'SELECT') or has_table_privilege('anon', c.oid, 'INSERT') or not c.relrowsecurity)`);
    expect(anonRights).toEqual([]);
    const priv = await one<{ ledger: boolean; fn: boolean }>(sql`select has_table_privilege('anon', 'public.community_points_ledger', 'SELECT') as ledger,
      has_function_privilege('anon', 'app.student_board(uuid, uuid, text, text, uuid, integer)', 'EXECUTE') as fn`);
    expect(priv).toEqual({ ledger: false, fn: false });
  });
});
