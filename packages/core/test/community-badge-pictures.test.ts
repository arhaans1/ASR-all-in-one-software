import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addModule,
  awardBadge,
  badgeHowTo,
  badgeShelf,
  createAgency,
  createCourse,
  createSubAccount,
  createWorkflow,
  DEFAULT_SAMPLE_SETUP,
  deleteBadge,
  enrollByEmail,
  ensureGeneralCommunity,
  getEngagementSettings,
  getWorkflow,
  isPreviewStandIn,
  listBadges,
  listPortalMembers,
  normalPortalMember,
  PREVIEW_NEW_MEMBER,
  readSampleSetup,
  sampleMember,
  sampleMemberId,
  saveBadge,
  saveWorkflow,
  setEngagementSettings,
  setLevels,
  studentAllBadges,
  studentBoardPage,
  studentEngagement,
  studentMemberBadges,
  syncBadgeCatalog,
  updateCourse,
  updateWorkflowStep,
} from "../src";

// Badge pictures, the Leaderboard page's Badges section, the sample member and single-step workflow edits
// (docs/COMMUNITY.md "Badges", docs/COURSES.md "Preview as member", docs/AUTOMATIONS-MCP.md).

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
let other: string;
let priya: string;
let asha: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, who = owner) => withUser(t.admin, { sub: who }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = (id = sub) => ({ agencyId, subAccountId: id, userId: owner });
const PIC = "https://cdn.example.com/badges/helper.png";

/** A client account with a live course, its main community and these students. */
async function account(name: string, students: [string, string][]) {
  const id = await as((tx) => createSubAccount(tx, { agencyId, name }));
  const course = await as((tx) => createCourse(tx, scope(id), "Bootcamp"));
  await as((tx) => updateCourse(tx, id, course, { title: "Bootcamp", description: "", coverImageUrl: "", status: "published" }));
  await as((tx) => addModule(tx, { agencyId, subAccountId: id }, course, "Week 1"));
  const mod = (await t.admin.execute<{ id: string }>(sql`select id from course_modules where course_id = ${course}`))[0]!.id;
  await as((tx) => addLesson(tx, { agencyId, subAccountId: id }, course, mod, "One"));
  for (const [email, full] of students) await as((tx) => enrollByEmail(tx, scope(id), course, { email, name: full }));
  await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId: id }));
  return id;
}
const contact = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where email = ${email}`))[0]!.id;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await account("Lets Conceive", [["priya@example.com", "Priya Sharma"], ["asha@example.com", "Asha Rao"]]);
  other = await account("Other Client", [["ravi@example.com", "Ravi Kumar"]]);
  [priya, asha] = [await contact("priya@example.com"), await contact("asha@example.com")];
}, 60_000);
afterAll(async () => {
  await t?.cleanup();
});

describe("badge pictures", () => {
  let helper: string;

  it("an edit that doesn't mention the picture or icon keeps them; clearing them clears them", async () => {
    helper = await as((tx) => saveBadge(tx, scope(), { name: "Helper", description: "Helps people", icon: "star", color: "#1f7a5c", imageUrl: PIC, criteria: "comments", threshold: 10 }));
    const read = async () => (await as((tx) => listBadges(tx, sub))).find((b) => b.id === helper)!;
    await as((tx) => saveBadge(tx, scope(), { id: helper, name: "Super helper", criteria: "comments", threshold: 20 }));
    expect(await read()).toMatchObject({ name: "Super helper", threshold: 20, imageUrl: PIC, icon: "star", description: "Helps people", color: "#1f7a5c" });
    await as((tx) => saveBadge(tx, scope(), { id: helper, name: "Super helper", criteria: "comments", threshold: 20, icon: null }));
    expect(await read()).toMatchObject({ icon: null, imageUrl: PIC });
    await as((tx) => saveBadge(tx, scope(), { id: helper, name: "Super helper", criteria: "comments", threshold: 20, imageUrl: "" }));
    expect((await read()).imageUrl).toBeNull();
    await as((tx) => saveBadge(tx, scope(), { id: helper, name: "Super helper", criteria: "comments", threshold: 20, imageUrl: PIC }));
    expect((await read()).imageUrl).toBe(PIC);
  });

  it("a member sees every badge that's on, with its picture and how to earn it, and which are theirs", async () => {
    const hidden = await as((tx) => saveBadge(tx, scope(), { name: "Secret", criteria: "points", threshold: 5, enabled: false }));
    const founder = await as((tx) => saveBadge(tx, scope(), { name: "Founder", criteria: "manual", icon: "🚀" }));
    await as((tx) => awardBadge(tx, scope(), founder, priya));
    const mine = (await server((tx) => studentAllBadges(tx, sub, priya)))!;
    expect(mine.find((b) => b.id === helper)).toMatchObject({ name: "Super helper", image_url: PIC, how: "Write 20 comments", earned: false, awarded_at: null });
    expect(mine.find((b) => b.id === founder)).toMatchObject({ how: "Given by the team", icon: "🚀", earned: true });
    expect(mine.find((b) => b.id === founder)!.awarded_at).toBeTruthy();
    expect(mine.some((b) => b.id === hidden)).toBe(false);
    // The same badges for someone else, none of them earned.
    const hers = (await server((tx) => studentAllBadges(tx, sub, asha)))!;
    expect(hers.map((b) => b.id).sort()).toEqual(mine.map((b) => b.id).sort());
    expect(hers.every((b) => !b.earned)).toBe(true);
    // Off the list once the badge is deleted.
    await as((tx) => deleteBadge(tx, sub, hidden));
    const settings = (await t.admin.execute<{ c: { name: string }[] }>(sql`select widgets -> 'badgeCatalog' as c from community_engagement_settings where portal_id = ${sub}`))[0]!.c;
    expect(settings.map((c) => c.name)).toEqual(expect.arrayContaining(["Super helper", "Founder"]));
    expect(settings.some((c) => c.name === "Secret")).toBe(false);
  });

  it("another account's member sees neither these badges nor whose they are", async () => {
    const ravi = await contact("ravi@example.com");
    expect(await server((tx) => studentAllBadges(tx, sub, ravi))).toBeNull();
    expect((await server((tx) => studentAllBadges(tx, other, ravi)))!.some((b) => b.name === "Founder")).toBe(false);
    expect(await server((tx) => studentMemberBadges(tx, other, [priya]))).toEqual({});
  });

  it("names carry only earned badges and nothing else of the member's", async () => {
    const r = await server((tx) => studentMemberBadges(tx, sub, [priya, asha, null, "nope", priya]));
    expect(Object.keys(r)).toEqual([priya]);
    expect(r[priya]).toEqual([{ id: expect.any(String), name: "Founder", icon: "🚀", color: null, image_url: null }]);
  });

  it("saving the feed's widgets keeps the list of badges, and the list never shows up as a widget", async () => {
    await as((tx) => setEngagementSettings(tx, scope(), { widgets: { hero: { enabled: true, title: "Hi" } } }));
    expect((await as((tx) => getEngagementSettings(tx, sub))).widgets).not.toHaveProperty("badgeCatalog");
    expect((await server((tx) => studentAllBadges(tx, sub, priya)))!.find((b) => b.id === helper)).toMatchObject({ image_url: PIC, how: "Write 20 comments" });
    // Nothing to change: nothing written (no audit noise when the team just opens the page).
    expect(await as((tx) => syncBadgeCatalog(tx, scope()))).toBe(false);
  });

  it("someone who can't moderate the community changes nothing by opening the page", async () => {
    const stranger = await t.createUser("stranger@example.com");
    await t.admin.execute(sql`update community_engagement_settings set widgets = widgets - 'badgeCatalog' where portal_id = ${sub}`);
    expect(await as((tx) => syncBadgeCatalog(tx, scope()), stranger)).toBe(false);
    // Members still see every badge by name until the team's next visit fills in the looks.
    const before = (await server((tx) => studentAllBadges(tx, sub, asha)))!;
    expect(before.find((b) => b.id === helper)).toMatchObject({ name: "Super helper", image_url: null, earned: false });
    expect(before.find((b) => b.name === "7-day streak")?.how ?? "Be active 7 days in a row").toBe("Be active 7 days in a row");
    expect(await as((tx) => syncBadgeCatalog(tx, scope()))).toBe(true);
    expect((await server((tx) => studentAllBadges(tx, sub, asha)))!.find((b) => b.id === helper)!.image_url).toBe(PIC);
  });

  it("a very long list of badges still fits in the settings row", async () => {
    const id = await account("Many badges", []);
    for (let i = 0; i < 60; i++) {
      await t.admin.execute(sql`insert into community_badges (agency_id, sub_account_id, portal_id, name, description, image_url, criteria, threshold, position)
        values (${agencyId}, ${id}, ${id}, ${`Badge ${i}`}, ${"d".repeat(300)}, ${`https://cdn.example.com/${"x".repeat(200)}`}, 'points', ${i + 1}, ${i + 10})`);
    }
    expect(await as((tx) => syncBadgeCatalog(tx, scope(id)))).toBe(true);
    await as((tx) => setEngagementSettings(tx, scope(id), { widgets: { hero: { enabled: true, title: "T".repeat(80), body: "b".repeat(300), imageUrl: `https://x.test/${"y".repeat(900)}`, ctaUrl: `https://x.test/${"y".repeat(900)}` } } }));
  });

  it("how to earn each kind reads as a sentence; unknown badges fall back", () => {
    expect(badgeHowTo("points", 1500)).toBe("Earn 1,500 points");
    expect(badgeHowTo("streak", 21)).toBe("Be active 21 days in a row");
    expect(badgeHowTo("posts", 1)).toBe("Write your first post");
    expect(badgeHowTo("constructor", 1)).toMatch(/ask the team/);
    const old = { id: "x", name: "Old", description: null, icon: null, color: null, image_url: PIC };
    expect(badgeShelf({ enabled: [{ id: "y", name: "21-day streak" }], catalog: [], earned: [old] })).toMatchObject([{ id: "y", icon: "zap", how: "Be active 21 days in a row", earned: false }, { id: "x", earned: true, image_url: PIC }]);
  });
});

describe("the sample member before launch", () => {
  it("shows the portal's own levels and badges, some earned and some not, and saves nothing", async () => {
    const id = await account("New community", []);
    await as((tx) => setLevels(tx, scope(id), [{ level: 1, name: "Seed", minPoints: 0 }, { level: 2, name: "Sprout", minPoints: 10 }, { level: 3, name: "Bloom", minPoints: 100, badgeImageUrl: PIC }]));
    await as((tx) => saveBadge(tx, scope(id), { name: "Talker", criteria: "comments", threshold: 5, imageUrl: PIC }));
    await as((tx) => saveBadge(tx, scope(id), { name: "Legend", criteria: "points", threshold: 5000 }));
    expect(await as((tx) => normalPortalMember(tx, id))).toBeNull();
    const counts = async () =>
      (await t.admin.execute(sql`select (select count(*) from contacts)::int as contacts, (select count(*) from community_members)::int as members, (select count(*) from community_points_ledger)::int as points,
        (select count(*) from community_member_badges)::int as badges, (select count(*) from course_enrollments)::int as students`))[0];
    const before = await counts();
    const s = sampleMember(await as((tx) => readSampleSetup(tx, id)), new Date("2026-12-22T06:00:00Z"));
    expect(s.engagement).toMatchObject({ level: 2, level_name: "Sprout", points: 55, streaks: { activity: { current: 7 } }, next_level: { level: 3, name: "Bloom", points_left: 45, badge_image_url: PIC } });
    expect(s.levelBoard.levels.map((l) => l.state)).toEqual(["finished", "current", "locked"]);
    expect(s.badges.find((b) => b.name === "Talker")).toMatchObject({ earned: true, image_url: PIC, how: "Write 5 comments" });
    expect(s.badges.find((b) => b.name === "Legend")).toMatchObject({ earned: false, how: "Earn 5,000 points" });
    expect(s.engagement.badges.map((b) => b.name)).toContain("Talker");
    expect(s.log.length).toBeGreaterThan(3);
    // Never counted, listed or saved.
    expect(s.levelBoard.levels.every((l) => l.members === 0 && l.top.length === 0)).toBe(true);
    expect(await counts()).toEqual(before);
    expect((await as((tx) => listPortalMembers(tx, id))).members).toEqual([]);
    // To the portal's own reads it's nobody, outside a preview.
    expect(await server((tx) => studentEngagement(tx, id, sampleMemberId(id)))).toBeNull();
    expect(await server((tx) => studentBoardPage(tx, id, sampleMemberId(id)))).toBeNull();
  });

  it("works with the defaults alone and with odd setups", () => {
    const d = sampleMember(DEFAULT_SAMPLE_SETUP);
    expect(d.engagement).toMatchObject({ level: 3, points: 42, level_name: "Contributor" });
    expect(d.badges.map((b) => b.earned)).toEqual([true, false, false]);
    const one = sampleMember({ ...DEFAULT_SAMPLE_SETUP, levels: DEFAULT_SAMPLE_SETUP.levels.slice(0, 1), badges: [], rules: [] });
    expect(one.engagement).toMatchObject({ level: 1, next_level: null, badges: [] });
    expect(isPreviewStandIn(sampleMemberId(sub)) && isPreviewStandIn(PREVIEW_NEW_MEMBER)).toBe(true);
  });
});

describe("updateWorkflowStep", () => {
  it("changes one step and leaves the rest, only in its own account", async () => {
    const id = await as((tx) => createWorkflow(tx, scope(), "Welcome"));
    const steps = [
      { id: "a", type: "add_tag" as const, tag: "lead" },
      { id: "w", type: "wait" as const, amount: 1, unit: "days" as const },
      { id: "i", type: "if_else" as const, condition: "has_tag" as const, tag: "vip", yes: [{ id: "y", type: "add_tag" as const, tag: "priority" }], no: [{ id: "n", type: "wait" as const, amount: 2, unit: "hours" as const }] },
    ];
    await as((tx) => saveWorkflow(tx, sub, id, { name: "Welcome", trigger: { type: "tag_added", tag: "new" }, steps, allowReentry: false }));
    const before = (await as((tx) => getWorkflow(tx, sub, id)))!;
    // Two edits at the same moment both stay.
    await Promise.all([
      as((tx) => updateWorkflowStep(tx, sub, id, "w", (s) => ({ ...s, amount: 5 }))),
      as((tx) => updateWorkflowStep(tx, sub, id, "n", (s) => ({ ...s, amount: 9 }))),
    ]);
    const after = (await as((tx) => getWorkflow(tx, sub, id)))!;
    const want = structuredClone(before);
    (want.steps[1] as { amount: number }).amount = 5;
    (want.steps[2] as unknown as { no: { amount: number }[] }).no[0]!.amount = 9;
    expect(after).toEqual(want);
    await expect(as((tx) => updateWorkflowStep(tx, sub, id, "nope", (s) => s))).rejects.toThrow(/No step with id "nope".*a \(add_tag\), w \(wait\)/);
    await expect(as((tx) => updateWorkflowStep(tx, sub, id, "w", (s) => ({ ...s, amount: 9999 })))).rejects.toThrow(/wait/);
    await expect(as((tx) => updateWorkflowStep(tx, sub, id, "w", (s) => ({ ...s, amout: 3 })))).rejects.toThrow(/no field "amout"/);
    await expect(as((tx) => updateWorkflowStep(tx, sub, id, "w", (s) => ({ ...s, type: "add_tag", tag: "x" })))).rejects.toThrow(/type can't change/);
    // Another account's id never reaches it.
    expect(await as((tx) => updateWorkflowStep(tx, other, id, "w", (s) => ({ ...s, amount: 1 })))).toBeNull();
    expect(await as((tx) => getWorkflow(tx, sub, id))).toEqual(want);
  });
});
