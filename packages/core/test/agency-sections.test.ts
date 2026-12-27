import { rolePermissions, roles, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, testPhone, type TestDb } from "../../db/test/helpers";
import {
  AGENCY_SECTION_KEYS,
  AGENCY_SECTION_PATHS,
  acceptInvitation,
  canSeeAgencySection,
  createAgency,
  createRole,
  createSubAccount,
  firstAgencySection,
  getAgencyAccess,
  getInvitation,
  getSubAccountAccess,
  inviteToAgency,
  listAgencyTeam,
  listPendingInvitations,
  listSubAccounts,
  myPermissions,
  setAgencyMemberAgencyRole,
  setRolePermission,
  type AgencySectionId,
} from "../src";

/** Limited agency staff: a role sees only the agency sections it includes (docs/HIERARCHY.md "Agency sections"). */
let t: TestDb;
const u = {} as Record<"owner" | "limited" | "admin" | "other", string>;
let agencyId: string;
let subs: string[];
let limitedRole: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const roleId = async (key: string) => (await t.admin.select().from(roles).where(eq(roles.key, key)))[0]!.id;
const ALL = AGENCY_SECTION_KEYS.map(([s]) => `agency_sections.${s}`).sort();
const sectionKeys = async (role: string) =>
  (await t.admin.select().from(rolePermissions).where(eq(rolePermissions.roleId, await roleId(role)))).map((r) => r.permissionKey).filter((k) => k.startsWith("agency_sections.")).sort();
const access = async (userId: string) => (await as(userId, (tx) => getAgencyAccess(tx, userId, agencyId)))!;
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error) => e.message);
const LIMITED: AgencySectionId[] = ["clients", "board", "projects", "chat", "meta_ads"];

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "limited", "admin", "other"] as const) u[k] = await t.createUser(`${k}-sections@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "Sections", slug: "agency-sections" }));
  subs = [await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" })), await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Club" }))];
});

afterAll(async () => {
  await t?.cleanup();
});

describe("seeded section keys", () => {
  it("Agency owner and admin keep every section; Agency manager and staff get My board, Projects and Team chat", async () => {
    expect(await sectionKeys("agency_owner")).toEqual(ALL);
    expect(await sectionKeys("agency_admin")).toEqual(ALL);
    const three = ["agency_sections.board", "agency_sections.chat", "agency_sections.projects"];
    expect(await sectionKeys("agency_manager")).toEqual(three);
    expect(await sectionKeys("agency_staff")).toEqual(three);
  });

  it("the owner sees every section of the menu", async () => {
    const a = await access(u.owner);
    expect(a.role).toBe("owner");
    for (const [s] of AGENCY_SECTION_PATHS) expect(canSeeAgencySection(a, s), s).toBe(true);
  });
});

describe("a custom limited agency role", () => {
  it("is made from Agency staff with the Client accounts list and Meta Ads added", async () => {
    const staff = await roleId("agency_staff");
    limitedRole = await as(u.owner, (tx) => createRole(tx, agencyId, "Agency staff (limited)", staff));
    await as(u.owner, async (tx) => {
      await setRolePermission(tx, limitedRole, "agency_sections.clients", true);
      await setRolePermission(tx, limitedRole, "agency_sections.meta_ads", true);
    });
    const keys = (await t.admin.select().from(rolePermissions).where(eq(rolePermissions.roleId, limitedRole))).map((r) => r.permissionKey);
    expect(keys.filter((k) => k.startsWith("agency_sections.")).sort()).toEqual(LIMITED.map((s) => `agency_sections.${s}`).sort());
  });

  it("an invite with the role gives it on accepting, with every client account", async () => {
    const { token } = await as(u.owner, (tx) => inviteToAgency(tx, { agencyId, userId: u.owner }, { email: "limited-sections@example.com", phone: testPhone(), role: "staff", roleId: limitedRole }));
    // Team → Pending invitations names the role picked, not "Admin".
    const pending = await as(u.owner, (tx) => listPendingInvitations(tx, { agencyId }));
    expect(pending.find((i) => i.email === "limited-sections@example.com")).toMatchObject({ agencyRole: "staff", roleName: "Agency staff (limited)" });
    // So does the invite page the invitee opens.
    expect(await as(u.limited, (tx) => getInvitation(tx, token))).toMatchObject({ role: "staff", roleName: "Agency staff (limited)", subAccountName: null });
    await as(u.limited, (tx) => acceptInvitation(tx, token));
    const a = await access(u.limited);
    expect(a.role).toBe("staff");
    expect(a.roleName).toBe("Agency staff (limited)");
    // Only its sections: the Client accounts list, My board, Projects, Team chat and Meta Ads.
    for (const [s] of AGENCY_SECTION_PATHS) expect(canSeeAgencySection(a, s), s).toBe(LIMITED.includes(s));
    expect(firstAgencySection(a)).toBe("");
    const team = await as(u.owner, (tx) => listAgencyTeam(tx, agencyId));
    expect(team.find((m) => m.userId === u.limited)).toMatchObject({ role: "staff", roleId: limitedRole, roleName: "Agency staff (limited)" });
  });

  it("opens and works in every client account with the role's client permissions", async () => {
    const listed = (await as(u.limited, (tx) => listSubAccounts(tx, agencyId))).map((s) => s.id).sort();
    expect(listed).toEqual([...subs].sort());
    for (const sub of subs) {
      const here = (await as(u.limited, (tx) => getSubAccountAccess(tx, u.limited, sub)))!;
      // The account's label names their agency role in every account (not "Client" or "Agency admin").
      expect(here).toMatchObject({ agencyMember: true, roleNames: { agency: "Agency staff (limited)", account: null } });
      expect(here.permissions).not.toContain("settings.edit");
      const mine = await as(u.limited, (tx) => myPermissions(tx, sub));
      expect(mine).toContain("contacts.view");
    }
  });

  it("their own role in one account adds to the agency role there only, and the label says both", async () => {
    // Someone invited into one client account directly before (Account owner there) keeps that membership too.
    await t.admin.insert(subAccountMembers).values({ subAccountId: subs[0]!, agencyId, userId: u.limited, role: "admin", modules: [] });
    const both = (await as(u.limited, (tx) => getSubAccountAccess(tx, u.limited, subs[0]!)))!;
    expect(both.roleNames).toEqual({ agency: "Agency staff (limited)", account: "Account admin" });
    expect(both.permissions).toContain("settings.edit"); // from the account's own role
    const other = (await as(u.limited, (tx) => getSubAccountAccess(tx, u.limited, subs[1]!)))!;
    expect(other.roleNames).toEqual({ agency: "Agency staff (limited)", account: null });
    expect(other.permissions).not.toContain("settings.edit");
    await t.admin.delete(subAccountMembers).where(eq(subAccountMembers.userId, u.limited));
  });

  it("an owner moves them to Agency admin and back; owner-only sections stay with owners", async () => {
    await as(u.owner, (tx) => setAgencyMemberAgencyRole(tx, agencyId, u.limited, "staff"));
    let a = await access(u.limited);
    expect(a.roleName).toBe("Agency admin");
    expect(canSeeAgencySection(a, "reports")).toBe(true);
    expect(canSeeAgencySection(a, "settings")).toBe(false); // Agency settings: owners only, as before
    await as(u.owner, (tx) => setAgencyMemberAgencyRole(tx, agencyId, u.limited, limitedRole));
    a = await access(u.limited);
    expect(canSeeAgencySection(a, "reports")).toBe(false);
  });

  it("refuses an invite that would make an owner through a role, or a role of another agency", async () => {
    const owner = await roleId("agency_owner");
    expect(await errorOf(as(u.owner, (tx) => inviteToAgency(tx, { agencyId, userId: u.owner }, { email: "x-sections@example.com", phone: testPhone(), role: "staff", roleId: owner })))).not.toBeNull();
    const otherAgency = await as(u.other, (tx) => createAgency(tx, { name: "Other", slug: "agency-sections-other" }));
    const theirs = await as(u.other, async (tx) => createRole(tx, otherAgency, "Theirs", await roleId("agency_staff")));
    expect(await errorOf(as(u.owner, (tx) => inviteToAgency(tx, { agencyId, userId: u.owner }, { email: "y-sections@example.com", phone: testPhone(), role: "staff", roleId: theirs })))).not.toBeNull();
    expect(await errorOf(as(u.owner, (tx) => setAgencyMemberAgencyRole(tx, agencyId, u.limited, theirs)))).toMatch(/isn't one of this agency's roles/);
  });

});

describe("the agency's team assigned to some client accounts only", () => {
  it("opens the Client Hub and no other agency section (docs/COMM-HUB.md \"Who sees which clients\")", () => {
    const access = { role: "staff" as const, permissions: ["agency_sections.clients", "agency_sections.projects"], assigned: true };
    for (const [s] of AGENCY_SECTION_PATHS) expect(canSeeAgencySection(access, s), s).toBe(s === "chat");
    expect(firstAgencySection(access)).toBe("/chat");
  });
});
