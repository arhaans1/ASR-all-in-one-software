import {
  agencies,
  agencyMembers,
  memberships,
  pipelineStages,
  pipelines,
  profiles,
  roles,
  subAccountMembers,
  subAccounts,
  supportGrants,
  type UserTx,
} from "@asr/db";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { isUniqueViolation, UserFacingError } from "./errors";
import { assertWithinLimit } from "./plans";
import { MODULES, type SubAccountRoleLevel } from "./modules";

export const createAgencyInput = z.object({
  name: z.string().trim().min(2, "Agency name is too short").max(100),
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/, "Use 3–48 lowercase letters, numbers or dashes"),
});

export const createSubAccountInput = z.object({
  agencyId: z.uuid(),
  name: z.string().trim().min(2, "Name is too short").max(100),
  timezone: z.string().trim().min(1).default("Asia/Kolkata"),
});

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export async function createAgency(tx: UserTx, input: z.input<typeof createAgencyInput>): Promise<string> {
  const { name, slug } = createAgencyInput.parse(input);
  try {
    const rows = await tx.execute<{ id: string }>(sql`select app.create_agency(${name}, ${slug}) as id`);
    return rows[0]!.id;
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserFacingError("That agency URL name is taken. Try another.");
    throw error;
  }
}

export const DEFAULT_PIPELINE_STAGES = ["New lead", "Contacted", "Qualified", "Proposal sent", "Negotiation"];

/** Creates a sub-account (one client business) with a starter sales pipeline. */
export async function createSubAccount(tx: UserTx, input: z.input<typeof createSubAccountInput>): Promise<string> {
  const { agencyId, name, timezone } = createSubAccountInput.parse(input);
  await assertWithinLimit(tx, agencyId, "subAccounts");
  const [sub] = await tx.insert(subAccounts).values({ agencyId, name, timezone }).returning({ id: subAccounts.id });
  const subAccountId = sub!.id;
  const [pipeline] = await tx
    .insert(pipelines)
    .values({ agencyId, subAccountId, name: "Sales pipeline" })
    .returning({ id: pipelines.id });
  await tx.insert(pipelineStages).values(
    DEFAULT_PIPELINE_STAGES.map((stageName, position) => ({
      agencyId,
      subAccountId,
      pipelineId: pipeline!.id,
      name: stageName,
      position,
    })),
  );
  return subAccountId;
}

export type Workspaces = {
  /** role "support": platform staff on an open support grant or owner visit, until `visitEndsAt`. */
  agencies: { id: string; name: string; slug: string; role: "owner" | "staff" | "support"; visitEndsAt?: Date }[];
  subAccounts: { id: string; name: string; agencyId: string; agencyName: string }[];
};

/** Everything the signed-in user can open. Row-level security does the filtering. */
export async function getWorkspaces(tx: UserTx, userId: string): Promise<Workspaces> {
  // Agencies where they work across every client account (an agency-wide membership).
  const myAgencies = await tx
    .select({ id: agencies.id, name: agencies.name, slug: agencies.slug, roleKey: roles.key })
    .from(memberships)
    .innerJoin(agencies, eq(agencies.id, memberships.agencyId))
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .where(and(eq(memberships.userId, userId), isNull(memberships.subAccountId), eq(memberships.status, "active"), isNull(agencies.deletedAt)))
    .orderBy(asc(agencies.name));

  const subs = await tx
    .select({ id: subAccounts.id, name: subAccounts.name, agencyId: subAccounts.agencyId, agencyName: agencies.name })
    .from(subAccounts)
    .innerJoin(agencies, eq(agencies.id, subAccounts.agencyId))
    .where(and(isNull(subAccounts.deletedAt), isNull(agencies.deletedAt)))
    .orderBy(asc(agencies.name), asc(subAccounts.name));

  // Agencies platform staff are visiting right now (a whole-agency support grant or owner visit).
  const visits = await tx
    .select({ id: agencies.id, name: agencies.name, slug: agencies.slug, expiresAt: supportGrants.expiresAt })
    .from(supportGrants)
    .innerJoin(agencies, eq(agencies.id, supportGrants.agencyId))
    .where(and(eq(supportGrants.platformUserId, userId), isNull(supportGrants.subAccountId), isNull(supportGrants.revokedAt), gt(supportGrants.expiresAt, sql`now()`), isNull(agencies.deletedAt)))
    .orderBy(asc(agencies.name));

  const list: Workspaces["agencies"] = myAgencies.map(({ roleKey, ...a }) => ({ ...a, role: roleKey === "agency_owner" ? ("owner" as const) : ("staff" as const) }));
  for (const v of visits) {
    const seen = list.find((a) => a.id === v.id);
    if (!seen) list.push({ id: v.id, name: v.name, slug: v.slug, role: "support", visitEndsAt: v.expiresAt });
    else if (seen.role === "support" && seen.visitEndsAt && v.expiresAt > seen.visitEndsAt) seen.visitEndsAt = v.expiresAt;
  }
  return { agencies: list, subAccounts: subs };
}

export type SubAccountAccess = {
  subAccount: { id: string; name: string; timezone: string; kind: "client" | "internal" };
  agency: { id: string; name: string; branding: Record<string, unknown> };
  level: SubAccountRoleLevel;
  /** Modules they can open ("<module>.view"). */
  modules: string[];
  /** Every permission key they hold here (app.my_permissions), for buttons and menus. */
  permissions: string[];
  /** Each feature's state here: hidden ones are gone, locked ones show with an upgrade prompt. */
  features: Record<string, "enabled" | "locked" | "hidden">;
  /** SaaS mode: when the account is (or will be) paused for its client's people, and why. */
  billing: ClientBilling;
};

export type ClientBilling = { pausedAt: Date | null; reason: "payment_failed" | "cancelled" | "manual" | null };

/** Paused now (not just scheduled after a failed payment). */
export const isPaused = (b: ClientBilling, now = new Date()) => b.pausedAt !== null && b.pausedAt <= now;

/** What this user may do inside one sub-account (from their memberships), or null if they can't open it. */
export async function getSubAccountAccess(
  tx: UserTx,
  userId: string,
  subAccountId: string,
): Promise<SubAccountAccess | null> {
  const [row] = await tx
    .select({
      id: subAccounts.id,
      name: subAccounts.name,
      timezone: subAccounts.timezone,
      kind: subAccounts.kind,
      billingPausedAt: subAccounts.billingPausedAt,
      billingPauseReason: subAccounts.billingPauseReason,
      agencyId: agencies.id,
      agencyName: agencies.name,
      branding: agencies.branding,
    })
    .from(subAccounts)
    .innerJoin(agencies, eq(agencies.id, subAccounts.agencyId))
    .where(and(eq(subAccounts.id, subAccountId), isNull(subAccounts.deletedAt), isNull(agencies.deletedAt)));
  if (!row) return null; // not visible, or archived

  const mine = await tx
    .select({ subAccountId: memberships.subAccountId, roleKey: roles.key })
    .from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .where(and(eq(memberships.userId, userId), eq(memberships.agencyId, row.agencyId), eq(memberships.status, "active")));
  const agencyWide = mine.find((m) => m.subAccountId === null);
  const here = mine.find((m) => m.subAccountId === subAccountId);
  const permissions = (await tx.execute<{ key: string }>(sql`select app.my_permissions(${subAccountId}::uuid) as key`)).map((r) => r.key);
  const features = Object.fromEntries(
    (await tx.execute<{ feature_key: string; state: "enabled" | "locked" | "hidden" }>(sql`select * from app.sub_account_feature_states(${subAccountId}::uuid)`)).map((r) => [r.feature_key, r.state]),
  );
  const manage = permissions.includes("settings.edit");

  let level: SubAccountRoleLevel;
  if (agencyWide) level = agencyWide.roleKey === "agency_owner" ? "agency_owner" : manage ? "agency_staff" : "user";
  else if ((await tx.execute<{ ok: boolean }>(sql`select app.platform_sub_access(${subAccountId}::uuid) as ok`))[0]?.ok) level = "platform_admin";
  else if (here) level = manage ? "admin" : "user";
  else return null;

  return {
    subAccount: { id: row.id, name: row.name, timezone: row.timezone, kind: row.kind as "client" | "internal" },
    agency: { id: row.agencyId, name: row.agencyName, branding: row.branding },
    level,
    modules: MODULES.filter((m) => (level === "platform_admin" ? features[m.key] !== "hidden" && features[m.key] !== "locked" : permissions.includes(`${m.key}.view`))).map((m) => m.key),
    permissions,
    features,
    billing: { pausedAt: row.billingPausedAt, reason: row.billingPauseReason as ClientBilling["reason"] },
  };
}

export async function isPlatformAdmin(tx: UserTx): Promise<boolean> {
  const rows = await tx.execute<{ ok: boolean }>(sql`select app.is_platform_admin() as ok`);
  return rows[0]?.ok === true;
}

export type AgencyAccess = {
  agency: { id: string; name: string; slug: string; branding: Record<string, unknown> };
  role: "owner" | "staff" | "platform_admin";
  /** Agency-level permission keys they hold (app.can_agency). */
  permissions: string[];
};

/** The user's role in an agency, from their agency-wide membership (platform admins count as owners), or null. */
export async function getAgencyAccess(tx: UserTx, userId: string, agencyId: string): Promise<AgencyAccess | null> {
  const [agency] = await tx
    .select({ id: agencies.id, name: agencies.name, slug: agencies.slug, branding: agencies.branding })
    .from(agencies)
    .where(and(eq(agencies.id, agencyId), isNull(agencies.deletedAt)));
  if (!agency) return null; // not visible, or archived
  const [member] = await tx
    .select({ roleKey: roles.key })
    .from(memberships)
    .innerJoin(roles, eq(roles.id, memberships.roleId))
    .where(and(eq(memberships.agencyId, agencyId), eq(memberships.userId, userId), isNull(memberships.subAccountId), eq(memberships.status, "active")));
  const permissions = (await tx.execute<{ key: string }>(sql`select p.key from public.permissions p where p.level = 'agency' and app.can_agency(${agencyId}::uuid, p.key) order by p.key`)).map((r) => r.key);
  if (member) return { agency, role: member.roleKey === "agency_owner" ? "owner" : "staff", permissions };
  if (await isPlatformAdmin(tx)) return { agency, role: "platform_admin", permissions };
  return null; // e.g. a sub-account user can read the agency's branding but has no agency role
}

export async function listSubAccounts(tx: UserTx, agencyId: string) {
  return tx
    .select({
      id: subAccounts.id,
      name: subAccounts.name,
      kind: subAccounts.kind,
      timezone: subAccounts.timezone,
      createdAt: subAccounts.createdAt,
      billingPausedAt: subAccounts.billingPausedAt,
      billingPauseReason: subAccounts.billingPauseReason,
      billingSubscriptionId: subAccounts.billingSubscriptionId,
    })
    .from(subAccounts)
    .where(and(eq(subAccounts.agencyId, agencyId), isNull(subAccounts.deletedAt)))
    .orderBy(asc(subAccounts.name));
}

/** Platform admin: every agency with its size, archived ones last (with when they were deleted). */
export async function listAllAgencies(tx: UserTx) {
  const rows = await tx.execute<{
    id: string;
    name: string;
    slug: string;
    plan: string;
    created_at: string;
    sub_accounts: number;
    members: number;
    deleted_at: string | null;
    branding: { logoUrl?: string; primaryColor?: string };
  }>(sql`select * from app.platform_agencies()`);
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    slug: r.slug,
    plan: r.plan,
    createdAt: new Date(r.created_at),
    subAccounts: r.sub_accounts,
    members: r.members,
    deletedAt: r.deleted_at ? new Date(r.deleted_at) : null,
    branding: r.branding ?? {},
  }));
}

/** Platform owner: one agency's client accounts (names only) and whether a visit covers each. */
export async function ownerAgencySubAccounts(tx: UserTx, agencyId: string) {
  const rows = await tx.execute<{ id: string; name: string; kind: "client" | "internal"; created_at: string; visiting: boolean }>(sql`select * from app.platform_agency_sub_accounts(${agencyId}::uuid)`);
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, createdAt: new Date(r.created_at), visiting: r.visiting }));
}

/** Platform staff: whether a support grant or owner visit lets them see this agency's data now. */
export async function hasAgencyVisit(tx: UserTx, agencyId: string) {
  const [r] = await tx.execute<{ ok: boolean }>(sql`select app.platform_access(${agencyId}::uuid, null) as ok`);
  return r?.ok === true;
}

/** Platform admin: create an agency without joining it (its owner is then invited). */
export async function adminCreateAgency(tx: UserTx, input: z.input<typeof createAgencyInput>): Promise<string> {
  const { name, slug } = createAgencyInput.parse(input);
  try {
    const rows = await tx.execute<{ id: string }>(sql`select app.admin_create_agency(${name}, ${slug}) as id`);
    return rows[0]!.id;
  } catch (error) {
    if (isUniqueViolation(error)) throw new UserFacingError("That agency URL name is taken. Try another.");
    throw error;
  }
}

/** The signed-in user's own profile (name and email shown in the app). */
export async function getMyProfile(tx: UserTx, userId: string) {
  const [row] = await tx
    .select({ fullName: profiles.fullName, email: profiles.email })
    .from(profiles)
    .where(eq(profiles.id, userId));
  return row ?? null;
}
