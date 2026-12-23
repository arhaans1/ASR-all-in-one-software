import { readFile } from "node:fs/promises";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Levels on the boards (1497, docs/COMMUNITY.md "Leaderboard page"): every list shows the real level (steps and paid
 * tiers too), worked out for many members at once exactly as app.member_level does for one; the level cards, the paged
 * member list, and who may call what.
 */

let t: TestDb;
const u = {} as Record<"owner" | "noCommunity" | "stranger", string>;
let agencyId: string;
let subId: string;
let general: string;
let pro: string;
const people: string[] = [];

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const call = async <T>(query: ReturnType<typeof sql>) => withService(t.admin, async (tx) => (await tx.execute<{ r: T }>(sql`select ${query} as r`))[0]!.r);
const id = async (query: ReturnType<typeof sql>) => [...(await t.admin.execute<{ id: string }>(query))][0]!.id;
const run = (query: ReturnType<typeof sql>) => t.admin.execute(query);

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}
const own = sql.raw("agency_id, sub_account_id");
async function member(name: string, points: number) {
  const c = await id(sql`insert into contacts (${own}, first_name, last_name, email) values (${agencyId}, ${subId}, ${name}, 'Tester', ${`${name.toLowerCase()}@example.com`}) returning id`);
  await run(sql`insert into community_members (${own}, community_id, contact_id) values (${agencyId}, ${subId}, ${general}, ${c})`);
  if (points)
    await run(sql`insert into community_points_ledger (${own}, portal_id, contact_id, rule_key, points, source_type, source_id, day)
      values (${agencyId}, ${subId}, ${subId}, ${c}, 'post', ${points}, 'test', gen_random_uuid(), app.account_day(${subId}, now()))`);
  return c;
}
const addLevel = (level: number, name: string, min: number, mode = "points", tier: string | null = null) =>
  id(sql`insert into community_levels (${own}, portal_id, level, name, min_points, unlock_mode, required_tier_id)
    values (${agencyId}, ${subId}, ${subId}, ${level}, ${name}, ${min}, ${mode}, ${tier}) returning id`);

type Card = { level: number; name: string; unlock_mode: string; min_points: number; points_left: number; steps: { kind: string; done: boolean; name?: string }[]; tier: { name: string; held: boolean; group_id: string | null } | null; reward: string | null };
type Board = { level: number; members: number; any_points: boolean; levels: (Card & { state: string; members: number; top: { name: string; points: number; contact_id: string | null; hidden: boolean }[] })[] };
type Page = { total: number; members: number; ranked: number; rows: { contact_id: string | null; name: string; points: number; rank: number | null; level: number; me: boolean }[]; me: { rank: number | null; position: number | null; points: number; level: number } };
const page = (me: string, o: { period?: string; q?: string | null; limit?: number; offset?: number } = {}) =>
  call<Page>(sql`app.student_board_page(${subId}, ${me}, ${o.period ?? "all"}, null, null, ${o.q ?? null}, ${o.limit ?? 5}, ${o.offset ?? 0})`);

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("levels-owner@example.com");
  u.noCommunity = await t.createUser("levels-crm@example.com");
  u.stranger = await t.createUser("levels-stranger@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'levels-agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  await as(u.stranger, (tx) => tx.execute(sql`select app.create_agency('Other', 'levels-other')`));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.noCommunity, role: "user", modules: ["crm"] });
  general = await id(sql`select app.ensure_general_community(${subId}) as id`);
  await run(sql`update communities set status = 'published' where id = ${general}`);
  pro = await id(sql`insert into community_tiers (${own}, portal_id, name, rank) values (${agencyId}, ${subId}, ${subId}, 'Pro', 1) returning id`);
  for (let i = 0; i < 12; i++) people.push(await member(`Person${String.fromCharCode(65 + i)}`, i * 10));
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("many members' levels at once", () => {
  it("agree with app.member_level for every kind of step, points, both and paid tiers", async () => {
    const course = await id(sql`insert into courses (${own}, title, status) values (${agencyId}, ${subId}, 'Course', 'published') returning id`);
    const mod = await id(sql`insert into course_modules (${own}, course_id, title) values (${agencyId}, ${subId}, ${course}, 'M') returning id`);
    const lessons = [];
    for (const title of ["One", "Two"]) lessons.push(await id(sql`insert into course_lessons (${own}, course_id, module_id, title) values (${agencyId}, ${subId}, ${course}, ${mod}, ${title}) returning id`));
    const channel = await id(sql`insert into community_channels (${own}, community_id, name) values (${agencyId}, ${subId}, ${general}, 'wins') returning id`);
    const challenge = await id(sql`insert into community_challenges (${own}, portal_id, title, status, starts_on, days) values (${agencyId}, ${subId}, ${subId}, '7 days', 'published', current_date, 7) returning id`);
    const event = await id(sql`insert into community_events (${own}, community_id, title, starts_at, duration_minutes, join_type, location)
      values (${agencyId}, ${subId}, ${general}, 'Call', now() - interval '2 hours', 60, 'link', 'https://zoom.us/j/8') returning id`);
    const app = await id(sql`insert into community_apps (${own}, portal_id, slug, name, html, allowed_events, status) values (${agencyId}, ${subId}, ${subId}, 'habit', 'Habit', '<p>Hi</p>', '{habit.done}', 'published') returning id`);

    // Person n did the first n % 5 things of each kind, so every step has people on both sides of it.
    for (const [n, c] of people.entries()) {
      const e = await id(sql`insert into course_enrollments (${own}, course_id, contact_id) values (${agencyId}, ${subId}, ${course}, ${c}) returning id`);
      for (const l of lessons.slice(0, n % 3)) await run(sql`insert into lesson_progress (${own}, enrollment_id, lesson_id) values (${agencyId}, ${subId}, ${e}, ${l})`);
      for (let i = 0; i < n % 4; i++) await run(sql`insert into community_posts (${own}, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${general}, ${channel}, ${c}, 'Hi')`);
      for (const kind of ["checkin", "activity"])
        await run(sql`insert into community_member_streaks (${own}, portal_id, contact_id, kind, current, longest) values (${agencyId}, ${subId}, ${subId}, ${c}, ${kind}, 0, ${n % 5})
          on conflict (portal_id, contact_id, kind) do update set longest = excluded.longest`);
      if (n % 2) await run(sql`insert into community_event_attendance (${own}, event_id, contact_id, occurs_at, seconds, source) values (${agencyId}, ${subId}, ${event}, ${c}, now() - interval '2 hours', ${n % 3 ? 300 : 10}, 'youtube_live')`);
      if (n % 3 === 0) await run(sql`insert into community_challenge_members (${own}, challenge_id, contact_id, completed_at) values (${agencyId}, ${subId}, ${challenge}, ${c}, ${n % 2 ? sql`now()` : sql`null`})`);
      if (n % 4 === 1) await run(sql`insert into community_app_events (${own}, app_id, contact_id, event_key, day) values (${agencyId}, ${subId}, ${app}, ${c}, 'habit.done', current_date)`);
      if (n % 5 === 2)
        await run(sql`insert into community_points_ledger (${own}, portal_id, contact_id, rule_key, points, source_type, source_id, day)
          values (${agencyId}, ${subId}, ${subId}, ${c}, 'custom:win', 1, 'test', gen_random_uuid(), current_date)`);
      if (n > 8) await run(sql`insert into community_member_tiers (${own}, portal_id, contact_id, tier_id) values (${agencyId}, ${subId}, ${subId}, ${c}, ${pro})`);
    }
    await addLevel(1, "Start", 0);
    await addLevel(2, "Go", 30);
    const steps = await addLevel(3, "Doer", 0, "steps");
    const both = await addLevel(4, "Both", 60, "both");
    await addLevel(5, "Pro", 100, "points", pro);

    const kinds: [string, object][] = [
      ["lesson_completed", { lesson_id: lessons[0] }],
      ["module_completed", { module_id: mod }],
      ["course_completed", { course_id: course }],
      ["channel_post_count", { channel_id: channel, count: 2 }],
      ["checkin_streak", { days: 3 }],
      ["activity_streak", { days: 2 }],
      ["events_attended", { count: 1 }],
      ["challenge_completed", { challenge_id: challenge }],
      ["app_event", { event_key: "habit.done", app_id: app }],
    ];
    await run(sql`insert into community_custom_point_actions (${own}, portal_id, action_key, label, points) values (${agencyId}, ${subId}, ${subId}, 'win', 'Shared a win', 3)`);
    kinds.push(["custom_action", { action_key: "win" }]);
    await run(sql`insert into community_level_requirements (${own}, portal_id, level_id, kind, config) values (${agencyId}, ${subId}, ${subId}, ${both}, 'activity_streak', '{"days": 1}'::jsonb)`);
    for (const [kind, config] of kinds) {
      await run(sql`delete from community_level_requirements where level_id = ${steps}`);
      await run(sql`insert into community_level_requirements (${own}, portal_id, level_id, kind, config) values (${agencyId}, ${subId}, ${subId}, ${steps}, ${kind}, ${JSON.stringify(config)}::jsonb)`);
      const list = `{${people.join(",")}}`;
      const many = await call<Record<string, number>>(sql`app.student_member_levels(${subId}, ${list}::uuid[])`);
      const each = Object.fromEntries(await Promise.all(people.map(async (c) => [c, await call<number>(sql`app.member_level(${subId}, ${c})`)] as const)));
      expect(many, kind).toEqual(each);
      const met = await Promise.all(people.map((c) => call<boolean>(sql`app.level_requirement_met(${subId}, ${c}, ${kind}, ${JSON.stringify(config)}::jsonb)`)));
      // Someone has done it and someone hasn't, or the check above proves nothing.
      expect(new Set(met).size, kind).toBe(2);
    }
  }, 60_000);

  it("show on the leaderboard, the member list and the directory, and the period never changes them", async () => {
    const top = people[11]!;
    const level = await call<number>(sql`app.member_level(${subId}, ${top})`);
    expect(level).toBe(5);
    const board = await call<{ top: { contact_id: string; level: number }[]; me: { level: number } }>(sql`app.student_leaderboard(${subId}, ${top}, 'all')`);
    expect(board.top.find((r) => r.contact_id === top)!.level).toBe(5);
    expect(board.me.level).toBe(5);
    for (const period of ["all", "month", "week"]) expect((await page(top, { period })).rows.find((r) => r.me)!.level).toBe(5);
    const directory = await call<{ members: { contact_id: string; level: number }[] }>(sql`app.student_member_directory(${subId}, ${top}, null, 'all', 'name', 50, 0)`);
    expect(directory.members.find((m) => m.contact_id === top)!.level).toBe(5);
  });
});

describe("the leaderboard page", () => {
  it("has each level's real rule, reward, people and state; the next one can be gated", async () => {
    await run(sql`update community_levels set reward = 'A free call', description = 'Doers', badge = 'gold_trophy' where portal_id = ${subId} and level = 3`);
    const me = people[1]!; // 10 points and what their posts gave; no custom action, no tier
    const board = await call<Board>(sql`app.student_level_board(${subId}, ${me})`);
    expect(board).toMatchObject({ level: 1, members: 12, any_points: true });
    expect(board.levels.map((l) => [l.level, l.state])).toEqual([[1, "current"], [2, "locked"], [3, "locked"], [4, "locked"], [5, "locked"]]);
    expect(board.levels[1]).toMatchObject({ unlock_mode: "points", min_points: 30, points_left: 30 - (await page(me)).me.points });
    expect(board.levels[2]).toMatchObject({ unlock_mode: "steps", points_left: 0, reward: "A free call", steps: [{ kind: "custom_action", done: false, name: "Shared a win" }] });
    expect(board.levels[4]!.tier).toMatchObject({ name: "Pro", held: false });
    expect(board.levels.reduce((n, l) => n + l.members, 0)).toBe(12);
    for (const l of board.levels) expect(l.top.length).toBeLessThanOrEqual(5);
    // Level 2 by points: the next is the level with steps, not the next one points alone reach.
    const e = await call<{ level: number; next_level: { level: number; unlock_mode: string; steps: unknown[] } }>(sql`app.student_engagement(${subId}, ${people[3]!})`);
    expect(e.level).toBe(2);
    expect(e.next_level).toMatchObject({ level: 3, unlock_mode: "steps" });
    expect(e.next_level.steps).toHaveLength(1);
  });

  it("pages through everyone, finds people by name with their real rank, and always has the member's own", async () => {
    const last = people[0]!;
    const first = await page(last);
    expect(first).toMatchObject({ total: 12, members: 12 });
    expect(first.rows).toHaveLength(5);
    const all = [...first.rows, ...(await page(last, { offset: 5 })).rows, ...(await page(last, { offset: 10 })).rows];
    expect(new Set(all.map((r) => r.contact_id)).size).toBe(12);
    expect(all.map((r) => r.points)).toEqual([...all.map((r) => r.points)].sort((a, b) => b - a));
    expect(all[first.me.position! - 1]!.me).toBe(true);
    const found = await page(last, { q: "personc" });
    expect(found.rows.map((r) => r.name)).toEqual(["PersonC T"]);
    expect(found.rows[0]!.rank).toBe(all.find((r) => r.contact_id === people[2])!.rank);
    expect(found.me.rank).toBe(first.me.rank);
  });

  it("keeps hidden names hidden, from the search too, but not from themselves", async () => {
    const shy = people[10]!;
    await run(sql`insert into community_leaderboard_prefs (${own}, portal_id, contact_id, hide_name) values (${agencyId}, ${subId}, ${subId}, ${shy}, true)`);
    const seen = await page(people[0]!, { limit: 50 });
    expect(seen.rows.some((r) => r.contact_id === shy)).toBe(false);
    expect(seen.rows.filter((r) => r.name === "Anonymous")).toHaveLength(1);
    expect((await page(people[0]!, { q: "personk" })).total).toBe(0);
    expect(JSON.stringify(await call(sql`app.student_level_board(${subId}, ${people[0]!})`))).not.toContain(shy);
    expect((await page(shy, { limit: 50 })).rows.find((r) => r.me)!.contact_id).toBe(shy);
  });

  it("gives nothing to someone without access, and only the portal's server role can call it", async () => {
    const nobody = "00000000-0000-0000-0000-000000000000";
    expect(await page(nobody)).toBeNull();
    expect(await call(sql`app.student_level_board(${subId}, ${nobody})`)).toBeNull();
    for (const fn of ["app.portal_level_looks(uuid)", "app.student_member_levels(uuid, uuid[])", "app.student_level_board(uuid, uuid)", "app.student_board_page(uuid, uuid, text, text, uuid, text, int, int)"]) {
      const [r] = await t.admin.execute(sql`select has_function_privilege('app_service', ${fn}, 'EXECUTE') as s, has_function_privilege('authenticated', ${fn}, 'EXECUTE') as a, has_function_privilege('anon', ${fn}, 'EXECUTE') as n`);
      expect(r, fn).toEqual({ s: true, a: false, n: false });
    }
    for (const fn of ["app.portal_member_levels(uuid, uuid[])", "app.level_step_members(uuid, text, jsonb, uuid[])", "app.member_level_card(uuid, uuid, uuid, int)", "app.portal_level_info(uuid)", "app.board_filters(uuid, uuid)"]) {
      const [r] = await t.admin.execute(sql`select has_function_privilege('app_service', ${fn}, 'EXECUTE') as s, has_function_privilege('authenticated', ${fn}, 'EXECUTE') as a, has_function_privilege('anon', ${fn}, 'EXECUTE') as n`);
      expect(r, fn).toEqual({ s: false, a: false, n: false });
    }
  });

  it("the team reads levels only with Community in the account", async () => {
    const read = (who: string) => as(who, async (tx) => [...(await tx.execute<{ level: number }>(sql`select level from app.team_member_levels(${subId}, ${subId}, ${`{${people[11]}}`}::uuid[])`))]);
    expect((await read(u.owner))[0]!.level).toBe(5);
    expect(await pgError(read(u.noCommunity))).toBe("42501");
    expect(await pgError(read(u.stranger))).toBe("42501");
  });
});

describe("a level's look", () => {
  it("only takes sane badges, https images and short texts", async () => {
    const set = (col: string, value: string) => pgError(run(sql`update community_levels set ${sql.raw(col)} = ${value} where portal_id = ${subId} and level = 2`));
    expect(await set("badge", "Not A Key")).toBe("23514");
    expect(await set("badge_image_url", "http://example.com/a.png")).toBe("23514");
    expect(await set("badge_image_url", 'https://example.com/"x')).toBe("23514");
    expect(await set("description", "x".repeat(201))).toBe("23514");
    expect(await set("reward", "x".repeat(121))).toBe("23514");
    expect(await set("badge_image_url", "https://example.com/a.png")).toBeUndefined();
  });
});

// 1507 reads the portal's levels once instead of seven times: the answer stays the same as the version in 1497.
describe("a member's points and level (app.student_engagement)", () => {
  it("answers as the version before it, for every member, with the portal's own levels and the ready-made ones", async () => {
    const old = await readFile(new URL("../migrations/1497_community_levels_board.sql", import.meta.url), "utf8");
    const from = old.indexOf("CREATE OR REPLACE FUNCTION app.student_engagement(");
    const body = old.slice(from, old.indexOf("--> statement-breakpoint", from));
    await run(sql.raw(body.replace("app.student_engagement(", "app.student_engagement_1497(")));
    const compare = async () => {
      const levels = new Set<number>();
      for (const c of people) {
        const [r] = await run(sql`select app.student_engagement(${subId}, ${c}) as now, app.student_engagement_1497(${subId}, ${c}) as before`);
        expect(r!.now).toEqual(r!.before);
        expect(r!.now).not.toBeNull();
        levels.add((r!.now as { level: number }).level);
      }
      return levels.size;
    };
    await run(sql`insert into community_leaderboard_prefs (${own}, portal_id, contact_id, last_level_seen) values (${agencyId}, ${subId}, ${subId}, ${people[11]!}, 1)
      on conflict (portal_id, contact_id) do update set last_level_seen = 1`);
    expect(await compare()).toBeGreaterThan(1);
    await run(sql`delete from community_levels where portal_id = ${subId}`);
    expect(await compare()).toBeGreaterThan(1);
  });
});
