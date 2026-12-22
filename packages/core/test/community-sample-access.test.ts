import { StandInFailed, withService, withStandInRolledBack, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addModule,
  addSampleMember,
  createAgency,
  createCourse,
  createSubAccount,
  ensureGeneralCommunity,
  isSampleMember,
  readSampleAccess,
  readSampleSetup,
  sampleMember,
  sampleMemberId,
  studentApp,
  studentApps,
  studentAppState,
  studentAppStateSet,
  studentCourse,
  studentEngagement,
  studentHome,
  studentJourney,
  studentLesson,
  studentRewards,
  studentSpace,
  updateCourse,
} from "../src";

// What the sample member can open (docs/COURSES.md "Preview as member"): the lowest paid tier's courses, groups, channels,
// apps, journey and rewards, inside a transaction that is always rolled back.

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
const id: Record<string, string> = {};
const as = <T>(fn: (tx: UserTx) => Promise<T>, who = owner) => withUser(t.admin, { sub: who }, fn);
const one = async (q: ReturnType<typeof sql>) => (await t.admin.execute<{ id: string }>(q))[0]!.id;
const own = () => sql`${agencyId}, ${sub}`;

async function course(account: string, title: string, status: "published" | "draft" = "published") {
  const s = { agencyId, subAccountId: account, userId: owner };
  const c = await as((tx) => createCourse(tx, s, title));
  await as((tx) => updateCourse(tx, account, c, { title, description: "", coverImageUrl: "", status }));
  await as((tx) => addModule(tx, s, c, "Week 1"));
  const mod = await one(sql`select id from course_modules where course_id = ${c}`);
  await as((tx) => addLesson(tx, s, c, mod, `${title} lesson`));
  return c;
}
const tier = (name: string, rank: number) =>
  one(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${own()}, ${sub}, ${name}, ${rank}) returning id`);
async function sell(name: string, amount: number, tierId: string) {
  const p = await one(sql`insert into products (agency_id, sub_account_id, name, amount, status) values (${own()}, ${name}, ${amount}, 'active') returning id`);
  await t.admin.execute(sql`insert into product_tier_access (product_id, agency_id, sub_account_id, tier_id) values (${p}, ${own()}, ${tierId})`);
}
const app = async (slug: string, tierId: string) => {
  const a = await one(sql`insert into community_apps (agency_id, sub_account_id, portal_id, name, slug, status, html) values (${own()}, ${sub}, ${slug}, ${slug}, 'published', '<p>hi</p>') returning id`);
  await t.admin.execute(sql`insert into community_app_tiers (agency_id, sub_account_id, portal_id, app_id, tier_id) values (${own()}, ${sub}, ${a}, ${tierId})`);
  return a;
};
/** Rows in every table of the app: a preview may leave nothing anywhere. */
async function rows() {
  const tables = await t.admin.execute<{ n: string }>(sql`select quote_ident(table_name) as n from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE' order by 1`);
  const [r] = await t.admin.execute<{ c: Record<string, number> }>(
    sql.raw(`select jsonb_object_agg(n, c) as c from (${tables.map((x) => `select '${x.n}' as n, count(*)::int as c from public.${x.n}`).join(" union all ")}) q`),
  );
  return r!.c;
}
/** A read as portalTx does it for the sample member. */
async function preview<T>(fn: (tx: UserTx, me: string) => Promise<T>, account = sub, who = owner) {
  const a = await as((tx) => readSampleAccess(tx, account), who);
  if (!a) return null;
  const s = sampleMember(await as((tx) => readSampleSetup(tx, account), who));
  const me = sampleMemberId(account);
  return withStandInRolledBack(t.admin, { sub: who }, (tx) => addSampleMember(tx, a, me, { points: s.engagement.points, badgeIds: s.engagement.badges.map((b) => b.id) }), (tx) => fn(tx, me));
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Before launch" }));
  await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId: sub }));
  id.entry = await course(sub, "Entry course");
  id.vip = await course(sub, "VIP course");
  id.draft = await course(sub, "Draft course", "draft");
  id.general = await one(sql`select id from communities where sub_account_id = ${sub} and kind = 'general'`);
  // A free tier nobody pays for, then the lowest paid one, then VIP.
  id.free = await tier("Free", 1);
  id.paid = await tier("Starter", 2);
  id.top = await tier("VIP", 3);
  await sell("VIP", 999900, id.top);
  await sell("Starter", 199900, id.paid);
  id.room = await one(sql`insert into communities (agency_id, sub_account_id, portal_id, name, status, kind) values (${own()}, ${sub}, 'Starter room', 'published', 'group') returning id`);
  id.vipRoom = await one(sql`insert into communities (agency_id, sub_account_id, portal_id, name, status, kind) values (${own()}, ${sub}, 'VIP room', 'published', 'group') returning id`);
  for (const [k, c, g] of [[id.paid, id.entry, id.room], [id.paid, id.draft, null], [id.top, id.vip, id.vipRoom]] as const) {
    await t.admin.execute(sql`insert into community_tier_courses (agency_id, sub_account_id, tier_id, course_id) values (${own()}, ${k}, ${c})`);
    if (g) await t.admin.execute(sql`insert into community_tier_groups (agency_id, sub_account_id, tier_id, community_id) values (${own()}, ${k}, ${g})`);
  }
  id.app = await app("tracker", id.paid);
  id.vipApp = await app("vip-tool", id.top);
  await t.admin.execute(sql`insert into community_journey_steps (agency_id, sub_account_id, portal_id, phase_name, title, required_tier_id) values (${own()}, ${sub}, 'Phase 1', 'Say hello', ${id.paid})`);
  await t.admin.execute(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type, team_message) values (${own()}, ${sub}, 'Free call', 5000, 'notify_team', 'Call them')`);
  // An automation that would run for every new contact and course student.
  for (const type of ["contact_created", "course_enrolled"])
    await t.admin.execute(sql`insert into workflows (agency_id, sub_account_id, name, status, trigger) values (${own()}, ${type}, 'active', ${JSON.stringify({ type })}::jsonb)`);
}, 90_000);
afterAll(async () => {
  await t?.cleanup();
});

describe("the sample member's access", () => {
  it("is the lowest paid tier's", async () => {
    expect(await as((tx) => readSampleAccess(tx, sub))).toMatchObject({ tierId: id.paid, courseIds: [id.entry], communityIds: expect.arrayContaining([id.general, id.room]) });
    expect(isSampleMember(sampleMemberId(sub))).toBe(true);
  });

  it("opens the feed, groups, course, apps, journey and rewards, and nothing of a higher tier", async () => {
    const before = await rows();
    const seen = await preview(async (tx, me) => {
      const lessons = await studentCourse(tx, sub, me, id.entry!);
      await studentAppStateSet(tx, sub, me, id.app!, "day", 3);
      return {
        home: await studentHome(tx, sub, me),
        space: await studentSpace(tx, sub, me),
        course: lessons,
        vipCourse: await studentCourse(tx, sub, me, id.vip!),
        apps: await studentApps(tx, sub, me),
        app: await studentApp(tx, sub, me, "tracker"),
        vipApp: await studentApp(tx, sub, me, "vip-tool"),
        state: await studentAppState(tx, sub, me, id.app!),
        journey: await studentJourney(tx, sub, me),
        rewards: await studentRewards(tx, sub, me),
        engagement: await studentEngagement(tx, sub, me),
        lesson: await studentLesson(tx, sub, me, (JSON.stringify(lessons).match(/"id":"([0-9a-f-]{36})","title":"Entry course lesson"/) ?? [])[1] ?? "00000000-0000-0000-0000-000000000000"),
      };
    });
    expect(seen!.space.general).toMatchObject({ id: id.general });
    const groups = JSON.stringify(seen!.space.groups);
    expect(groups).toContain(id.room);
    expect(JSON.stringify(seen!.home)).toContain("Entry course");
    expect(seen!.course).toBeTruthy();
    expect(seen!.vipCourse).toBeNull();
    expect(seen!.app).toMatchObject({ name: "tracker", html: "<p>hi</p>" });
    expect(seen!.vipApp?.html ?? null).toBeNull();
    expect(seen!.state).toMatchObject({ day: 3 });
    expect(JSON.stringify(seen!.journey)).toContain("Say hello");
    expect(JSON.stringify(seen!.rewards)).toContain("Free call");
    expect(seen!.engagement!.points).toBeGreaterThan(0);
    expect(await rows()).toEqual(before);
    // Outside the preview nobody has that id, and the app's state wasn't kept.
    expect(await withService(t.admin, (tx) => studentApp(tx, sub, sampleMemberId(sub), "tracker"))).toBeNull();
    expect(await preview((tx, me) => studentAppState(tx, sub, me, id.app!))).toEqual({});
  });

  it("rolls back when a page's read fails too", async () => {
    const before = await rows();
    await expect(preview(async () => Promise.reject(new Error("page broke")))).rejects.toThrow("page broke");
    expect(await rows()).toEqual(before);
  });

  it("without tiers or products it opens the published courses", async () => {
    const plain = await as((tx) => createSubAccount(tx, { agencyId, name: "No tiers" }));
    await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId: plain }));
    const c = await course(plain, "Only course");
    expect(await as((tx) => readSampleAccess(tx, plain))).toMatchObject({ tierId: null, courseIds: [c] });
    expect(await preview((tx, me) => studentCourse(tx, plain, me, c), plain)).toBeTruthy();
    // Another account's course stays closed to it.
    expect(await preview((tx, me) => studentCourse(tx, sub, me, id.entry!), plain)).toBeNull();
  });

  it("needs the person's own rights: a stranger gets nothing, and a refused stand-in is a StandInFailed", async () => {
    const stranger = await t.createUser("stranger@example.com");
    expect(await as((tx) => readSampleAccess(tx, sub), stranger)).toBeNull();
    const a = (await as((tx) => readSampleAccess(tx, sub)))!;
    await expect(withStandInRolledBack(t.admin, { sub: stranger }, (tx) => addSampleMember(tx, a, sampleMemberId(sub), { points: 1, badgeIds: [] }), async () => "in")).rejects.toBeInstanceOf(StandInFailed);
  });
});
