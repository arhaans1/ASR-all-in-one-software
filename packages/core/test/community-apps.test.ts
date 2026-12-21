import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  APP_STARTER,
  appDocument,
  appEventProblem,
  appSlug,
  appStateProblem,
  createAgency,
  createSubAccount,
  deleteCommunityApp,
  getCommunityApp,
  listCommunityAppEvents,
  listCommunityApps,
  listCommunityAppState,
  parseAppRequest,
  saveCommunityApp,
  scriptJson,
  setCommunityAppStatus,
  setCommunityAppTiers,
  studentApp,
  studentAppEvent,
  studentApps,
  studentAppState,
  studentAppStateSet,
  type AppBoot,
} from "../src";

const boot: AppBoot = {
  app: { id: "a", slug: "s", name: "N", version: 1 },
  member: { firstName: "Priya" },
  state: {},
  allowedEvents: [],
  checkinsEnabled: true,
  placement: "community",
};

describe("mini app runtime", () => {
  it("makes app addresses from names", () => {
    expect(appSlug("Habit Tracker!")).toBe("habit-tracker");
    expect(appSlug("  Café  Journey  ")).toBe("cafe-journey");
    expect(appSlug("x")).toBe("app-x");
    expect(appSlug("✨")).toBe("app-1");
    expect(appSlug("a".repeat(80))).toHaveLength(60);
  });

  it("builds a document whose data and code can't end their own script or style early", () => {
    const doc = appDocument(
      { html: "<p>Hi</p>", css: "p{color:red}</style><script>alert(1)</script>", js: "var s = '</script><b>'; <!-- x" },
      { ...boot, state: { note: "</script><script>alert('x')</script>\u2028" }, brand: "#123456" },
    );
    expect(doc.startsWith("<!doctype html>")).toBe(true);
    expect(doc).toContain('http-equiv="Content-Security-Policy"');
    expect(doc).toContain("--brand:#123456");
    // The member's own state stays JSON inside its script.
    expect(doc).not.toContain("</script><script>alert('x')");
    expect(doc).toContain("\\u003c/script\\u003e");
    expect(doc).toContain("<\\/script><b>");
    expect(doc).toContain("<\\/style><script>");
    // Only the base and the app's own style elements end (a "</script>" left inside a style is plain text there).
    expect(doc.match(/<\/style>/g)).toHaveLength(2);
    expect(doc.split("<style>")[2]!.split("</style>")[0]).toContain("<script>alert(1)</script>");
    expect(JSON.parse(scriptJson({ a: "<&>\u2028" }).replace(/\\u2028/g, "\\u2028"))).toEqual({ a: "<&>\u2028" });
    // A brand that isn't a colour falls back.
    expect(appDocument({ html: "", css: "", js: "" }, { ...boot, brand: "red;}body{display:none" })).toContain("--brand:#4f46e5");
  });

  it("accepts only well-formed requests from an app", () => {
    expect(parseAppRequest({ __asrApp: 1, id: 1, op: "setState", key: "k", value: { a: 1 } })).toEqual({ __asrApp: 1, id: 1, op: "setState", key: "k", value: { a: 1 } });
    expect(parseAppRequest({ __asrApp: 1, id: 2, op: "event", key: "checkin" })).toMatchObject({ op: "event", key: "checkin" });
    expect(parseAppRequest({ __asrApp: 1, op: "resize", height: 300 })).toEqual({ __asrApp: 1, op: "resize", height: 300 });
    expect(parseAppRequest({ __asrApp: 1, id: 1.5, op: "getState" })).toBeNull();
    expect(parseAppRequest({ __asrApp: 1, id: 1, op: "deleteEverything" })).toBeNull();
    expect(parseAppRequest({ id: 1, op: "getState" })).toBeNull();
    expect(parseAppRequest("hello")).toBeNull();
  });

  it("checks state and events before a round trip", () => {
    expect(appStateProblem("streak", { days: 1 })).toBeNull();
    expect(appStateProblem("streak", null)).toBeNull();
    expect(appStateProblem("bad key", 1)).toMatch(/State keys/);
    expect(appStateProblem("big", "x".repeat(16_383))).toMatch(/16 KB/);
    expect(appEventProblem("habit.done", { a: 1 }, ["habit.done"])).toBeNull();
    expect(appEventProblem("other", {}, ["habit.done"])).toMatch(/allowed events/);
    expect(appEventProblem("habit.done", [1], ["habit.done"])).toMatch(/one object/);
    expect(appEventProblem("habit.done", { x: "y".repeat(4000) }, ["habit.done"])).toMatch(/4,000/);
  });
});

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let contactId: string;
let tier: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("apps-owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr-apps" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach" }));
  const [g] = [...(await t.admin.execute<{ id: string }>(sql`select app.ensure_general_community(${subAccountId}) as id`))];
  await t.admin.execute(sql`update communities set status = 'published' where id = ${g!.id}`);
  const [c] = [...(await t.admin.execute<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${subAccountId}, 'Priya', 'priya@example.com') returning id`))];
  contactId = c!.id;
  await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subAccountId}, ${g!.id}, ${contactId})`);
  const [tr] = [...(await t.admin.execute<{ id: string }>(sql`insert into community_tiers (agency_id, sub_account_id, portal_id, name, rank) values (${agencyId}, ${subAccountId}, ${subAccountId}, 'Gold', 1) returning id`))];
  tier = tr!.id;
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

describe("mini apps: the team and the portal", () => {
  it("creates, edits, gates, publishes and deletes an app; members use it", async () => {
    const id = await as((tx) => saveCommunityApp(tx, scope(), { name: "Daily Check-in", ...APP_STARTER, allowedEvents: "checkin, mood.logged" }));
    let app = (await as((tx) => getCommunityApp(tx, subAccountId, id)))!;
    expect(app).toMatchObject({ slug: "daily-check-in", status: "draft", version: 1, allowedEvents: ["checkin", "mood.logged"], placements: ["community", "courses"], tiers: [] });
    // A draft isn't in the portal.
    expect(await svc((tx) => studentApp(tx, subAccountId, contactId, "daily-check-in"))).toBeNull();

    // Same address twice: a clear message.
    await expect(as((tx) => saveCommunityApp(tx, scope(), { name: "Other", slug: "daily-check-in" }))).rejects.toThrow(/already uses the address/);
    await expect(as((tx) => saveCommunityApp(tx, scope(), { name: "Bad", allowedEvents: ["Not Valid"] }))).rejects.toThrow(/Event names/);
    // Publishing needs code.
    const empty = await as((tx) => saveCommunityApp(tx, scope(), { name: "Empty" }));
    await expect(as((tx) => setCommunityAppStatus(tx, scope(), empty, "published"))).rejects.toThrow(/HTML or JavaScript/);

    // Renaming keeps the address; changing the code bumps the version.
    await as((tx) => saveCommunityApp(tx, scope(), { id, name: "Check in", status: "published" }));
    app = (await as((tx) => getCommunityApp(tx, subAccountId, id)))!;
    expect(app).toMatchObject({ name: "Check in", slug: "daily-check-in", status: "published", version: 1 });
    await as((tx) => saveCommunityApp(tx, scope(), { id, name: "Check in", js: "asrApp.ready(function(){})" }));
    expect((await as((tx) => getCommunityApp(tx, subAccountId, id)))!.version).toBe(2);

    // Members open it, save state and check in once.
    expect((await svc((tx) => studentApps(tx, subAccountId, contactId, "community"))).map((a) => a.slug)).toEqual(["daily-check-in"]);
    const open = (await svc((tx) => studentApp(tx, subAccountId, contactId, "daily-check-in")))!;
    expect(open).toMatchObject({ locked: false, version: 2, js: "asrApp.ready(function(){})", state: {} });
    await svc((tx) => studentAppStateSet(tx, subAccountId, contactId, id, "mood", { today: "great" }));
    expect(await svc((tx) => studentAppState(tx, subAccountId, contactId, id))).toEqual({ mood: { today: "great" } });
    expect(await svc((tx) => studentAppEvent(tx, subAccountId, contactId, id, "checkin", { note: "hi" }))).toMatchObject({ checkin: { ok: true, new: true, points: 1 } });
    expect(await svc((tx) => studentAppEvent(tx, subAccountId, contactId, id, "checkin"))).toMatchObject({ checkin: { new: false, points: 0 } });
    await svc((tx) => studentAppEvent(tx, subAccountId, contactId, id, "mood.logged", { mood: 4 }));
    await expect(svc((tx) => studentAppEvent(tx, subAccountId, contactId, id, "sneaky"))).rejects.toThrow(/can't send that event/);
    await expect(svc((tx) => studentAppStateSet(tx, subAccountId, contactId, id, "bad key", 1))).rejects.toThrow(/State keys/);

    // The team sees it.
    const list = await as((tx) => listCommunityApps(tx, subAccountId));
    expect(list.find((a) => a.id === id)).toMatchObject({ members: 1, events: 2, tierIds: [] });
    expect(await as((tx) => listCommunityAppState(tx, subAccountId, id))).toMatchObject([{ member: "Priya", key: "mood", value: { today: "great" } }]);
    const ev = await as((tx) => listCommunityAppEvents(tx, subAccountId, id));
    expect(ev.totals).toEqual(expect.arrayContaining([{ event: "checkin", count: 1, members: 1 }, { event: "mood.logged", count: 1, members: 1 }]));
    expect((await as((tx) => listCommunityAppEvents(tx, subAccountId, id, { eventKey: "mood.logged" }))).events).toMatchObject([{ event: "mood.logged", payload: { mood: 4 } }]);

    // Tiers lock it for members without one.
    expect(await as((tx) => setCommunityAppTiers(tx, scope(), id, [tier]))).toMatchObject([{ id: tier, name: "Gold" }]);
    const locked = (await svc((tx) => studentApp(tx, subAccountId, contactId, "daily-check-in")))!;
    expect(locked).toMatchObject({ locked: true, tiers: [{ name: "Gold" }] });
    expect(locked.js).toBeUndefined();
    await expect(svc((tx) => studentAppStateSet(tx, subAccountId, contactId, id, "mood", 1))).rejects.toThrow(/higher tier/);
    await as((tx) => setCommunityAppTiers(tx, scope(), id, []));

    // Archived: gone from the portal, state kept.
    await as((tx) => setCommunityAppStatus(tx, scope(), id, "archived"));
    expect(await svc((tx) => studentApps(tx, subAccountId, contactId))).toEqual([]);
    expect(await as((tx) => listCommunityAppState(tx, subAccountId, id))).toHaveLength(1);

    await as((tx) => deleteCommunityApp(tx, subAccountId, id));
    expect(await as((tx) => getCommunityApp(tx, subAccountId, id))).toBeNull();
    await expect(as((tx) => deleteCommunityApp(tx, subAccountId, id))).rejects.toThrow(/gone/);
  });
});
