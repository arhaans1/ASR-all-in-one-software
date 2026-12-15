import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCommunity,
  createCourse,
  createMemberPortal,
  createSubAccount,
  ensureGeneralCommunity,
  getCourse,
  learningOverview,
  listCommunities,
  listCourses,
  listMemberPortals,
  moveCourseToPortal,
  coursePortalId,
  communityPortalId,
  portalShareLinks,
  renameMemberPortal,
  setMemberPortalStatus,
  setPortalScope,
  updateCourse,
} from "../src";

// Several member portals per client account, the team's side (docs/MULTI-PORTAL.md "In the CRM").
let t: TestDb;
let owner: string;
let agencyId: string;
let sub: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const inPortal = <T>(portalId: string, fn: (tx: UserTx) => Promise<T>) =>
  as(async (tx) => {
    await setPortalScope(tx, portalId);
    return fn(tx);
  });
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  sub = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Academy" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("member portals in the CRM", () => {
  it("adds, renames, archives and restores portals; the first can't be archived", async () => {
    const vip = await as((tx) => createMemberPortal(tx, scope(), "  VIP  "));
    expect(vip).toMatchObject({ name: "VIP", status: "active", first: false });
    // Its main community is made with it and takes its name; the first portal's is still "Community".
    expect((await inPortal(vip.id, (tx) => listCommunities(tx, sub))).filter((c) => c.kind === "general").map((c) => c.name)).toEqual(["VIP"]);
    await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId: sub }));
    expect((await inPortal(sub, (tx) => listCommunities(tx, sub))).filter((c) => c.kind === "general").map((c) => c.name)).toEqual(["Community"]);
    const list = await as((tx) => listMemberPortals(tx, sub));
    expect(list.map((p) => [p.name === "VIP" ? "VIP" : "first", p.first])).toEqual([["first", true], ["VIP", false]]);
    expect((await as((tx) => renameMemberPortal(tx, sub, vip.id, "VIP Club"))).name).toBe("VIP Club");
    await expect(as((tx) => renameMemberPortal(tx, sub, vip.id, " "))).rejects.toThrow(/Name the community/);
    expect((await as((tx) => setMemberPortalStatus(tx, sub, vip.id, "archived"))).status).toBe("archived");
    expect((await as((tx) => setMemberPortalStatus(tx, sub, vip.id, "active"))).status).toBe("active");
    await expect(as((tx) => setMemberPortalStatus(tx, sub, sub, "archived"))).rejects.toThrow(/first community can't be archived/);
    // The database refuses it too (portal_guard).
    const refused = (await t.admin.execute(sql`update portals set status = 'archived' where id = ${sub}`).catch((e: unknown) => e)) as { cause?: { message?: string } };
    expect(refused.cause?.message).toMatch(/first community/);
    await expect(as((tx) => renameMemberPortal(tx, sub, "00000000-0000-4000-8000-000000000000", "X"))).rejects.toThrow(/isn't there/);
  });

  it("new courses and groups go in the portal given; scoped lists show that portal's only", async () => {
    const [vip] = (await as((tx) => listMemberPortals(tx, sub))).filter((p) => !p.first);
    const mainCourse = await as((tx) => createCourse(tx, scope(), "Main basics"));
    const vipCourse = await as((tx) => createCourse(tx, { ...scope(), portalId: vip!.id }, "VIP masterclass"));
    const vipGroup = await as((tx) => createCommunity(tx, { ...scope(), portalId: vip!.id }, "VIP lounge"));
    await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId: sub, portalId: vip!.id }));
    expect(await as((tx) => coursePortalId(tx, sub, vipCourse))).toBe(vip!.id);
    expect(await as((tx) => communityPortalId(tx, sub, vipGroup))).toBe(vip!.id);

    // No portal set (other team pages, MCP): the whole account, as before.
    expect((await as((tx) => listCourses(tx, sub))).map((c) => c.title).sort()).toEqual(["Main basics", "VIP masterclass"]);
    expect((await inPortal(sub, (tx) => listCourses(tx, sub))).map((c) => c.title)).toEqual(["Main basics"]);
    expect((await inPortal(vip!.id, (tx) => listCourses(tx, sub))).map((c) => c.title)).toEqual(["VIP masterclass"]);
    const vipSpaces = await inPortal(vip!.id, (tx) => listCommunities(tx, sub));
    expect(vipSpaces.map((c) => c.kind)).toContain("general");
    expect(vipSpaces.every((c) => c.name !== "Main basics")).toBe(true);
    expect(vipSpaces.map((c) => c.name)).toContain("VIP lounge");

    await as((tx) => updateCourse(tx, sub, vipCourse, { title: "VIP masterclass", description: "", coverImageUrl: "", status: "published" }));
    expect((await inPortal(vip!.id, (tx) => learningOverview(tx, sub))).courses).toBe(1);
    expect((await inPortal(sub, (tx) => portalShareLinks(tx, sub))).filter((l) => l.kind === "course")).toEqual([]);
    expect((await inPortal(vip!.id, (tx) => portalShareLinks(tx, sub))).filter((l) => l.kind === "course").map((l) => l.name)).toEqual(["VIP masterclass"]);
    void mainCourse;
  });

  it("moves a course with its group, and drops links across portals", async () => {
    const [vip] = (await as((tx) => listMemberPortals(tx, sub))).filter((p) => !p.first);
    const course = await as((tx) => createCourse(tx, scope(), "Movable"));
    const other = await as((tx) => createCourse(tx, scope(), "Stays in main"));
    const mainGroup = await as((tx) => createCommunity(tx, scope(), "Main circle"));
    const { group } = (await as((tx) => getCourse(tx, sub, course)))!;
    // The main group includes the course, and the course's own group includes another main course.
    await t.admin.execute(sql`insert into community_course_access (agency_id, sub_account_id, community_id, course_id) values
      (${agencyId}, ${sub}, ${mainGroup}, ${course}), (${agencyId}, ${sub}, ${group!.id}, ${other})`);

    expect(await as((tx) => moveCourseToPortal(tx, { agencyId, subAccountId: sub }, course, vip!.id))).toEqual({ moved: true });
    expect(await as((tx) => coursePortalId(tx, sub, course))).toBe(vip!.id);
    expect(await as((tx) => communityPortalId(tx, sub, group!.id))).toBe(vip!.id);
    const left = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from community_course_access where course_id in (${course}, ${other})`);
    expect(left[0]!.n).toBe(0);
    expect(await as((tx) => moveCourseToPortal(tx, { agencyId, subAccountId: sub }, course, vip!.id))).toEqual({ moved: false });

    await as((tx) => setMemberPortalStatus(tx, sub, vip!.id, "archived"));
    await expect(as((tx) => moveCourseToPortal(tx, { agencyId, subAccountId: sub }, other, vip!.id))).rejects.toThrow(/archived/);
    await as((tx) => setMemberPortalStatus(tx, sub, vip!.id, "active"));
  });

  it("another account's portal is out of reach", async () => {
    const other = await as((tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    const theirs = await as((tx) => createMemberPortal(tx, { agencyId, subAccountId: other, userId: owner }, "Theirs"));
    const course = await as((tx) => createCourse(tx, scope(), "Mine"));
    await expect(as((tx) => moveCourseToPortal(tx, { agencyId, subAccountId: sub }, course, theirs.id))).rejects.toThrow(/isn't there/);
  });
});
