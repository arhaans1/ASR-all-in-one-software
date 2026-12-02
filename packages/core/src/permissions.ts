import { contactAssignees, contacts, membershipOverrides, memberships, profiles, rolePermissions, roles, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { SUPERADMIN_ONLY_KEYS, type DataScope } from "./permissions-catalog";

/**
 * Permission settings (docs/HIERARCHY.md): roles, custom roles, memberships, overrides and data
 * scope. Every change goes through a checked SQL function: you can't give a role above your own,
 * a permission you don't hold, or a super-admin-only key the platform owner hasn't switched on.
 */

/** Turns the database's refusals into messages for the person. */
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "42501" || cause?.code === "22023" || cause?.code === "23503" || cause?.code === "P0002") {
      const msg = cause.message && cause.message !== "not allowed" ? cause.message : "You don't have permission to do that.";
      throw new UserFacingError(msg.charAt(0).toUpperCase() + msg.slice(1) + (msg.endsWith(".") ? "" : "."));
    }
    throw error;
  }
}

export type RoleSummary = { id: string; key: string | null; name: string; level: string; isSystem: boolean; rank: number; clonedFrom: string | null; members: number; permissions: string[] };

/** System roles and this agency's custom roles, with their permissions and how many hold each. */
export async function listRoles(tx: UserTx, agencyId: string): Promise<RoleSummary[]> {
  const rows = await tx
    .select({ id: roles.id, key: roles.key, name: roles.name, level: roles.level, isSystem: roles.isSystem, rank: roles.rank, clonedFrom: roles.clonedFrom })
    .from(roles)
    .where(and(or(isNull(roles.agencyId), eq(roles.agencyId, agencyId)), sql`${roles.level} <> 'platform'`))
    .orderBy(sql`${roles.isSystem} desc`, sql`${roles.rank} desc`, asc(roles.name));
  if (rows.length === 0) return [];
  const perms = await tx.select().from(rolePermissions).where(inArray(rolePermissions.roleId, rows.map((r) => r.id)));
  const counts = await tx
    .select({ roleId: memberships.roleId, n: sql<number>`count(*)::int` })
    .from(memberships)
    .where(and(eq(memberships.agencyId, agencyId), inArray(memberships.roleId, rows.map((r) => r.id))))
    .groupBy(memberships.roleId);
  return rows.map((r) => ({
    ...r,
    permissions: perms.filter((p) => p.roleId === r.id).map((p) => p.permissionKey),
    members: counts.find((c) => c.roleId === r.id)?.n ?? 0,
  }));
}

const roleName = z.string().trim().min(1, "Name the role").max(60);

export const createRole = (tx: UserTx, agencyId: string, name: string, cloneFrom: string) =>
  guarded(async () => (await tx.execute<{ id: string }>(sql`select app.create_role(${agencyId}::uuid, ${roleName.parse(name)}, ${cloneFrom}::uuid) as id`))[0]!.id);
export const renameRole = (tx: UserTx, roleId: string, name: string) => guarded(async () => void (await tx.execute(sql`select app.update_role(${roleId}::uuid, ${roleName.parse(name)})`)));
export const setRolePermission = (tx: UserTx, roleId: string, key: string, on: boolean) =>
  guarded(async () => void (await tx.execute(sql`select app.set_role_permission(${roleId}::uuid, ${key}, ${on})`)));
export const deleteRole = (tx: UserTx, roleId: string) => guarded(async () => void (await tx.execute(sql`select app.delete_role(${roleId}::uuid)`)));

export type MemberAccess = {
  membershipId: string;
  userId: string;
  name: string;
  email: string | null;
  roleId: string;
  roleName: string;
  roleRank: number;
  isAgencyRole: boolean;
  dataScope: DataScope;
  status: "active" | "suspended";
  overrides: { key: string; effect: "allow" | "deny" }[];
  canManage: boolean;
};

/** Everyone with a membership in this client account (its own team and assigned agency staff). */
export async function listSubAccountAccess(tx: UserTx, subAccountId: string): Promise<MemberAccess[]> {
  const rows = await tx
    .select({
      membershipId: memberships.id,
      userId: memberships.userId,
      fullName: profiles.fullName,
      email: profiles.email,
      roleId: roles.id,
      roleName: roles.name,
      roleRank: roles.rank,
      roleLevel: roles.level,
      dataScope: memberships.dataScope,
      status: memberships.status,
    })
    .from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .innerJoin(profiles, eq(profiles.id, memberships.userId))
    .where(eq(memberships.subAccountId, subAccountId))
    .orderBy(sql`${roles.rank} desc`, asc(profiles.fullName));
  if (rows.length === 0) return [];
  const ov = await tx.select().from(membershipOverrides).where(inArray(membershipOverrides.membershipId, rows.map((r) => r.membershipId)));
  const manageable = await tx.execute<{ id: string; ok: boolean }>(
    sql`select m.id, coalesce(app.can_manage_membership(m.id), false) as ok from public.memberships m where m.id in ${sql`(${sql.join(rows.map((r) => sql`${r.membershipId}::uuid`), sql`, `)})`}`,
  );
  return rows.map((r) => ({
    membershipId: r.membershipId,
    userId: r.userId,
    name: r.fullName || r.email || "Unnamed",
    email: r.email,
    roleId: r.roleId,
    roleName: r.roleName,
    roleRank: r.roleRank,
    isAgencyRole: r.roleLevel === "agency",
    dataScope: r.dataScope as DataScope,
    status: r.status as "active" | "suspended",
    overrides: ov.filter((o) => o.membershipId === r.membershipId).map((o) => ({ key: o.permissionKey, effect: o.effect as "allow" | "deny" })),
    canManage: manageable.find((m) => m.id === r.membershipId)?.ok === true,
  }));
}

export const membershipInput = z.object({ roleId: z.uuid(), dataScope: z.enum(["all", "team", "assigned"]), status: z.enum(["active", "suspended"]).default("active") });

export const setMembership = (tx: UserTx, membershipId: string, input: z.input<typeof membershipInput>) => {
  const d = membershipInput.parse(input);
  return guarded(async () => void (await tx.execute(sql`select app.set_membership(${membershipId}::uuid, ${d.roleId}::uuid, ${d.dataScope}, ${d.status})`)));
};
export const setMembershipOverride = (tx: UserTx, membershipId: string, key: string, effect: "allow" | "deny" | null) =>
  guarded(async () => void (await tx.execute(sql`select app.set_membership_override(${membershipId}::uuid, ${key}, ${effect})`)));
export const copyMembershipPermissions = (tx: UserTx, fromMembershipId: string, toMembershipId: string) =>
  guarded(async () => void (await tx.execute(sql`select app.copy_membership_permissions(${fromMembershipId}::uuid, ${toMembershipId}::uuid)`)));
/** Give agency staff a role in one client account, or remove it (roleId null). */
export const assignStaff = (tx: UserTx, agencyId: string, userId: string, subAccountId: string, roleId: string | null) =>
  guarded(async () => void (await tx.execute(sql`select app.assign_staff(${agencyId}::uuid, ${userId}::uuid, ${subAccountId}::uuid, ${roleId}::uuid)`)));
/** Work across all client accounts with this agency role, or only assigned ones (roleId null). */
export const setAgencyWide = (tx: UserTx, agencyId: string, userId: string, roleId: string | null) =>
  guarded(async () => void (await tx.execute(sql`select app.set_agency_wide(${agencyId}::uuid, ${userId}::uuid, ${roleId}::uuid)`)));

/** Agency staff with their agency-wide role (if any) and the client accounts they're assigned to. */
export async function listAgencyStaffAccess(tx: UserTx, agencyId: string) {
  const rows = await tx
    .select({ membershipId: memberships.id, userId: memberships.userId, subAccountId: memberships.subAccountId, roleId: memberships.roleId, roleName: roles.name, roleLevel: roles.level, fullName: profiles.fullName, email: profiles.email })
    .from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .innerJoin(profiles, eq(profiles.id, memberships.userId))
    .where(and(eq(memberships.agencyId, agencyId), eq(roles.level, "agency")))
    .orderBy(asc(profiles.fullName));
  const people = new Map<string, { userId: string; name: string; email: string | null; agencyWide: { membershipId: string; roleId: string; roleName: string } | null; assigned: { membershipId: string; subAccountId: string; roleId: string; roleName: string }[] }>();
  for (const r of rows) {
    const p = people.get(r.userId) ?? { userId: r.userId, name: r.fullName || r.email || "Unnamed", email: r.email, agencyWide: null, assigned: [] };
    if (r.subAccountId === null) p.agencyWide = { membershipId: r.membershipId, roleId: r.roleId, roleName: r.roleName };
    else p.assigned.push({ membershipId: r.membershipId, subAccountId: r.subAccountId, roleId: r.roleId, roleName: r.roleName });
    people.set(r.userId, p);
  }
  return [...people.values()];
}

/** Platform owner: super-admin-only keys and whether each is on for the agency. */
export async function listAgencySuperadminKeys(tx: UserTx, agencyId: string) {
  const on = await tx.execute<{ permission_key: string }>(sql`select permission_key from public.agency_superadmin_keys where agency_id = ${agencyId}::uuid`);
  const enabled = new Set(on.map((r) => r.permission_key));
  return SUPERADMIN_ONLY_KEYS.map((key) => ({ key, enabled: enabled.has(key) }));
}
export const setAgencySuperadminKey = (tx: UserTx, agencyId: string, key: string, on: boolean) =>
  guarded(async () => void (await tx.execute(sql`select app.set_agency_superadmin_key(${agencyId}::uuid, ${key}, ${on})`)));
export const isPlatformOwner = async (tx: UserTx) => (await tx.execute<{ ok: boolean }>(sql`select app.is_platform_owner() as ok`))[0]?.ok === true;

/** The signed-in user's permission keys in a client account. */
export async function myPermissions(tx: UserTx, subAccountId: string): Promise<string[]> {
  return (await tx.execute<{ key: string }>(sql`select app.my_permissions(${subAccountId}::uuid) as key`)).map((r) => r.key);
}

// ── Contact owner and assignees (the "assigned" data scope) ───────────────────────────────

export async function setContactOwner(tx: UserTx, subAccountId: string, contactId: string, userId: string | null) {
  const rows = await tx
    .update(contacts)
    .set({ ownerUserId: userId })
    .where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, contactId)))
    .returning({ id: contacts.id });
  if (rows.length === 0) throw new UserFacingError("You can't change this contact.");
}

export async function listContactAssignees(tx: UserTx, contactId: string) {
  return tx
    .select({ userId: contactAssignees.userId, name: profiles.fullName, email: profiles.email })
    .from(contactAssignees)
    .innerJoin(profiles, eq(profiles.id, contactAssignees.userId))
    .where(eq(contactAssignees.contactId, contactId));
}

export async function addContactAssignee(tx: UserTx, scope: { agencyId: string; subAccountId: string }, contactId: string, userId: string) {
  try {
    await tx.insert(contactAssignees).values({ ...scope, contactId, userId }).onConflictDoNothing();
  } catch (error) {
    if ((error as { cause?: { code?: string } }).cause?.code === "42501") throw new UserFacingError("You can't assign this contact.");
    throw error;
  }
}

export async function removeContactAssignee(tx: UserTx, contactId: string, userId: string) {
  await tx.delete(contactAssignees).where(and(eq(contactAssignees.contactId, contactId), eq(contactAssignees.userId, userId)));
}

/** Keys the user holds through their agency-wide role (what they can put into roles: you can only give what you have). */
export async function myAgencyWideKeys(tx: UserTx, agencyId: string, userId: string): Promise<string[]> {
  const rows = await tx
    .select({ key: rolePermissions.permissionKey })
    .from(memberships)
    .innerJoin(rolePermissions, eq(rolePermissions.roleId, memberships.roleId))
    .where(and(eq(memberships.agencyId, agencyId), eq(memberships.userId, userId), isNull(memberships.subAccountId), eq(memberships.status, "active")));
  return rows.map((r) => r.key);
}

/** People who can open a client account (its own team and agency-wide staff), for owner/assignee pickers. */
export async function listAccountPeople(tx: UserTx, agencyId: string, subAccountId: string) {
  const rows = await tx
    .selectDistinct({ userId: memberships.userId, fullName: profiles.fullName, email: profiles.email })
    .from(memberships)
    .innerJoin(profiles, eq(profiles.id, memberships.userId))
    .where(and(eq(memberships.agencyId, agencyId), eq(memberships.status, "active"), or(eq(memberships.subAccountId, subAccountId), isNull(memberships.subAccountId))));
  return rows.map((r) => ({ userId: r.userId, name: r.fullName || r.email || "Unnamed" })).sort((a, b) => a.name.localeCompare(b.name));
}
