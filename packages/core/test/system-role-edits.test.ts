import { memberships, rolePermissions, roles, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, testPhone, type TestDb } from "../../db/test/helpers";
import {
  AGENCY_OWNER_LOCKED_KEYS,
  acceptInvitation,
  createAgency,
  createSubAccount,
  inviteToSubAccount,
  listRoles,
  listSubAccountRoles,
  myAgencyWideKeys,
  myPermissions,
  newDefaultKeys,
  resetSystemRole,
  saveSystemRole,
} from "../src";

/** Agencies editing system roles for themselves (docs/HIERARCHY.md "Editing system roles"). */
let t: TestDb;
const u = {} as Record<"owner" | "clientAdmin" | "otherOwner" | "invited", string>;
let agencyId: string;
let otherAgency: string;
let sub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const roleId = async (key: string) => (await t.admin.select().from(roles).where(eq(roles.key, key)))[0]!.id;
const builtIn = async (role: string) => (await t.admin.select().from(rolePermissions).where(eq(rolePermissions.roleId, role))).map((r) => r.permissionKey).sort();
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "clientAdmin", "otherOwner", "invited"] as const) u[k] = await t.createUser(`${k}-sysrole@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "Edits", slug: "sys-role-edits" }));
  otherAgency = await as(u.otherOwner, (tx) => createAgency(tx, { name: "Other", slug: "sys-role-other" }));
  sub = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: sub, userId: u.clientAdmin, role: "admin" });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("newDefaultKeys", () => {
  it("lists built-in keys neither in the edit nor seen when it was made", () => {
    expect(newDefaultKeys(["a", "b", "c", "d"], { permissions: ["a"], basePermissions: ["a", "b"] })).toEqual(["c", "d"]);
    expect(newDefaultKeys(["a", "b"], { permissions: ["a", "b", "x"], basePermissions: [] })).toEqual([]);
  });
});

describe("editing a system role", () => {
  it("the Roles page shows this agency's version, what Reset restores, and nothing for other agencies", async () => {
    const subAdmin = await roleId("sub_admin");
    const defaults = await builtIn(subAdmin);
    const keys = defaults.filter((k) => k !== "contacts.delete");
    expect(await as(u.owner, (tx) => saveSystemRole(tx, agencyId, subAdmin, { permissions: keys }))).toBe(1);

    const mine = (await as(u.owner, (tx) => listRoles(tx, agencyId))).find((r) => r.id === subAdmin)!;
    expect(mine).toMatchObject({ edited: true, permissions: keys, defaultPermissions: defaults, newDefaults: [] });
    const theirs = (await as(u.otherOwner, (tx) => listRoles(tx, otherAgency))).find((r) => r.id === subAdmin)!;
    expect(theirs).toMatchObject({ edited: false, permissions: defaults, defaultPermissions: null });

    // The client account's role list (Invite, Permissions sheet, Team → Roles) shows the same version.
    const inAccount = (await as(u.clientAdmin, (tx) => listSubAccountRoles(tx, agencyId, sub))).find((r) => r.id === subAdmin)!;
    expect(inAccount.permissions).toEqual(keys);
    expect(await as(u.clientAdmin, (tx) => myPermissions(tx, sub))).not.toContain("contacts.delete");

    await as(u.owner, (tx) => resetSystemRole(tx, agencyId, subAdmin));
    expect((await as(u.owner, (tx) => listRoles(tx, agencyId))).find((r) => r.id === subAdmin)).toMatchObject({ edited: false, permissions: defaults });
  });

  it("an invite with an edited role gives that agency's version", async () => {
    const subAdmin = await roleId("sub_admin");
    const keys = (await builtIn(subAdmin)).filter((k) => k !== "contacts.delete");
    await as(u.owner, (tx) => saveSystemRole(tx, agencyId, subAdmin, { permissions: keys }));
    const { token } = await as(u.owner, (tx) => inviteToSubAccount(tx, { agencyId, subAccountId: sub, userId: u.owner }, { email: "invited-sysrole@example.com", phone: testPhone(), role: "admin", roleId: subAdmin }));
    await as(u.invited, (tx) => acceptInvitation(tx, token));
    const [m] = await t.admin.select().from(memberships).where(and(eq(memberships.userId, u.invited), eq(memberships.subAccountId, sub)));
    expect(m!.roleId).toBe(subAdmin);
    const granted = await as(u.invited, (tx) => myPermissions(tx, sub));
    expect(granted).toContain("contacts.view");
    expect(granted).not.toContain("contacts.delete");
    await as(u.owner, (tx) => resetSystemRole(tx, agencyId, subAdmin));
  });

  it("the owner's own keys follow their agency's Agency owner role, which keeps the locked keys", async () => {
    const owner = await roleId("agency_owner");
    const defaults = await builtIn(owner);
    expect(await errorOf(as(u.owner, (tx) => saveSystemRole(tx, agencyId, owner, { permissions: defaults.filter((k) => k !== "team.manage") })))).toMatch(/Agency owner role always keeps/);
    await as(u.owner, (tx) => saveSystemRole(tx, agencyId, owner, { permissions: defaults.filter((k) => k !== "white_label.manage") }));
    const held = await as(u.owner, (tx) => myAgencyWideKeys(tx, agencyId, u.owner));
    expect(held).not.toContain("white_label.manage");
    for (const k of AGENCY_OWNER_LOCKED_KEYS) expect(held).toContain(k);
    await as(u.owner, (tx) => resetSystemRole(tx, agencyId, owner));
    expect(await as(u.owner, (tx) => myAgencyWideKeys(tx, agencyId, u.owner))).toContain("white_label.manage");
    // Their membership never moved off the system role.
    const [m] = await t.admin.select().from(memberships).where(and(eq(memberships.userId, u.owner), eq(memberships.agencyId, agencyId), isNull(memberships.subAccountId)));
    expect(m!.roleId).toBe(owner);
  });

  it("refusals come back as messages", async () => {
    const staff = await roleId("agency_staff");
    expect(await errorOf(as(u.otherOwner, (tx) => saveSystemRole(tx, agencyId, staff, { permissions: [] })))).toBe("You don't have permission to do that.");
    const subAdmin = await roleId("sub_admin");
    expect(await errorOf(as(u.owner, (tx) => saveSystemRole(tx, agencyId, subAdmin, { permissions: ["team.manage"] })))).toBe("That permission doesn't fit this role.");
  });

  it("the database's locked keys match the catalog", async () => {
    const [row] = await t.admin.execute<{ keys: string[] }>(sql`select app.owner_role_locked_keys() as keys`);
    expect([...row!.keys].sort()).toEqual([...AGENCY_OWNER_LOCKED_KEYS].sort());
  });
});
