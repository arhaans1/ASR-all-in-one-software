import { agencyRoleEdits, contactAssignees, contacts, membershipOverrides, memberships, profiles, rolePermissions, roles, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { SUPERADMIN_ONLY_KEYS, type DataScope, type FeatureState } from "./permissions-catalog";

/**
 * Permission settings (docs/HIERARCHY.md): roles, custom roles, memberships, overrides and data
 * scope. Every change goes through a checked SQL function: you can't give a role above your own,
 * a permission you don't hold, or a super-admin-only key the platform owner hasn't switched on.
 */

/** Turns the database's refusals into messages for the person. */
export async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const cause = (error as { cause?: { code?: string; message?: string } }).cause;
    if (cause?.code === "42501" || cause?.code === "22023" || cause?.code === "23503" || cause?.code === "P0002") {
      const msg = (cause.message && cause.message !== "not allowed" ? cause.message : "You don't have permission to do that.").replace(/\b1 client accounts\b/, "1 client account");
      throw new UserFacingError(msg.charAt(0).toUpperCase() + msg.slice(1) + (msg.endsWith(".") ? "" : "."));
    }
    throw error;
  }
}

export type RoleSummary = {
  id: string;
  key: string | null;
  name: string;
  level: string;
  isSystem: boolean;
  rank: number;
  clonedFrom: string | null;
  dataScope: DataScope | null;
  pushDefault: boolean;
  members: number;
  /** The keys the role has here: for a system role, this agency's own version when it edited it. */
  permissions: string[];
  /** A system role this agency edited (docs/HIERARCHY.md "Editing system roles"); Reset to default goes back. */
  edited: boolean;
  /** For an edited system role: the built-in keys, what Reset to default restores. */
  defaultPermissions: string[] | null;
  /** For an edited system role: built-in keys added by an update since the edit, not in this agency's version yet. */
  newDefaults: string[];
};

type RoleEdit = { roleId: string; permissions: string[]; basePermissions: string[] };

/** Built-in keys an edited role doesn't have and the agency hasn't seen yet (added to the system role later). */
export const newDefaultKeys = (defaults: readonly string[], edit: { permissions: readonly string[]; basePermissions: readonly string[] }) =>
  defaults.filter((k) => !edit.permissions.includes(k) && !edit.basePermissions.includes(k)).sort();

/** A role's keys in this agency: an agency's version of a system role replaces the built-in keys. */
function withEdits<R extends { id: string; isSystem: boolean }>(r: R, builtIn: string[], edits: RoleEdit[]) {
  const edit = r.isSystem ? edits.find((e) => e.roleId === r.id) : undefined;
  if (!edit) return { permissions: builtIn, edited: false, defaultPermissions: null, newDefaults: [] };
  return { permissions: [...edit.permissions].sort(), edited: true, defaultPermissions: builtIn, newDefaults: newDefaultKeys(builtIn, edit) };
}

const agencyEdits = (tx: UserTx, agencyId: string): Promise<RoleEdit[]> =>
  tx
    .select({ roleId: agencyRoleEdits.roleId, permissions: agencyRoleEdits.permissions, basePermissions: agencyRoleEdits.basePermissions })
    .from(agencyRoleEdits)
    .where(eq(agencyRoleEdits.agencyId, agencyId));

const roleColumns = {
  id: roles.id,
  key: roles.key,
  name: roles.name,
  level: roles.level,
  isSystem: roles.isSystem,
  rank: roles.rank,
  clonedFrom: roles.clonedFrom,
  dataScope: sql<DataScope | null>`${roles.dataScope}`,
  pushDefault: roles.pushDefault,
  subAccountId: roles.subAccountId,
  pushedFrom: roles.pushedFrom,
};

/** System roles and this agency's custom roles (not client accounts' own), with their permissions and how many hold each. */
export async function listRoles(tx: UserTx, agencyId: string): Promise<RoleSummary[]> {
  const rows = await tx
    .select(roleColumns)
    .from(roles)
    .where(and(or(isNull(roles.agencyId), eq(roles.agencyId, agencyId)), isNull(roles.subAccountId), sql`${roles.level} <> 'platform'`))
    .orderBy(sql`${roles.isSystem} desc`, sql`${roles.rank} desc`, asc(roles.name));
  if (rows.length === 0) return [];
  const [perms, edits, counts] = await Promise.all([
    tx.select().from(rolePermissions).where(inArray(rolePermissions.roleId, rows.map((r) => r.id))),
    agencyEdits(tx, agencyId),
    tx
      .select({ roleId: memberships.roleId, n: sql<number>`count(*)::int` })
      .from(memberships)
      .where(and(eq(memberships.agencyId, agencyId), inArray(memberships.roleId, rows.map((r) => r.id))))
      .groupBy(memberships.roleId),
  ]);
  return rows.map(({ subAccountId: _s, pushedFrom: _p, ...r }) => ({
    ...r,
    ...withEdits(r, perms.filter((p) => p.roleId === r.id).map((p) => p.permissionKey).sort(), edits),
    members: counts.find((c) => c.roleId === r.id)?.n ?? 0,
  }));
}

export type AccountRole = RoleSummary & {
  /** system: built in; agency: one of the agency's custom roles; account: this client account's own. */
  place: "system" | "agency" | "account";
  /** For an account role copied from an agency role (app.set_role_default). */
  pushedFrom: string | null;
};

/**
 * The roles that can be used in a client account: system roles, the agency's custom roles and this account's own
 * roles, with their permissions and how many people hold each here. An agency client role this account has its own
 * copy of is left out (the copy stands in for it).
 */
export async function listSubAccountRoles(tx: UserTx, agencyId: string, subAccountId: string): Promise<AccountRole[]> {
  const rows = await tx
    .select(roleColumns)
    .from(roles)
    .where(and(or(isNull(roles.agencyId), and(eq(roles.agencyId, agencyId), or(isNull(roles.subAccountId), eq(roles.subAccountId, subAccountId)))), sql`${roles.level} <> 'platform'`))
    .orderBy(sql`${roles.isSystem} desc`, sql`${roles.subAccountId} is null desc`, sql`${roles.rank} desc`, asc(roles.name));
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [perms, edits, counts] = await Promise.all([
    tx.select().from(rolePermissions).where(inArray(rolePermissions.roleId, ids)),
    agencyEdits(tx, agencyId),
    tx
      .select({ roleId: memberships.roleId, n: sql<number>`count(*)::int` })
      .from(memberships)
      .where(and(eq(memberships.subAccountId, subAccountId), inArray(memberships.roleId, ids)))
      .groupBy(memberships.roleId),
  ]);
  const copied = new Set(rows.filter((r) => r.subAccountId && r.pushedFrom).map((r) => r.pushedFrom));
  return rows
    .filter((r) => !copied.has(r.id))
    .map(({ subAccountId: sub, ...r }) => ({
      ...r,
      place: r.isSystem ? ("system" as const) : sub ? ("account" as const) : ("agency" as const),
      ...withEdits(r, perms.filter((p) => p.roleId === r.id).map((p) => p.permissionKey).sort(), edits),
      members: counts.find((c) => c.roleId === r.id)?.n ?? 0,
    }));
}

const roleName = z.string().trim().min(1, "Name the role").max(60);
const scopeOrNull = z.enum(["all", "team", "assigned"]).nullable().default(null);

export const subAccountRoleInput = z.object({ name: roleName, cloneFrom: z.uuid("Pick a role to start from"), dataScope: scopeOrNull });
/** A client account's own role, cloned from another; it gets only the keys you hold and never ranks above you. */
export const createSubAccountRole = (tx: UserTx, subAccountId: string, input: z.input<typeof subAccountRoleInput>) => {
  const d = subAccountRoleInput.parse(input);
  return guarded(async () => (await tx.execute<{ id: string }>(sql`select app.create_sub_account_role(${subAccountId}::uuid, ${d.name}, ${d.cloneFrom}::uuid, ${d.dataScope}) as id`))[0]!.id);
};

export const roleInput = z.object({ name: roleName, dataScope: scopeOrNull, permissions: z.array(z.string().max(80)).max(500) });
/** Save a custom role's name, records setting and full set of keys; applies to everyone holding it. Returns how many do. */
export const saveRole = (tx: UserTx, roleId: string, input: z.input<typeof roleInput>) => {
  const d = roleInput.parse(input);
  const keys = sql`array[${sql.join(d.permissions.length ? d.permissions.map((k) => sql`${k}`) : [sql`null`], sql`, `)}]::text[]`;
  return guarded(async () => (await tx.execute<{ n: number }>(sql`select app.save_role(${roleId}::uuid, ${d.name}, ${d.dataScope}, array_remove(${keys}, null)) as n`))[0]!.n);
};

export const systemRoleInput = z.object({ permissions: z.array(z.string().max(80)).max(500), dismissNew: z.boolean().default(false) });
/**
 * Save this agency's version of a system role (the whole set of keys); everyone in the agency holding it gets it
 * straight away. Keys you add must be ones you hold; the Agency owner role always keeps AGENCY_OWNER_LOCKED_KEYS.
 * `dismissNew`: built-in keys added by an update stop showing as new without being added. Returns how many hold it.
 */
export const saveSystemRole = (tx: UserTx, agencyId: string, roleId: string, input: z.input<typeof systemRoleInput>) => {
  const d = systemRoleInput.parse(input);
  return guarded(
    async () =>
      (await tx.execute<{ n: number }>(sql`select app.save_system_role(${agencyId}::uuid, ${roleId}::uuid, array(select jsonb_array_elements_text(${JSON.stringify(d.permissions)}::jsonb)), ${d.dismissNew}) as n`))[0]!.n,
  );
};

/** The system roles the signed-in person can edit for this agency (team.manage and rank, or the platform owner). */
export async function editableSystemRoleIds(tx: UserTx, agencyId: string): Promise<string[]> {
  const rows = await tx.execute<{ id: string }>(
    sql`select r.id from public.roles r where r.is_system and r.level in ('agency', 'sub_account') and app.system_role_editable(${agencyId}::uuid, r.id)`,
  );
  return rows.map((r) => r.id);
}

/** Reset to default: the agency goes back to the built-in keys of a system role (and gets later updates to them). */
export const resetSystemRole = (tx: UserTx, agencyId: string, roleId: string) =>
  guarded(async () => (await tx.execute<{ n: number }>(sql`select app.reset_system_role(${agencyId}::uuid, ${roleId}::uuid) as n`))[0]!.n);

/** Agency: copy one of its client roles into every client account (and new ones from now on), or stop adding it to new ones. */
export const setRoleDefault = (tx: UserTx, roleId: string, on: boolean, overwrite = false) =>
  guarded(async () => (await tx.execute<{ r: { created: number; updated: number } }>(sql`select app.set_role_default(${roleId}::uuid, ${on}, ${overwrite}) as r`))[0]!.r);

export const createRole = (tx: UserTx, agencyId: string, name: string, cloneFrom: string) =>
  guarded(async () => (await tx.execute<{ id: string }>(sql`select app.create_role(${agencyId}::uuid, ${roleName.parse(name)}, ${cloneFrom}::uuid) as id`))[0]!.id);
export const renameRole = (tx: UserTx, roleId: string, name: string) => guarded(async () => void (await tx.execute(sql`select app.update_role(${roleId}::uuid, ${roleName.parse(name)})`)));
export const setRolePermission = (tx: UserTx, roleId: string, key: string, on: boolean) =>
  guarded(async () => void (await tx.execute(sql`select app.set_role_permission(${roleId}::uuid, ${key}, ${on})`)));
/** Delete a custom role; anyone holding it (and pending invitations) moves to the replacement. */
export const deleteRole = (tx: UserTx, roleId: string, replacementId: string | null = null) =>
  guarded(async () => void (await tx.execute(sql`select app.delete_role(${roleId}::uuid, ${replacementId}::uuid)`)));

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

/** The signed-in user's highest role rank in a client account (agency-wide roles count): roles above it can't be given or edited. */
export async function myRoleRank(tx: UserTx, agencyId: string, subAccountId: string, userId: string): Promise<number> {
  if (await isPlatformOwner(tx)) return 100000;
  const [row] = await tx
    .select({ rank: sql<number | null>`max(${roles.rank})::int` })
    .from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .where(and(eq(memberships.userId, userId), eq(memberships.agencyId, agencyId), eq(memberships.status, "active"), or(isNull(memberships.subAccountId), eq(memberships.subAccountId, subAccountId))));
  return row?.rank ?? 0;
}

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
  const rows = await tx.execute<{ key: string }>(sql`
    select distinct k.key from memberships m cross join lateral (${roleKeysOf(sql`m.role_id`, sql`m.agency_id`)}) k
    where m.agency_id = ${agencyId}::uuid and m.user_id = ${userId}::uuid and m.sub_account_id is null and m.status = 'active'`);
  return rows.map((r) => r.key);
}

/** SQL for a role's keys in an agency (one column, `key`): the agency's version of a system role when it has one. */
export const roleKeysOf = (roleId: ReturnType<typeof sql>, agencyId: ReturnType<typeof sql>) => sql`
  select rp.permission_key as key from role_permissions rp where rp.role_id = ${roleId}
    and not exists (select 1 from agency_role_edits e where e.agency_id = ${agencyId} and e.role_id = ${roleId})
  union
  select unnest(e.permissions) from agency_role_edits e where e.agency_id = ${agencyId} and e.role_id = ${roleId}`;

/** People who can open a client account (its own team and agency-wide staff), for owner/assignee pickers. */
export async function listAccountPeople(tx: UserTx, agencyId: string, subAccountId: string) {
  const rows = await tx
    .selectDistinct({ userId: memberships.userId, fullName: profiles.fullName, email: profiles.email })
    .from(memberships)
    .innerJoin(profiles, eq(profiles.id, memberships.userId))
    .where(and(eq(memberships.agencyId, agencyId), eq(memberships.status, "active"), or(eq(memberships.subAccountId, subAccountId), isNull(memberships.subAccountId))));
  return rows.map((r) => ({ userId: r.userId, name: r.fullName || r.email || "Unnamed" })).sort((a, b) => a.name.localeCompare(b.name));
}

// ── Plans and feature gating (phase 3) ───────────────────────────────────────────────────

/** Each feature's state in a client account. */
export async function featureStates(tx: UserTx, subAccountId: string): Promise<Record<string, FeatureState>> {
  const rows = await tx.execute<{ feature_key: string; state: FeatureState }>(sql`select * from app.sub_account_feature_states(${subAccountId}::uuid)`);
  return Object.fromEntries(rows.map((r) => [r.feature_key, r.state]));
}

/** An agency's entitlements: its platform plan's state, the platform owner's override, and the result. */
export async function agencyEntitlements(tx: UserTx, agencyId: string) {
  const rows = await tx.execute<{ key: string; label: string; plan_state: FeatureState | null; override: FeatureState | null; state: FeatureState }>(sql`
    select f.key, f.label,
      (select pf.state from public.agencies a join public.plans p on p.key = a.plan and p.level = 'agency' join public.plan_features pf on pf.plan_id = p.id where a.id = ${agencyId}::uuid and pf.feature_key = f.key) as plan_state,
      (select o.state from public.agency_feature_overrides o where o.agency_id = ${agencyId}::uuid and o.feature_key = f.key) as override,
      app.agency_feature_state(${agencyId}::uuid, f.key) as state
    from public.features f order by f.label`);
  return rows.map((r) => ({ key: r.key, label: r.label, planState: r.plan_state, override: r.override, state: r.state }));
}

/** The agency's client plans with their feature states, and which client accounts use each. */
export async function listClientPlans(tx: UserTx, agencyId: string) {
  const plans = await tx.execute<{ id: string; name: string; price: number; currency: string; interval: string; accounts: number; snapshot_id: string | null; storage_limit: string | null }>(sql`
    select p.id, p.name, p.price, p.currency, p.interval, p.snapshot_id, p.storage_limit_bytes::text as storage_limit, (select count(*)::int from public.sub_accounts s where s.plan_id = p.id) as accounts
    from public.plans p where p.agency_id = ${agencyId}::uuid and p.level = 'sub_account' order by p.price, p.name`);
  const feats = plans.length
    ? await tx.execute<{ plan_id: string; feature_key: string; state: FeatureState }>(sql`select plan_id, feature_key, state from public.plan_features where plan_id in ${sql`(${sql.join(plans.map((p) => sql`${p.id}::uuid`), sql`, `)})`}`)
    : [];
  return plans.map(({ storage_limit, ...p }) => ({ ...p, storageLimitBytes: storage_limit === null ? null : Number(storage_limit), features: Object.fromEntries(feats.filter((f) => f.plan_id === p.id).map((f) => [f.feature_key, f.state])) as Record<string, FeatureState> }));
}

/** Client accounts with their plan and their own feature settings. */
export async function listSubAccountPlans(tx: UserTx, agencyId: string) {
  const subs = await tx.execute<{ id: string; name: string; plan_id: string | null }>(sql`select id, name, plan_id from public.sub_accounts where agency_id = ${agencyId}::uuid and deleted_at is null order by name`);
  const own = subs.length
    ? await tx.execute<{ sub_account_id: string; feature_key: string; state: FeatureState }>(sql`select sub_account_id, feature_key, state from public.sub_account_features where agency_id = ${agencyId}::uuid`)
    : [];
  return subs.map((s) => ({ id: s.id, name: s.name, planId: s.plan_id, features: Object.fromEntries(own.filter((o) => o.sub_account_id === s.id).map((o) => [o.feature_key, o.state])) as Record<string, FeatureState> }));
}

const stateOrNull = z.enum(["enabled", "locked", "hidden"]).nullable();
export const setAgencyFeature = (tx: UserTx, agencyId: string, feature: string, state: FeatureState | null) =>
  guarded(async () => void (await tx.execute(sql`select app.set_agency_feature(${agencyId}::uuid, ${feature}, ${stateOrNull.parse(state)})`)));
export const clientPlanInput = z.object({ name: z.string().trim().min(1, "Name the plan").max(60), price: z.coerce.number().int().min(0).max(100_000_000), currency: z.string().regex(/^[A-Z]{3}$/).default("INR"), interval: z.enum(["month", "year", "one_time"]).default("month") });
export const saveClientPlan = (tx: UserTx, agencyId: string, planId: string | null, input: z.input<typeof clientPlanInput>) => {
  const d = clientPlanInput.parse(input);
  return guarded(async () => (await tx.execute<{ id: string }>(sql`select app.save_client_plan(${agencyId}::uuid, ${planId}::uuid, ${d.name}, ${d.price}::int, ${d.currency}, ${d.interval}) as id`))[0]!.id);
};
export const deleteClientPlan = (tx: UserTx, planId: string) => guarded(async () => void (await tx.execute(sql`select app.delete_client_plan(${planId}::uuid)`)));
export const setPlanFeature = (tx: UserTx, planId: string, feature: string, state: FeatureState | null) =>
  guarded(async () => void (await tx.execute(sql`select app.set_plan_feature(${planId}::uuid, ${feature}, ${stateOrNull.parse(state)})`)));
export const setSubAccountPlan = (tx: UserTx, subAccountId: string, planId: string | null) =>
  guarded(async () => void (await tx.execute(sql`select app.set_sub_account_plan(${subAccountId}::uuid, ${planId}::uuid)`)));
export const setSubAccountFeature = (tx: UserTx, subAccountId: string, feature: string, state: FeatureState | null) =>
  guarded(async () => void (await tx.execute(sql`select app.set_sub_account_feature(${subAccountId}::uuid, ${feature}, ${stateOrNull.parse(state)})`)));
