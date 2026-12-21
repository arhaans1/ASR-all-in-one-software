import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withService, withUser, type UserTx } from "../src/client";
import { subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Mini apps in the member portal (1495): members open published apps of the portal in view (tiers gate them), save
 * their own state (16 KB a key, 100 keys) and send only the app's allowed events; the 'checkin' event is the daily
 * check-in, once a day across mini apps, check-in channel posts and the button. Only app_service calls the functions.
 */

let t: TestDb;
const u = {} as Record<"owner" | "viewer" | "stranger", string>;
let agencyId: string;
let subId: string;
let general: string;
let otherPortal: string;
let basic: string;
let pro: string;
let otherAgencySub: string;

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
const addApp = (slug: string, extra: { status?: string; events?: string[]; placements?: string[]; portal?: string } = {}) =>
  id(sql`insert into community_apps (agency_id, sub_account_id, portal_id, slug, name, html, js, allowed_events, placements, status)
    values (${agencyId}, ${subId}, ${extra.portal ?? subId}, ${slug}, ${"App " + slug}, '<p>Hi</p>', 'asrApp.ready()',
      ${`{${(extra.events ?? []).join(",")}}`}::text[], ${`{${(extra.placements ?? ["community", "courses"]).join(",")}}`}::text[],
      ${extra.status ?? "published"}) returning id`);
const setState = (contact: string, app: string, key: string, value: unknown) =>
  call<{ ok: boolean; reason?: string }>(sql`app.student_app_state_set(${subId}, ${contact}, ${app}, ${key}, ${value === null ? null : JSON.stringify(value)}::jsonb)`);
const event = (contact: string, app: string, key: string, payload: unknown = {}) =>
  call<{ ok: boolean; reason?: string; checkin?: { ok: boolean; new?: boolean; points?: number } }>(
    sql`app.student_app_event(${subId}, ${contact}, ${app}, ${key}, ${JSON.stringify(payload)}::jsonb)`,
  );

beforeAll(async () => {
  t = await createTestDb();
  u.owner = await t.createUser("apps-owner@example.com");
  u.viewer = await t.createUser("apps-viewer@example.com");
  u.stranger = await t.createUser("apps-stranger@example.com");
  agencyId = await as(u.owner, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'apps-agency') as id`))[0]!.id);
  subId = await as(u.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  const otherAgency = await as(u.stranger, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Other', 'apps-other') as id`))[0]!.id);
  otherAgencySub = await as(u.stranger, async (tx) => (await tx.insert(subAccounts).values({ agencyId: otherAgency, name: "Theirs" }).returning())[0]!.id);
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subId, userId: u.viewer, role: "user", modules: ["community"] });
  general = (await one<{ id: string }>(sql`select app.ensure_general_community(${subId}) as id`))!.id;
  await t.admin.execute(sql`update communities set status = 'published' where id = ${general}`);
  otherPortal = await id(sql`insert into portals (agency_id, sub_account_id, name) values (${agencyId}, ${subId}, 'Second') returning id`);
  basic = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${subId}, 'Basic', 1) returning id`);
  pro = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${subId}, 'Pro', 2) returning id`);
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("opening apps", () => {
  it("lists the portal's published apps by placement, and opens one by slug or id with the member's state", async () => {
    const habit = await addApp("habit-tracker", { events: ["habit.done"] });
    await addApp("course-notes", { placements: ["courses"] });
    await addApp("secret-link", { placements: [] });
    await addApp("draft-app", { status: "draft" });
    await addApp("old-app", { status: "archived" });
    await addApp("elsewhere", { portal: otherPortal });
    const m = await member("opener@example.com");

    const all = await call<{ slug: string; locked: boolean }[]>(sql`app.student_apps(${subId}, ${m}, null)`);
    expect(all.map((a) => a.slug)).toEqual(["course-notes", "habit-tracker", "secret-link"]);
    expect(all.every((a) => !a.locked)).toBe(true);
    expect((await call<{ slug: string }[]>(sql`app.student_apps(${subId}, ${m}, 'community')`)).map((a) => a.slug)).toEqual(["habit-tracker"]);
    expect((await call<{ slug: string }[]>(sql`app.student_apps(${subId}, ${m}, 'courses')`)).map((a) => a.slug)).toEqual(["course-notes", "habit-tracker"]);

    const open = await call<Record<string, unknown>>(sql`app.student_app(${subId}, ${m}, 'habit-tracker')`);
    expect(open).toMatchObject({ id: habit, slug: "habit-tracker", locked: false, html: "<p>Hi</p>", js: "asrApp.ready()", allowed_events: ["habit.done"], state: {}, checkins: true });
    expect(await call(sql`app.student_app(${subId}, ${m}, ${habit})`)).toMatchObject({ slug: "habit-tracker" });
    // A link-only app opens by its link; drafts, archived apps and other portals' apps don't.
    expect(await call(sql`app.student_app(${subId}, ${m}, 'secret-link')`)).toMatchObject({ slug: "secret-link" });
    for (const slug of ["draft-app", "old-app", "elsewhere", "nope"]) expect(await call(sql`app.student_app(${subId}, ${m}, ${slug})`)).toBeNull();

    // Not a member of the portal: nothing.
    const outsider = await id(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subId}, 'Out', 'out@example.com') returning id`);
    expect(await call(sql`app.student_apps(${subId}, ${outsider}, null)`)).toBeNull();
    expect(await call(sql`app.student_app(${subId}, ${outsider}, 'habit-tracker')`)).toBeNull();
    expect(await call(sql`app.student_app(${otherAgencySub}, ${m}, 'habit-tracker')`)).toBeNull();
  });

  it("gates apps by tier: the tier or a higher one opens it, and a locked app shows no code", async () => {
    const vip = await addApp("vip-preview", { events: ["checkin"] });
    await t.admin.execute(sql`insert into community_app_tiers (agency_id, sub_account_id, portal_id, app_id, tier_id) values (${agencyId}, ${subId}, ${subId}, ${vip}, ${basic})`);
    const m = await member("tiered@example.com");
    const locked = await call<Record<string, unknown>>(sql`app.student_app(${subId}, ${m}, 'vip-preview')`);
    expect(locked).toMatchObject({ locked: true, tiers: [{ id: basic, name: "Basic" }] });
    expect(locked).not.toHaveProperty("html");
    expect(locked).not.toHaveProperty("js");
    expect(locked).not.toHaveProperty("state");
    expect(await setState(m, vip, "k", 1)).toEqual({ ok: false, reason: "locked" });
    expect(await event(m, vip, "checkin")).toEqual({ ok: false, reason: "locked" });
    expect(await call(sql`app.student_app_state(${subId}, ${m}, ${vip})`)).toBeNull();
    // Pro is higher than Basic: it opens.
    await t.admin.execute(sql`insert into community_member_tiers (agency_id, sub_account_id, portal_id, contact_id, tier_id) values (${agencyId}, ${subId}, ${subId}, ${m}, ${pro})`);
    expect(await call(sql`app.student_app(${subId}, ${m}, 'vip-preview')`)).toMatchObject({ locked: false, js: "asrApp.ready()" });
    // A tier from another portal can't be chosen.
    const far = await id(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subId}, ${otherPortal}, 'Far', 1) returning id`);
    expect(await pgError(t.admin.execute(sql`insert into community_app_tiers (agency_id, sub_account_id, portal_id, app_id, tier_id) values (${agencyId}, ${subId}, ${subId}, ${vip}, ${far})`))).toBe("23503");
  });
});

describe("state", () => {
  it("saves, replaces and removes a member's own keys, 16 KB a value and 100 keys", async () => {
    const app = await addApp("journal");
    const m = await member("writer@example.com");
    const other = await member("other-writer@example.com");
    expect(await setState(m, app, "streak", { days: 3 })).toEqual({ ok: true });
    expect(await setState(m, app, "streak", { days: 4 })).toEqual({ ok: true });
    expect(await setState(m, app, "notes", ["a", "b"])).toEqual({ ok: true });
    expect(await call(sql`app.student_app_state(${subId}, ${m}, ${app})`)).toEqual({ streak: { days: 4 }, notes: ["a", "b"] });
    expect(await call(sql`app.student_app_state(${subId}, ${other}, ${app})`)).toEqual({});
    expect(await call(sql`app.student_app(${subId}, ${m}, 'journal')`)).toMatchObject({ state: { streak: { days: 4 }, notes: ["a", "b"] } });
    expect(await setState(m, app, "notes", null)).toEqual({ ok: true });
    expect(await call(sql`app.student_app_state(${subId}, ${m}, ${app})`)).toEqual({ streak: { days: 4 } });

    expect(await setState(m, app, "bad key!", 1)).toEqual({ ok: false, reason: "bad_key" });
    expect(await setState(m, app, "k".repeat(81), 1)).toEqual({ ok: false, reason: "bad_key" });
    expect(await setState(m, app, "big", "x".repeat(16_383))).toEqual({ ok: false, reason: "too_big" });
    expect(await setState(m, app, "fits", "x".repeat(16_380))).toEqual({ ok: true });

    for (let i = (await q(sql`select 1 from community_app_state where app_id = ${app} and contact_id = ${m}`)).length; i < 100; i++) await setState(m, app, `k${i}`, i);
    expect(await setState(m, app, "one-more", 1)).toEqual({ ok: false, reason: "too_many" });
    // Changing a key that's there still works at the cap.
    expect(await setState(m, app, "streak", { days: 5 })).toEqual({ ok: true });
    expect(await setState(m, "00000000-0000-4000-8000-000000000000", "k", 1)).toEqual({ ok: false, reason: "not_found" });
  });

  it("the team reads members' state and events (Community); members' rows aren't written by the team or anon", async () => {
    const app = await addApp("readable", { events: ["done"] });
    const m = await member("readable@example.com");
    await setState(m, app, "k", 1);
    await event(m, app, "done");
    const count = (user: string, query: ReturnType<typeof sql>) => as(user, (tx) => tx.execute(query)).then((r) => [...r].length);
    expect(await count(u.viewer, sql`select 1 from community_app_state where app_id = ${app}`)).toBe(1);
    expect(await count(u.viewer, sql`select 1 from community_app_events where app_id = ${app}`)).toBe(1);
    expect(await count(u.stranger, sql`select 1 from community_app_state where app_id = ${app}`)).toBe(0);
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`insert into community_app_state (agency_id, sub_account_id, app_id, contact_id, state_key, value) values (${agencyId}, ${subId}, ${app}, ${m}, 'x', '1')`)))).toBe("42501");
    // Only app_service may call the portal's functions.
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.student_app_state_set(${subId}, ${m}, ${app}, 'k', '2'::jsonb)`)))).toBe("42501");
    expect(await pgError(as(u.owner, (tx) => tx.execute(sql`select app.student_apps(${subId}, ${m}, null)`)))).toBe("42501");
  });
});

describe("events and check-ins", () => {
  it("records only allowed events with an object payload, on the account's day, up to 500 a day", async () => {
    const app = await addApp("habits", { events: ["habit.done", "level:up"] });
    const m = await member("eventful@example.com");
    expect(await event(m, app, "habit.done", { habit: "water" })).toEqual({ ok: true });
    expect(await event(m, app, "level:up")).toEqual({ ok: true });
    expect(await event(m, app, "sneaky")).toEqual({ ok: false, reason: "not_allowed" });
    expect(await event(m, app, "checkin")).toEqual({ ok: false, reason: "not_allowed" });
    expect(await event(m, app, "habit.done", [1, 2])).toEqual({ ok: false, reason: "bad_payload" });
    expect(await event(m, app, "habit.done", { big: "x".repeat(4000) })).toEqual({ ok: false, reason: "bad_payload" });
    const rows = await q<{ event_key: string; payload: unknown; today: boolean }>(
      sql`select event_key, payload, day = app.account_day(${subId}, now()) as today from community_app_events where contact_id = ${m} order by created_at, event_key`,
    );
    expect(rows).toEqual([
      { event_key: "habit.done", payload: { habit: "water" }, today: true },
      { event_key: "level:up", payload: {}, today: true },
    ]);
    // They count toward 'app_event' steps.
    expect(await call<boolean>(sql`app.level_requirement_met(${subId}, ${m}, 'app_event', ${JSON.stringify({ event_key: "habit.done", app_id: app })}::jsonb)`)).toBe(true);

    await t.admin.execute(sql`insert into community_app_events (agency_id, sub_account_id, app_id, contact_id, event_key, day)
      select ${agencyId}, ${subId}, ${app}, ${m}, 'habit.done', app.account_day(${subId}, now()) from generate_series(1, 498)`);
    expect(await event(m, app, "habit.done")).toEqual({ ok: false, reason: "limit" });
  });

  it("checks a member in once a day across mini apps, a check-in channel and the button (no double points)", async () => {
    const a = await addApp("checkin-a", { events: ["checkin"] });
    const b = await addApp("checkin-b", { events: ["checkin"] });
    const m = await member("checker@example.com");
    const first = await event(m, a, "checkin", { mood: "great" });
    expect(first).toMatchObject({ ok: true, checkin: { ok: true, new: true, points: 1, streak: 1 } });
    expect(await event(m, a, "checkin")).toMatchObject({ ok: true, checkin: { ok: true, new: false, points: 0 } });
    expect(await event(m, b, "checkin")).toMatchObject({ ok: true, checkin: { ok: true, new: false, points: 0 } });
    expect(await call(sql`app.student_checkin(${subId}, ${m})`)).toMatchObject({ ok: true, new: false, points: 0 });
    // A check-in channel post that day changes nothing either.
    const daily = await id(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${general}, 'daily') returning id`);
    await t.admin.execute(sql`insert into community_channel_points_rules (agency_id, sub_account_id, portal_id, channel_id, points, counts_as_checkin) values (${agencyId}, ${subId}, ${subId}, ${daily}, 0, true)`);
    await t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_contact_id, body) values (${agencyId}, ${subId}, ${general}, ${daily}, ${m}, 'Here')`);
    expect(await q(sql`select source from community_checkins where contact_id = ${m}`)).toEqual([{ source: "app_event" }]);
    const pts = await one<{ n: number; pts: number }>(sql`select count(*)::int as n, coalesce(sum(points), 0)::int as pts from community_points_ledger where contact_id = ${m} and rule_key = 'daily_check_in'`);
    expect(pts).toEqual({ n: 1, pts: 1 });
    // One 'checkin' event a day per app.
    expect(await q(sql`select app_id from community_app_events where contact_id = ${m} and event_key = 'checkin' order by app_id`)).toHaveLength(2);

    // The button first: the app's check-in that day gives nothing more.
    const n = await member("button-first@example.com");
    expect(await call(sql`app.student_checkin(${subId}, ${n})`)).toMatchObject({ new: true, points: 1 });
    expect(await event(n, a, "checkin")).toMatchObject({ ok: true, checkin: { new: false, points: 0 } });

    // Check-ins off: the event is kept, the check-in isn't.
    await t.admin.execute(sql`insert into community_engagement_settings (agency_id, sub_account_id, portal_id, checkins_enabled) values (${agencyId}, ${subId}, ${subId}, false)
      on conflict (portal_id) do update set checkins_enabled = false`);
    const o = await member("off@example.com");
    expect(await event(o, a, "checkin")).toMatchObject({ ok: true, checkin: { ok: false, reason: "off" } });
    expect(await call(sql`app.student_app(${subId}, ${o}, 'checkin-a')`)).toMatchObject({ checkins: false });
    expect(await q(sql`select 1 from community_checkins where contact_id = ${o}`)).toEqual([]);
    await t.admin.execute(sql`update community_engagement_settings set checkins_enabled = true where portal_id = ${subId}`);
  });
});
