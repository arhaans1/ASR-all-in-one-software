import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  aboutStats,
  approveJoinRequest,
  createAgency,
  createCommunity,
  createCourse,
  createSubAccount,
  enrollByEmail,
  ensureGeneralCommunity,
  joinRequestTarget,
  listJoinRequests,
  portalAbout,
  portalJoin,
  recordAboutVisit,
  savePortalSettings,
  setCommunityStatus,
  setJoinSettings,
  updateCourse,
} from "../src";

// The portal's public About page and joining the main community from it (docs/COURSES.md "About page"; Phase 6a).
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let mainId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const hasAccess = async (email: string) =>
  (await t.admin.execute<{ ok: boolean }>(sql`select app.student_has_access(${subAccountId}::uuid, (select id from contacts where sub_account_id = ${subAccountId} and email = ${email})) as ok`))[0]!.ok;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clay Studio" }));
  mainId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  const courseId = await as((tx) => createCourse(tx, scope(), "Wheel throwing"));
  await as((tx) => updateCourse(tx, subAccountId, courseId, { title: "Wheel throwing", description: "Centre, open, pull.", coverImageUrl: "", status: "published" }));
  await as((tx) => createCourse(tx, scope(), "Draft course"));
  const group = await as((tx) => createCommunity(tx, scope(), "Glaze lab"));
  await as((tx) => setCommunityStatus(tx, subAccountId, group, "published"));
  await as((tx) => enrollByEmail(tx, scope(), courseId, { email: "meera@example.com", name: "Meera Iyer" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("About page", () => {
  it("is off until the team turns it on; then shows published courses, groups and the member count", async () => {
    expect(await svc((tx) => portalAbout(tx, subAccountId))).toBeNull();
    expect(await svc((tx) => portalJoin(tx, subAccountId, { firstName: "Ravi", email: "ravi@example.com" }))).toBe("closed");
    await as((tx) => savePortalSettings(tx, scope(), { aboutPage: true, aboutText: "Pottery for beginners." }));
    const about = (await svc((tx) => portalAbout(tx, subAccountId)))!;
    expect(about).toMatchObject({ text: "Pottery for beginners.", members: 1, joinMode: "closed", questions: [] });
    expect(about.courses.map((c) => [c.title, c.description])).toEqual([["Wheel throwing", "Centre, open, pull."]]);
    expect(about.groups.map((g) => g.name)).toContain("Glaze lab");
    // Closed: only signing in.
    expect(await svc((tx) => portalJoin(tx, subAccountId, { firstName: "Ravi", email: "ravi@example.com" }))).toBe("closed");
  });

  it("open: a visitor becomes a member of the main community; someone with access is just 'member'", async () => {
    await as((tx) => setJoinSettings(tx, subAccountId, mainId, { mode: "open", questions: "" }));
    expect(await svc((tx) => portalJoin(tx, subAccountId, { firstName: "Ravi", lastName: "Kumar", email: "Ravi@Example.com" }))).toBe("joined");
    expect(await hasAccess("ravi@example.com")).toBe(true);
    const [c] = await t.admin.execute<{ first_name: string; source: string }>(sql`select first_name, source from contacts where email = 'ravi@example.com'`);
    expect(c).toEqual({ first_name: "Ravi", source: "Community: About page" });
    // Meera already has a course; a visitor can't change her name.
    expect(await svc((tx) => portalJoin(tx, subAccountId, { firstName: "Hacker", email: "meera@example.com" }))).toBe("member");
    expect((await t.admin.execute<{ first_name: string }>(sql`select first_name from contacts where email = 'meera@example.com'`))[0]!.first_name).toBe("Meera");
    await expect(svc((tx) => portalJoin(tx, subAccountId, { firstName: "X", email: "not-an-email" }))).rejects.toThrow("Enter a valid email address");
    expect((await svc((tx) => portalAbout(tx, subAccountId)))!.members).toBe(2);
  });

  it("blocked people can't join again", async () => {
    await t.admin.transaction(async (tx) => {
      await tx.execute(sql`set local session_replication_role = replica`);
      await tx.execute(sql`insert into contacts (agency_id, sub_account_id, first_name, email, portal_blocked_at) values (${agencyId}, ${subAccountId}, 'Blocked', 'blocked@example.com', now())`);
    });
    expect(await svc((tx) => portalJoin(tx, subAccountId, { firstName: "Blocked", email: "blocked@example.com" }))).toBe("closed");
    expect(await hasAccess("blocked@example.com")).toBe(false);
  });

  it("request: answers wait for the team; approving lets them in", async () => {
    await as((tx) => setJoinSettings(tx, subAccountId, mainId, { mode: "request", questions: "What do you make?" }));
    expect((await svc((tx) => portalAbout(tx, subAccountId)))!).toMatchObject({ joinMode: "request", questions: ["What do you make?"] });
    await expect(svc((tx) => portalJoin(tx, subAccountId, { firstName: "Asha", email: "asha@example.com" }))).rejects.toThrow("Please answer every question");
    expect(await svc((tx) => portalJoin(tx, subAccountId, { firstName: "Asha", email: "asha@example.com", answers: ["Mugs"] }))).toBe("requested");
    expect(await svc((tx) => portalJoin(tx, subAccountId, { firstName: "Asha", email: "asha@example.com", answers: ["Mugs"] }))).toBe("pending");
    expect(await hasAccess("asha@example.com")).toBe(false);
    const [req] = await as((tx) => listJoinRequests(tx, subAccountId, mainId));
    expect(req).toMatchObject({ answers: ["Mugs"], email: "asha@example.com" });
    expect(await as((tx) => joinRequestTarget(tx, subAccountId, req!.id))).toEqual({ communityId: mainId, kind: "general", email: "asha@example.com" });
    await as((tx) => approveJoinRequest(tx, subAccountId, req!.id));
    expect(await hasAccess("asha@example.com")).toBe(true);
  });

  it("counts visits, joins and requests for the team", async () => {
    await svc((tx) => recordAboutVisit(tx, subAccountId));
    await svc((tx) => recordAboutVisit(tx, subAccountId));
    expect(await as((tx) => aboutStats(tx, subAccountId))).toMatchObject({ days: 30, visits: 2, joins: 1, requests: 1 });
  });

  it("a course's group still can't be opened for joining", async () => {
    const [g] = await t.admin.execute<{ id: string }>(sql`select id from communities where sub_account_id = ${subAccountId} and course_id is not null limit 1`);
    if (g) await expect(as((tx) => setJoinSettings(tx, subAccountId, g.id, { mode: "open", questions: "" }))).rejects.toThrow("comes with the course");
  });
});
