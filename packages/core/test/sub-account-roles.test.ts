import { invitations, memberships, membershipOverrides, rolePermissions, roles, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, testPhone, type TestDb } from "../../db/test/helpers";
import {
  acceptInvitation,
  createAgency,
  createRole,
  createSubAccount,
  createSubAccountRole,
  deleteRole,
  inviteToSubAccount,
  listRoles,
  listSubAccountRoles,
  myPermissions,
  saveRole,
  setMembership,
  setRoleDefault,
  setRolePermission,
} from "../src";

/** Sub-account role templates (docs/HIERARCHY.md "Client account roles"). */
let t: TestDb;
const u = {} as Record<"owner" | "clientAdmin" | "member" | "otherAdmin" | "closer1" | "closer2" | "buyer" | "mcp", string>;
let agencyId: string;
let subA: string;
let subB: string;
let closer: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const roleId = async (key: string) => (await t.admin.select().from(roles).where(eq(roles.key, key)))[0]!.id;
const membershipOf = async (userId: string, sub: string) => (await t.admin.select().from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.subAccountId, sub))))[0]!;
const keysOf = async (role: string) => (await t.admin.select().from(rolePermissions).where(eq(rolePermissions.roleId, role))).map((r) => r.permissionKey).sort();
const can = (userId: string, sub: string, key: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${sub}::uuid, ${key}) as ok`))[0]!.ok);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const invite = (by: string, sub: string, input: Parameters<typeof inviteToSubAccount>[2]) => as(by, (tx) => inviteToSubAccount(tx, { agencyId, subAccountId: sub, userId: by }, input));

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "clientAdmin", "member", "otherAdmin", "closer1", "closer2", "buyer", "mcp"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-roles" }));
  subA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  subB = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId: subA, userId: u.clientAdmin, role: "admin" },
    { agencyId, subAccountId: subA, userId: u.member, role: "user", modules: ["contacts"] },
    { agencyId, subAccountId: subB, userId: u.otherAdmin, role: "admin" },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("a client account's own roles", () => {
  it("an admin creates a role from a system role and sets its modules, keys and records", async () => {
    closer = await as(u.clientAdmin, async (tx) => createSubAccountRole(tx, subA, { name: "Sales closer", cloneFrom: await roleId("sub_member"), dataScope: "assigned" }));
    const n = await as(u.clientAdmin, (tx) =>
      saveRole(tx, closer, { name: "Sales closer", dataScope: "assigned", permissions: ["dashboard.view", "contacts.view", "contacts.edit", "opportunities.view", "opportunities.edit", "conversations.view", "conversations.send"] }),
    );
    expect(n).toBe(0);
    const [row] = await t.admin.select().from(roles).where(eq(roles.id, closer));
    expect(row).toMatchObject({ subAccountId: subA, agencyId, level: "sub_account", isSystem: false, dataScope: "assigned", rank: 100 });
    expect(await keysOf(closer)).toEqual(["contacts.edit", "contacts.view", "conversations.send", "conversations.view", "dashboard.view", "opportunities.edit", "opportunities.view"]);
  });

  it("never above the creator: rank capped, only keys they hold copied, no adding keys they lack", async () => {
    const fromOwner = await as(u.clientAdmin, async (tx) => createSubAccountRole(tx, subA, { name: "Almost owner", cloneFrom: await roleId("sub_owner"), dataScope: null }));
    const [row] = await t.admin.select().from(roles).where(eq(roles.id, fromOwner));
    expect(row!.rank).toBe(200); // capped at Account admin's rank
    const mine = await as(u.clientAdmin, (tx) => myPermissions(tx, subA));
    const copied = await keysOf(fromOwner);
    expect(copied.length).toBeGreaterThan(10);
    expect(copied.every((k) => mine.includes(k))).toBe(true);
    expect(copied).not.toContain("settings.billing");
    expect(await errorOf(as(u.clientAdmin, (tx) => saveRole(tx, fromOwner, { name: "Almost owner", dataScope: null, permissions: [...copied, "settings.billing"] })))).toMatch(/permission you don't have/);
    expect(await errorOf(as(u.clientAdmin, (tx) => setRolePermission(tx, fromOwner, "settings.billing", true)))).toMatch(/permission you don't have/);
    // Agency-level keys never fit a client role.
    expect(await errorOf(as(u.clientAdmin, (tx) => saveRole(tx, fromOwner, { name: "x", dataScope: null, permissions: ["team.manage"] })))).toMatch(/doesn't fit/);
    await as(u.clientAdmin, (tx) => deleteRole(tx, fromOwner));
  });

  it("other client accounts can't see, use or change it; non-admins can see but not change it", async () => {
    expect((await as(u.otherAdmin, (tx) => listSubAccountRoles(tx, agencyId, subB))).some((r) => r.id === closer)).toBe(false);
    expect(await as(u.otherAdmin, (tx) => tx.select().from(roles).where(eq(roles.id, closer)))).toEqual([]);
    expect(await as(u.otherAdmin, (tx) => tx.select().from(rolePermissions).where(eq(rolePermissions.roleId, closer)))).toEqual([]);
    expect(await errorOf(as(u.otherAdmin, (tx) => saveRole(tx, closer, { name: "Hijack", dataScope: null, permissions: [] })))).toMatch(/permission/);
    expect(await errorOf(as(u.otherAdmin, (tx) => createSubAccountRole(tx, subB, { name: "Copy", cloneFrom: closer, dataScope: null })))).toMatch(/pick a role/i);
    // Their own memberships can't take it either.
    const otherM = await membershipOf(u.otherAdmin, subB);
    expect(await errorOf(as(u.owner, (tx) => setMembership(tx, otherM.id, { roleId: closer, dataScope: "all" })))).toMatch(/can't be used here/);
    // A plain team member of subA sees the role (for their own badge) but can't edit or delete it.
    expect((await as(u.member, (tx) => tx.select().from(roles).where(eq(roles.id, closer)))).length).toBe(1);
    expect(await errorOf(as(u.member, (tx) => saveRole(tx, closer, { name: "Mine", dataScope: null, permissions: [] })))).toMatch(/permission/);
    expect(await errorOf(as(u.member, (tx) => deleteRole(tx, closer)))).toMatch(/permission/);
    // The agency's Roles page lists only agency-level templates, not client accounts' own.
    expect((await as(u.owner, (tx) => listRoles(tx, agencyId))).some((r) => r.id === closer)).toBe(false);
  });
});

describe("inviting with a role", () => {
  it("the role fills permissions and records; module ticks add or leave out modules", async () => {
    const inv = await invite(u.clientAdmin, subA, { email: "closer1@example.com", phone: testPhone(), role: "user", roleId: closer, dataScope: "assigned", modules: ["contacts", "conversations", "calendars"] });
    await as(u.closer1, (tx) => acceptInvitation(tx, inv.token));
    const m = await membershipOf(u.closer1, subA);
    expect(m.roleId).toBe(closer);
    expect(m.dataScope).toBe("assigned");
    expect(await can(u.closer1, subA, "contacts.edit")).toBe(true);
    expect(await can(u.closer1, subA, "conversations.send")).toBe(true);
    expect(await can(u.closer1, subA, "opportunities.view")).toBe(false); // unticked: denied
    expect(await can(u.closer1, subA, "calendars.view")).toBe(true); // ticked: added
    expect(await can(u.closer1, subA, "contacts.import")).toBe(false); // not in the role, contacts module came from the role
    const ov = await t.admin.select().from(membershipOverrides).where(eq(membershipOverrides.membershipId, m.id));
    expect(ov.filter((o) => o.effect === "deny").map((o) => o.permissionKey)).toEqual(["opportunities.view"]);
    expect(ov.filter((o) => o.effect === "allow").every((o) => o.permissionKey.startsWith("calendars."))).toBe(true);
  });

  it("without module ticks (MCP), they get exactly the role", async () => {
    const inv = await invite(u.clientAdmin, subA, { email: "closer2@example.com", phone: testPhone(), role: "user", roleId: closer });
    const [row] = await t.admin.select().from(invitations).where(eq(invitations.email, "closer2@example.com"));
    expect([...row!.modules].sort()).toEqual(["contacts", "conversations", "opportunities"]);
    await as(u.closer2, (tx) => acceptInvitation(tx, inv.token));
    expect((await membershipOf(u.closer2, subA)).roleId).toBe(closer);
    expect(await can(u.closer2, subA, "opportunities.edit")).toBe(true);
    expect(await t.admin.select().from(membershipOverrides).where(eq(membershipOverrides.membershipId, (await membershipOf(u.closer2, subA)).id))).toEqual([]);
  });

  it("refuses a role from another account, a role above the inviter, and a role with keys they lack", async () => {
    expect(await errorOf(invite(u.otherAdmin, subB, { email: "x@example.com", phone: testPhone(), role: "user", roleId: closer }))).toMatch(/role/i);
    expect(await errorOf(invite(u.clientAdmin, subA, { email: "y@example.com", phone: testPhone(), role: "user", roleId: await roleId("sub_owner") }))).toMatch(/above your own/);
    // An agency client role with a key the client admin doesn't hold.
    const rich = await as(u.owner, async (tx) => createRole(tx, agencyId, "Billing clerk", await roleId("sub_admin")));
    await as(u.owner, (tx) => setRolePermission(tx, rich, "settings.billing", true));
    expect(await errorOf(invite(u.clientAdmin, subA, { email: "z@example.com", phone: testPhone(), role: "user", roleId: rich }))).toMatch(/permissions you don't have/);
    // Same rule when changing someone's role in the Permissions sheet.
    const m = await membershipOf(u.member, subA);
    expect(await errorOf(as(u.clientAdmin, (tx) => setMembership(tx, m.id, { roleId: rich, dataScope: "all" })))).toMatch(/permissions you don't have/);
    // The agency owner can.
    await as(u.owner, (tx) => setMembership(tx, m.id, { roleId: rich, dataScope: "all" }));
    expect((await membershipOf(u.member, subA)).roleId).toBe(rich);
    await as(u.owner, async (tx) => setMembership(tx, m.id, { roleId: await roleId("sub_member"), dataScope: "all" }));
    await as(u.owner, (tx) => deleteRole(tx, rich));
  });
});

describe("editing and deleting a role", () => {
  it("saving updates everyone holding it, records setting included", async () => {
    expect(await can(u.closer2, subA, "calendars.view")).toBe(false);
    const n = await as(u.clientAdmin, async (tx) => saveRole(tx, closer, { name: "Closer", dataScope: "team", permissions: [...(await keysOf(closer)), "calendars.view", "calendars.book"] }));
    expect(n).toBe(2);
    expect(await can(u.closer2, subA, "calendars.book")).toBe(true);
    expect((await membershipOf(u.closer1, subA)).dataScope).toBe("team");
    expect((await membershipOf(u.closer2, subA)).dataScope).toBe("team");
    // Per-person exceptions stay: closer1's denied deals stay denied.
    expect(await can(u.closer1, subA, "opportunities.view")).toBe(false);
    const listed = (await as(u.clientAdmin, (tx) => listSubAccountRoles(tx, agencyId, subA))).find((r) => r.id === closer)!;
    expect(listed).toMatchObject({ name: "Closer", place: "account", members: 2, dataScope: "team" });
  });

  it("deleting a role in use needs a replacement; holders and pending invites move to it", async () => {
    await invite(u.clientAdmin, subA, { email: "later@example.com", phone: testPhone(), role: "user", roleId: closer });
    expect(await errorOf(as(u.clientAdmin, (tx) => deleteRole(tx, closer)))).toMatch(/pick a role for the people/i);
    expect(await errorOf(as(u.clientAdmin, async (tx) => deleteRole(tx, closer, await roleId("sub_owner"))))).toMatch(/above your own/);
    const memberRole = await roleId("sub_member");
    await as(u.clientAdmin, (tx) => deleteRole(tx, closer, memberRole));
    expect(await t.admin.select().from(roles).where(eq(roles.id, closer))).toEqual([]);
    expect((await membershipOf(u.closer1, subA)).roleId).toBe(memberRole);
    expect((await membershipOf(u.closer2, subA)).roleId).toBe(memberRole);
    expect(await can(u.closer2, subA, "contacts.edit")).toBe(false);
    const [pending] = await t.admin.select().from(invitations).where(eq(invitations.email, "later@example.com"));
    expect(pending!.roleId).toBe(memberRole);
  });
});

describe("agency defaults", () => {
  let buyer: string;
  it("the agency pushes a client role into every client account, which then shows the account's own copy", async () => {
    buyer = await as(u.owner, async (tx) => createRole(tx, agencyId, "Media buyer", await roleId("sub_member")));
    for (const k of ["meta_ads.view", "meta_ads.manage", "meta_ads.launch"]) await as(u.owner, (tx) => setRolePermission(tx, buyer, k, true));
    expect(await errorOf(as(u.clientAdmin, (tx) => setRoleDefault(tx, buyer, true)))).toMatch(/permission/);
    expect(await as(u.owner, (tx) => setRoleDefault(tx, buyer, true))).toEqual({ created: 2, updated: 0 });
    const inA = await as(u.clientAdmin, (tx) => listSubAccountRoles(tx, agencyId, subA));
    const copy = inA.find((r) => r.pushedFrom === buyer)!;
    expect(copy).toMatchObject({ name: "Media buyer", place: "account" });
    expect(inA.some((r) => r.id === buyer)).toBe(false); // the copy stands in for the agency role
    expect(copy.permissions.sort()).toEqual(["dashboard.view", "funnels.custom_code", "meta_ads.launch", "meta_ads.manage", "meta_ads.view"]);
    // The client admin adjusts their copy; pushing again keeps it unless the agency overwrites.
    await as(u.clientAdmin, (tx) => saveRole(tx, copy.id, { name: "Ads person", dataScope: null, permissions: ["dashboard.view", "meta_ads.view"] }));
    expect(await as(u.owner, (tx) => setRoleDefault(tx, buyer, true))).toEqual({ created: 0, updated: 0 });
    expect(await keysOf(copy.id)).toEqual(["dashboard.view", "meta_ads.view"]);
    expect(await as(u.owner, (tx) => setRoleDefault(tx, buyer, true, true))).toEqual({ created: 0, updated: 2 });
    expect(await keysOf(copy.id)).toEqual(["dashboard.view", "funnels.custom_code", "meta_ads.launch", "meta_ads.manage", "meta_ads.view"]);
    expect((await t.admin.select().from(roles).where(eq(roles.id, copy.id)))[0]!.name).toBe("Media buyer");
  });

  it("new client accounts get default roles until the agency stops it", async () => {
    const subC = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "New Client" }));
    expect((await t.admin.select().from(roles).where(and(eq(roles.subAccountId, subC), eq(roles.pushedFrom, buyer)))).length).toBe(1);
    await as(u.owner, (tx) => setRoleDefault(tx, buyer, false));
    const subD = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Newer Client" }));
    expect(await t.admin.select().from(roles).where(eq(roles.subAccountId, subD))).toEqual([]);
    // Copies already made stay.
    expect((await t.admin.select().from(roles).where(eq(roles.subAccountId, subC))).length).toBe(1);
  });

  it("only client roles can be pushed", async () => {
    const staffRole = await as(u.owner, async (tx) => createRole(tx, agencyId, "Junior staff", await roleId("agency_staff")));
    expect(await errorOf(as(u.owner, (tx) => setRoleDefault(tx, staffRole, true)))).toMatch(/only client account roles/i);
  });
});
