import { agencies, platformAdmins, subAccounts, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  agencyReport,
  agencySaasRevenue,
  archiveAgency,
  archiveSubAccount,
  createAgency,
  createProject,
  createSubAccount,
  emailUsageByAccount,
  getAgencyAccess,
  getSubAccountAccess,
  getWorkspaces,
  listAllAgencies,
  listArchivedSubAccounts,
  listProjects,
  listSubAccountPlans,
  listSubAccounts,
  listTeamChats,
  parseRevenueRange,
  restoreAgency,
  restoreSubAccount,
  updateAgency,
  updateSubAccount,
  UserFacingError,
} from "../src";

let t: TestDb;
const u = {} as Record<"boss" | "owner", string>;
let agencyId: string;
let subId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  u.boss = await t.createUser("boss@example.com");
  u.owner = await t.createUser("owner@example.com");
  await t.admin.insert(platformAdmins).values({ userId: u.boss });
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "Studio", slug: "studio" }));
  subId = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Bakery" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("editing and archiving client accounts", () => {
  it("renames and moves the time zone; friendly errors for bad input", async () => {
    await as(u.owner, (tx) => updateSubAccount(tx, subId, { name: "Bakery Co", timezone: "Europe/London" }));
    expect(await as(u.owner, (tx) => getSubAccountAccess(tx, u.owner, subId))).toMatchObject({ subAccount: { name: "Bakery Co", timezone: "Europe/London", kind: "client" } });
    await expect(as(u.owner, (tx) => updateSubAccount(tx, subId, { name: "Bakery Co", timezone: "Nowhere/City" }))).rejects.toThrow(/time zone/);
  });

  it("switches who manages the account (docs/ONBOARDING-REVAMP.md §6)", async () => {
    const management = async () => (await as(u.owner, (tx) => listSubAccounts(tx, agencyId))).find((s) => s.id === subId)!.management;
    expect(await management()).toBe("managed");
    await as(u.owner, (tx) => updateSubAccount(tx, subId, { name: "Bakery Co", timezone: "Europe/London", management: "self" }));
    expect(await management()).toBe("self");
    expect((await as(u.owner, (tx) => getSubAccountAccess(tx, u.owner, subId)))!.subAccount.management).toBe("self");
    await as(u.owner, (tx) => updateSubAccount(tx, subId, { name: "Bakery Co", timezone: "Europe/London", management: "managed" }));
    expect(await management()).toBe("managed");
    const own = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Solo", management: "self" }));
    expect((await as(u.owner, (tx) => listSubAccounts(tx, agencyId))).find((s) => s.id === own)!.management).toBe("self");
    await t.admin.delete(subAccounts).where(eq(subAccounts.id, own));
  });

  it("an archived account disappears from lists and can't be opened; restore brings it back", async () => {
    await expect(as(u.owner, (tx) => archiveSubAccount(tx, subId, "Bakery"))).rejects.toThrow(UserFacingError);
    await as(u.owner, (tx) => createProject(tx, { agencyId, subAccountId: subId, userId: u.owner }, { name: "Launch", status: "onboarding", operatorId: null, funnelType: null, driveFolderUrl: "", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "" }));
    expect(await as(u.owner, (tx) => listProjects(tx, { agencyId }))).toHaveLength(1);
    await as(u.owner, (tx) => archiveSubAccount(tx, subId, "Bakery Co"));
    expect(await as(u.owner, (tx) => listProjects(tx, { agencyId }))).toEqual([]); // agency Projects
    expect(await as(u.owner, (tx) => listSubAccounts(tx, agencyId))).toEqual([]);
    expect(await as(u.owner, (tx) => agencyReport(tx, agencyId, 30))).toEqual([]); // agency Reports
    expect(await as(u.owner, (tx) => listTeamChats(tx, agencyId, u.owner))).toEqual([]); // Team chat's client list
    const saas = await as(u.owner, (tx) => agencySaasRevenue(tx, agencyId, parseRevenueRange({})));
    expect([saas.clients.total, saas.byPlan.length]).toEqual([0, 0]); // SaaS income
    expect(await as(u.owner, (tx) => listSubAccountPlans(tx, agencyId))).toEqual([]); // Plans & features
    expect(await as(u.owner, (tx) => emailUsageByAccount(tx, { agencyId }))).toEqual([]); // Plan & usage (it sent nothing)
    expect((await as(u.owner, (tx) => getWorkspaces(tx, u.owner))).subAccounts).toEqual([]);
    expect(await as(u.owner, (tx) => getSubAccountAccess(tx, u.owner, subId))).toBeNull();
    expect(await as(u.owner, (tx) => listArchivedSubAccounts(tx, agencyId))).toEqual([expect.objectContaining({ id: subId, name: "Bakery Co" })]);
    await as(u.owner, (tx) => restoreSubAccount(tx, agencyId, subId));
    expect((await as(u.owner, (tx) => listSubAccounts(tx, agencyId))).map((s) => s.id)).toEqual([subId]);
  });
});

describe("editing and archiving agencies", () => {
  it("platform admins edit name and branding but never the slug; archived agencies are listed for them and closed to everyone else", async () => {
    await expect(as(u.boss, (tx) => updateAgency(tx, agencyId, { name: "Studio", primaryColor: "red" }))).rejects.toThrow(/colour/);
    await expect(as(u.owner, (tx) => updateAgency(tx, agencyId, { name: "Mine" }))).rejects.toThrow(UserFacingError);
    await as(u.boss, (tx) => updateAgency(tx, agencyId, { name: "Studio Nine", logoUrl: "https://cdn.example.com/l.png", primaryColor: "#112233" }));
    const [a] = await t.admin.select().from(agencies).where(eq(agencies.id, agencyId));
    expect(a).toMatchObject({ name: "Studio Nine", slug: "studio", branding: { logoUrl: "https://cdn.example.com/l.png", primaryColor: "#112233" } });

    await as(u.boss, (tx) => archiveAgency(tx, agencyId, "Studio Nine"));
    expect(await as(u.owner, (tx) => getAgencyAccess(tx, u.owner, agencyId))).toBeNull();
    expect(await as(u.owner, (tx) => getWorkspaces(tx, u.owner))).toEqual({ agencies: [], subAccounts: [] });
    expect((await as(u.boss, (tx) => listAllAgencies(tx))).find((x) => x.id === agencyId)?.deletedAt).toBeInstanceOf(Date);
    await as(u.boss, (tx) => restoreAgency(tx, agencyId));
    expect(await as(u.owner, (tx) => getAgencyAccess(tx, u.owner, agencyId))).toMatchObject({ role: "owner" });
  });
});
