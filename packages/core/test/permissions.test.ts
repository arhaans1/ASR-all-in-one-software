import { agencyMembers, appointments, calendars, contacts, conversations, memberships, messages, opportunities, pipelines, pipelineStages, platformAdmins, roles, subAccountMembers, teamMembers, teams, withUser, type UserTx } from "@asr/db";
import { and, eq, isNull, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addContactAssignee,
  assignStaff,
  copyMembershipPermissions,
  createAgency,
  createRole,
  createSubAccount,
  deleteRole,
  getAgencyAccess,
  getSubAccountAccess,
  getWorkspaces,
  listRoles,
  listSubAccountAccess,
  renameRole,
  setAgencySuperadminKey,
  setAgencyWide,
  setMembership,
  setMembershipOverride,
  setRolePermission,
} from "../src";

let t: TestDb;
const u: Record<"owner" | "admin" | "member" | "other" | "staff" | "platform", string> = {} as never;
let agencyId: string;
let subA: string;
let subB: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const roleId = async (key: string) => (await t.admin.select().from(roles).where(eq(roles.key, key)))[0]!.id;
const membershipOf = async (userId: string, sub: string | null) =>
  (await t.admin.select().from(memberships).where(and(eq(memberships.userId, userId), sub ? eq(memberships.subAccountId, sub) : isNull(memberships.subAccountId))))[0]!;
const can = (userId: string, sub: string, key: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${sub}::uuid, ${key}) as ok`))[0]!.ok);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);

let contactOfMember: string;
let contactOfOther: string;

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "admin", "member", "other", "staff", "platform"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  subB = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId: subA, userId: u.admin, role: "admin" },
    { agencyId, subAccountId: subA, userId: u.member, role: "user", modules: ["contacts", "conversations", "opportunities", "calendars"] },
    { agencyId, subAccountId: subA, userId: u.other, role: "user", modules: ["contacts", "conversations"] },
  ]);
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(platformAdmins).values({ userId: u.platform, role: "owner" });
  // Contacts: the creator owns them (owner_user_id defaults to the signed-in user).
  contactOfMember = (await as(u.member, (tx) => tx.insert(contacts).values({ agencyId, subAccountId: subA, firstName: "Mine" }).returning()))[0]!.id;
  contactOfOther = (await as(u.other, (tx) => tx.insert(contacts).values({ agencyId, subAccountId: subA, firstName: "Theirs" }).returning()))[0]!.id;
  for (const [contactId, who] of [[contactOfMember, u.member], [contactOfOther, u.other]] as const) {
    const [c] = await t.admin.insert(conversations).values({ agencyId, subAccountId: subA, contactId, channel: "whatsapp", assignedUserId: null } as never).returning();
    await t.admin.insert(messages).values({ agencyId, subAccountId: subA, conversationId: c!.id, direction: "note", channel: "note", body: `note for ${who}`, status: "sent" } as never);
  }
});

afterAll(async () => {
  await t?.cleanup();
});

describe("data scope", () => {
  it("a member with 'assigned' sees only their own contacts, conversations and messages", async () => {
    // Leaving out the team's own portal profiles (docs/COURSES.md "Team in the portal").
    const names = async (who: string) => (await as(who, (tx) => tx.select({ n: contacts.firstName }).from(contacts).where(isNull(contacts.teamUserId)))).map((r) => r.n).sort();
    expect(await names(u.member)).toEqual(["Mine", "Theirs"]); // scope "all" by default
    await t.admin.update(memberships).set({ dataScope: "assigned" }).where(eq(memberships.id, (await membershipOf(u.member, subA)).id));
    expect(await names(u.member)).toEqual(["Mine"]);
    const convs = await as(u.member, (tx) => tx.select({ contactId: conversations.contactId }).from(conversations));
    expect(convs.map((c) => c.contactId)).toEqual([contactOfMember]);
    const msgs = await as(u.member, (tx) => tx.select({ body: messages.body }).from(messages));
    expect(msgs.map((m) => m.body)).toEqual([`note for ${u.member}`]);
    // They can't read the other contact by id, or change it.
    expect(await as(u.member, (tx) => tx.select().from(contacts).where(eq(contacts.id, contactOfOther)))).toEqual([]);
    expect(await as(u.member, (tx) => tx.update(contacts).set({ firstName: "Hacked" }).where(eq(contacts.id, contactOfOther)).returning())).toEqual([]);
    // Assigning the other contact to them brings it (and its conversation) into view.
    await as(u.admin, (tx) => addContactAssignee(tx, { agencyId, subAccountId: subA }, contactOfOther, u.member));
    expect(await names(u.member)).toEqual(["Mine", "Theirs"]);
    expect((await as(u.member, (tx) => tx.select().from(conversations))).length).toBe(2);
    await t.admin.execute(sql`delete from contact_assignees where contact_id = ${contactOfOther}::uuid`);
  });

  it("an admin with 'assigned' is filtered too; deals and appointments follow their owner or contact", async () => {
    await t.admin.update(memberships).set({ dataScope: "assigned" }).where(eq(memberships.id, (await membershipOf(u.admin, subA)).id));
    expect(await as(u.admin, (tx) => tx.select().from(contacts))).toEqual([]);
    const [p] = await t.admin.insert(pipelines).values({ agencyId, subAccountId: subA, name: "Sales" }).returning();
    const [st] = await t.admin.insert(pipelineStages).values({ agencyId, subAccountId: subA, pipelineId: p!.id, name: "New", position: 0 }).returning();
    await t.admin.insert(opportunities).values([
      { agencyId, subAccountId: subA, pipelineId: p!.id, stageId: st!.id, contactId: contactOfOther, title: "Admin's own deal", ownerUserId: u.admin },
      { agencyId, subAccountId: subA, pipelineId: p!.id, stageId: st!.id, contactId: contactOfOther, title: "Someone else's", ownerUserId: u.other },
    ]);
    expect((await as(u.admin, (tx) => tx.select({ title: opportunities.title }).from(opportunities))).map((o) => o.title)).toEqual(["Admin's own deal"]);
    const [cal] = await t.admin.insert(calendars).values({ agencyId, subAccountId: subA, name: "Consult", slug: "consult" } as never).returning();
    await t.admin.insert(appointments).values([
      { agencyId, subAccountId: subA, calendarId: cal!.id, contactId: contactOfMember, startsAt: new Date(), endsAt: new Date(Date.now() + 1800_000), assignedUserId: u.admin } as never,
      { agencyId, subAccountId: subA, calendarId: cal!.id, contactId: contactOfOther, startsAt: new Date(), endsAt: new Date(Date.now() + 1800_000), assignedUserId: u.other } as never,
    ]);
    expect((await as(u.admin, (tx) => tx.select().from(appointments))).length).toBe(1);
    await t.admin.update(memberships).set({ dataScope: "all" }).where(eq(memberships.id, (await membershipOf(u.admin, subA)).id));
    expect((await as(u.admin, (tx) => tx.select().from(appointments))).length).toBe(2);
  });

  it("'team' sees records of people on the same team", async () => {
    await t.admin.update(memberships).set({ dataScope: "team" }).where(eq(memberships.id, (await membershipOf(u.member, subA)).id));
    expect((await as(u.member, (tx) => tx.select({ n: contacts.firstName }).from(contacts))).map((r) => r.n)).toEqual(["Mine"]);
    const [team] = await t.admin.insert(teams).values({ agencyId, subAccountId: subA, name: "Front desk" }).returning();
    await t.admin.insert(teamMembers).values([{ agencyId, subAccountId: subA, teamId: team!.id, userId: u.member }, { agencyId, subAccountId: subA, teamId: team!.id, userId: u.other }]);
    expect((await as(u.member, (tx) => tx.select({ n: contacts.firstName }).from(contacts))).map((r) => r.n).sort()).toEqual(["Mine", "Theirs"]);
    await t.admin.update(memberships).set({ dataScope: "all" }).where(eq(memberships.id, (await membershipOf(u.member, subA)).id));
  });
});

describe("permission settings", () => {
  it("admins set roles, scope and overrides, but never above their own role or permissions, and never their own", async () => {
    const member = await membershipOf(u.member, subA);
    await as(u.admin, async (tx) => setMembership(tx, member.id, { roleId: await roleId("sub_member"), dataScope: "assigned" }));
    expect((await membershipOf(u.member, subA)).dataScope).toBe("assigned");
    // An account admin can't make someone an account owner (a higher role) or edit their own access.
    expect(await errorOf(as(u.admin, async (tx) => setMembership(tx, member.id, { roleId: await roleId("sub_owner"), dataScope: "all" })))).toMatch(/above your own/);
    expect(await errorOf(as(u.admin, async (tx) => setMembership(tx, (await membershipOf(u.admin, subA)).id, { roleId: await roleId("sub_admin"), dataScope: "all" })))).toMatch(/permission/);
    // A member can't change anyone.
    expect(await errorOf(as(u.member, async (tx) => setMembershipOverride(tx, (await membershipOf(u.other, subA)).id, "payments.view", "allow")))).toMatch(/permission/);
    // Overrides: allow a module, deny one key.
    await as(u.admin, (tx) => setMembershipOverride(tx, member.id, "payments.view", "allow"));
    expect(await can(u.member, subA, "payments.view")).toBe(true);
    await as(u.admin, (tx) => setMembershipOverride(tx, member.id, "contacts.create", "deny"));
    expect(await can(u.member, subA, "contacts.create")).toBe(false);
    // Sensitive keys can be given by someone who has them; billing (owners only) can't be given by an admin.
    await as(u.admin, (tx) => setMembershipOverride(tx, member.id, "contacts.export", "allow"));
    expect(await can(u.member, subA, "contacts.export")).toBe(true);
    expect(await errorOf(as(u.admin, (tx) => setMembershipOverride(tx, member.id, "settings.billing", "allow")))).toMatch(/don't have/);
    await as(u.admin, (tx) => setMembershipOverride(tx, member.id, "contacts.export", null));
    expect(await can(u.member, subA, "contacts.export")).toBe(false);
    const list = await as(u.admin, (tx) => listSubAccountAccess(tx, subA));
    expect(list.find((m) => m.userId === u.member)).toMatchObject({ canManage: true, dataScope: "assigned", overrides: expect.arrayContaining([{ key: "payments.view", effect: "allow" }, { key: "contacts.create", effect: "deny" }]) });
    expect(list.find((m) => m.userId === u.admin)?.canManage).toBe(false); // their own
  });

  it("copy permissions copies role, scope and overrides", async () => {
    await as(u.admin, async (tx) => copyMembershipPermissions(tx, (await membershipOf(u.member, subA)).id, (await membershipOf(u.other, subA)).id));
    const other = await membershipOf(u.other, subA);
    expect(other.dataScope).toBe("assigned");
    expect(await can(u.other, subA, "payments.view")).toBe(true);
    expect(await can(u.other, subA, "contacts.create")).toBe(false);
    const ov = async (who: string) => (await t.admin.execute<{ k: string; e: string }>(sql`select permission_key as k, effect as e from membership_overrides where membership_id = ${(await membershipOf(who, subA)).id}::uuid order by 1`)).map((r) => `${r.k}:${r.e}`);
    expect(await ov(u.other)).toEqual(await ov(u.member));
  });

  it("only the platform owner switches on super-admin-only keys; then agency owners can give them", async () => {
    expect(await errorOf(as(u.owner, (tx) => setAgencySuperadminKey(tx, agencyId, "users.impersonate", true)))).toMatch(/platform owner/);
    expect(await errorOf(as(u.admin, async (tx) => setMembershipOverride(tx, (await membershipOf(u.member, subA)).id, "project_studio.generate", "allow")))).toMatch(/platform owner/);
    await as(u.platform, (tx) => setAgencySuperadminKey(tx, agencyId, "project_studio.generate", true));
    // The agency owner holds it now (their role includes it) and can give it; an account admin can't (client roles don't include it).
    expect(await errorOf(as(u.admin, async (tx) => setMembershipOverride(tx, (await membershipOf(u.member, subA)).id, "project_studio.generate", "allow")))).toMatch(/don't have/);
    await as(u.owner, async (tx) => {
      await setMembershipOverride(tx, (await membershipOf(u.member, subA)).id, "project_studio.view", "allow");
      await setMembershipOverride(tx, (await membershipOf(u.member, subA)).id, "project_studio.generate", "allow");
    });
    expect(await can(u.member, subA, "project_studio.generate")).toBe(true);
    // Switching it off at the agency turns it off for everyone.
    await as(u.platform, (tx) => setAgencySuperadminKey(tx, agencyId, "project_studio.generate", false));
    expect(await can(u.member, subA, "project_studio.generate")).toBe(false);
  });
});

describe("agency custom roles", () => {
  it("clone a system role, edit it (applies to every holder), rename, and delete only when unused", async () => {
    const rid = await as(u.owner, async (tx) => createRole(tx, agencyId, "Front desk", await roleId("sub_member")));
    for (const who of [u.member, u.other]) await as(u.admin, async (tx) => setMembership(tx, (await membershipOf(who, subA)).id, { roleId: rid, dataScope: "all" }));
    expect(await can(u.member, subA, "webinars.view")).toBe(false);
    await as(u.owner, async (tx) => {
      await setRolePermission(tx, rid, "webinars.view", true);
      await setRolePermission(tx, rid, "webinars.edit", true);
    });
    for (const who of [u.member, u.other]) expect(await can(who, subA, "webinars.edit")).toBe(true);
    await as(u.owner, (tx) => setRolePermission(tx, rid, "webinars.edit", false));
    for (const who of [u.member, u.other]) expect(await can(who, subA, "webinars.edit")).toBe(false);
    // Agency-level keys don't fit a client role; super-admin-only keys need the platform switch; system roles are locked.
    expect(await errorOf(as(u.owner, (tx) => setRolePermission(tx, rid, "billing.manage", true)))).toMatch(/doesn't fit/);
    expect(await errorOf(as(u.owner, (tx) => setRolePermission(tx, rid, "users.impersonate", true)))).toMatch(/platform owner/);
    expect(await errorOf(as(u.owner, async (tx) => setRolePermission(tx, await roleId("sub_member"), "payments.view", true)))).toMatch(/permission/);
    // Account admins and members can't create or edit agency roles.
    expect(await errorOf(as(u.admin, async (tx) => createRole(tx, agencyId, "Sneaky", await roleId("sub_admin"))))).toMatch(/permission/);
    await as(u.owner, (tx) => renameRole(tx, rid, "Reception"));
    const listed = await as(u.owner, (tx) => listRoles(tx, agencyId));
    expect(listed.find((r) => r.id === rid)).toMatchObject({ name: "Reception", members: 2, isSystem: false, permissions: expect.arrayContaining(["webinars.view"]) });
    expect(listed.some((r) => r.key === "agency_owner" && r.isSystem)).toBe(true);
    expect(await errorOf(as(u.owner, (tx) => deleteRole(tx, rid)))).toMatch(/pick a role for the people who hold this one/i);
    for (const who of [u.member, u.other]) await as(u.admin, async (tx) => setMembership(tx, (await membershipOf(who, subA)).id, { roleId: (listed.find((r) => r.key === "sub_member"))!.id, dataScope: "all" }));
    await as(u.owner, (tx) => deleteRole(tx, rid));
  });
});

describe("assigned client accounts for agency staff", () => {
  it("staff limited to assigned accounts see only those; the app's access follows memberships", async () => {
    expect((await as(u.staff, (tx) => getWorkspaces(tx, u.staff))).agencies.map((a) => a.role)).toEqual(["staff"]);
    await as(u.owner, async (tx) => {
      await assignStaff(tx, agencyId, u.staff, subB, await roleId("agency_staff"));
      await setAgencyWide(tx, agencyId, u.staff, null);
    });
    expect(await can(u.staff, subA, "contacts.view")).toBe(false);
    expect(await can(u.staff, subB, "contacts.view")).toBe(true);
    expect(await can(u.staff, subB, "settings.edit")).toBe(false); // staff: module rights only
    const ws = await as(u.staff, (tx) => getWorkspaces(tx, u.staff));
    expect(ws.agencies).toEqual([]);
    expect(ws.subAccounts.map((s) => s.id)).toEqual([subB]);
    expect(await as(u.staff, (tx) => getAgencyAccess(tx, u.staff, agencyId))).toBeNull();
    const access = (await as(u.staff, (tx) => getSubAccountAccess(tx, u.staff, subB)))!;
    expect(access.level).toBe("user");
    expect(access.modules).toContain("contacts");
    expect(access.permissions).not.toContain("contacts.delete");
    expect(await as(u.staff, (tx) => getSubAccountAccess(tx, u.staff, subA))).toBeNull();
    // Restore agency-wide access as an agency admin.
    await as(u.owner, async (tx) => setAgencyWide(tx, agencyId, u.staff, await roleId("agency_admin")));
    expect(await can(u.staff, subA, "contacts.view")).toBe(true);
    // Account admins can't assign agency staff.
    expect(await errorOf(as(u.admin, async (tx) => assignStaff(tx, agencyId, u.staff, subA, await roleId("agency_staff"))))).toMatch(/permission/);
  });

  it("existing access still resolves the same (owner, admin, member)", async () => {
    expect((await as(u.owner, (tx) => getSubAccountAccess(tx, u.owner, subA)))!.level).toBe("agency_owner");
    expect((await as(u.admin, (tx) => getSubAccountAccess(tx, u.admin, subA)))!.level).toBe("admin");
    const m = (await as(u.member, (tx) => getSubAccountAccess(tx, u.member, subA)))!;
    expect(m.level).toBe("user");
    expect(m.modules.sort()).toEqual(["calendars", "contacts", "conversations", "opportunities", "payments", "project_studio"]);
    expect((await as(u.owner, (tx) => getAgencyAccess(tx, u.owner, agencyId)))).toMatchObject({ role: "owner", permissions: expect.arrayContaining(["billing.manage", "team.manage"]) });
  });
});
