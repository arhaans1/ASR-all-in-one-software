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
import { and, asc, eq, gt, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { isUniqueViolation, UserFacingError } from "./errors";
import { assertWithinLimit } from "./plans";
import { MODULES, type SubAccountRoleLevel } from "./modules";

export const createAgencyInput = z.object({
  name: z.string().trim().min(2, "Agency name is too short").max(100),
  /** Optional: without one, the URL name comes from the agency name (made unique, see `createAgency`). */
  slug: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/, "Use 3–48 lowercase letters, numbers or dashes")
    .optional(),
});

/** Who runs a client account (docs/ONBOARDING-REVAMP.md §6). */
export const SUB_ACCOUNT_MANAGEMENT = { managed: "Managed by agency", self: "Self-managed by client" } as const;
export type SubAccountManagement = keyof typeof SUB_ACCOUNT_MANAGEMENT;

export const createSubAccountInput = z.object({
  agencyId: z.uuid(),
  name: z.string().trim().min(2, "Name is too short").max(100),
  timezone: z.string().trim().min(1).default("Asia/Kolkata"),
  management: z.enum(["managed", "self"]).default("managed"),
});

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/** URL names to try for an agency named `name`: "sunrise-agency", then "sunrise-agency-2" … and a random one. */
export function agencySlugCandidates(name: string): string[] {
  let base = slugify(name).slice(0, 44).replace(/-+$/, "");
  if (base.length < 3) base = base ? `agency-${base}` : "agency";
  const random = Math.random().toString(36).slice(2, 8);
  return [base, ...Array.from({ length: 8 }, (_, i) => `${base}-${i + 2}`), `${base}-${random}`];
}

/**
 * Creates an agency with `create` (the signed-in person's `app.create_agency`, or the admin's). A URL
 * name the person typed must be free; one made from the agency name gets a number added when it's taken
 * (two agencies called "Sunrise Agency" both sign up fine). Each try runs in a savepoint, so a taken name
 * doesn't abort the transaction.
 */
async function createWithSlug(tx: UserTx, input: z.input<typeof createAgencyInput>, create: (name: string, slug: string) => SQL): Promise<string> {
  const { name, slug } = createAgencyInput.parse(input);
  const candidates = slug ? [slug] : agencySlugCandidates(name);
  for (const candidate of candidates) {
    try {
      const rows = await tx.transaction((sp) => sp.execute<{ id: string }>(create(name, candidate)));
      return rows[0]!.id;
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
    }
  }
  throw new UserFacingError("That agency URL name is taken. Try another.");
}

export async function createAgency(tx: UserTx, input: z.input<typeof createAgencyInput>): Promise<string> {
  return createWithSlug(tx, input, (name, slug) => sql`select app.create_agency(${name}, ${slug}) as id`);
}

export const DEFAULT_PIPELINE_STAGES = ["New lead", "Contacted", "Qualified", "Proposal sent", "Negotiation"];

/** Creates a sub-account (one client business) with a starter sales pipeline. */
export async function createSubAccount(tx: UserTx, input: z.input<typeof createSubAccountInput>): Promise<string> {
  const { agencyId, name, timezone, management } = createSubAccountInput.parse(input);
  await assertWithinLimit(tx, agencyId, "subAccounts");
  const [sub] = await tx.insert(subAccounts).values({ agencyId, name, timezone, management }).returning({ id: subAccounts.id });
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
  /** `line`: the business's address (Settings → Account), the switcher's second line; null when none is saved. */
  subAccounts: { id: string; name: string; agencyId: string; agencyName: string; line?: string | null }[];
};

/** Everything the signed-in user can open. Row-level security does the filtering. One query. */
export async function getWorkspaces(tx: UserTx, userId: string): Promise<Workspaces> {
  const [row] = await tx.execute<WorkspaceRows>(sql`select ${workspaceColumns(userId)}`);
  return toWorkspaces(row!);
}

type WorkspaceRows = {
  my_agencies: { id: string; name: string; slug: string; roleKey: string }[];
  subs: Workspaces["subAccounts"];
  visits: { id: string; name: string; slug: string; expiresAt: string }[];
};

/**
 * Agencies where they work across every client account (an agency-wide membership), the client accounts
 * they can see, and agencies platform staff are visiting right now (a whole-agency support grant or owner visit).
 */
const workspaceColumns = (userId: string) => sql`
  coalesce((select json_agg(json_build_object('id', a.id, 'name', a.name, 'slug', a.slug, 'roleKey', r.key) order by a.name)
    from public.memberships m join public.agencies a on a.id = m.agency_id join public.roles r on r.id = m.role_id
    where m.user_id = ${userId} and m.sub_account_id is null and m.status = 'active' and a.deleted_at is null), '[]'::json) as my_agencies,
  coalesce((select json_agg(json_build_object('id', s.id, 'name', s.name, 'agencyId', s.agency_id, 'agencyName', a.name, 'line', nullif(btrim(s.business_address), '')) order by a.name, s.name)
    from public.sub_accounts s join public.agencies a on a.id = s.agency_id
    where s.deleted_at is null and a.deleted_at is null), '[]'::json) as subs,
  coalesce((select json_agg(json_build_object('id', a.id, 'name', a.name, 'slug', a.slug, 'expiresAt', g.expires_at) order by a.name)
    from public.support_grants g join public.agencies a on a.id = g.agency_id
    where g.platform_user_id = ${userId} and g.sub_account_id is null and g.revoked_at is null and g.expires_at > now() and a.deleted_at is null), '[]'::json) as visits`;

function toWorkspaces(row: WorkspaceRows): Workspaces {
  const list: Workspaces["agencies"] = row.my_agencies.map(({ roleKey, ...a }) => ({ ...a, role: roleKey === "agency_owner" ? ("owner" as const) : ("staff" as const) }));
  for (const v of row.visits) {
    const expiresAt = new Date(v.expiresAt);
    const seen = list.find((a) => a.id === v.id);
    if (!seen) list.push({ id: v.id, name: v.name, slug: v.slug, role: "support", visitEndsAt: expiresAt });
    else if (seen.role === "support" && seen.visitEndsAt && expiresAt > seen.visitEndsAt) seen.visitEndsAt = expiresAt;
  }
  return { agencies: list, subAccounts: row.subs };
}

/**
 * Which of the three levels (like GoHighLevel) someone works at, for where they land and what the frame shows
 * (docs/HIERARCHY.md "Where people land"): platform staff ("platform"), agency members ("agency"), people who only
 * belong to client accounts ("account"), or nobody yet ("none").
 */
export type HomeLevel = "platform" | "agency" | "account" | "none";

export function homeLevel(ws: Workspaces, superAdmin: boolean): HomeLevel {
  if (superAdmin) return "platform";
  if (ws.agencies.some((a) => a.role !== "support")) return "agency";
  if (ws.subAccounts.length > 0) return "account";
  return "none";
}

/**
 * Where "/" sends them: the super admin area, their only agency's dashboard, or their only client account. Null when
 * they have several to choose from ("/workspaces") or nothing yet (the welcome page).
 */
export function landingPath(ws: Workspaces, superAdmin: boolean): string | null {
  const level = homeLevel(ws, superAdmin);
  if (level === "platform") return "/admin";
  if (level === "agency") {
    const one = soleAgency(ws, superAdmin);
    return one ? `/agency/${one.id}` : null;
  }
  // Straight to the Dashboard, not /s/<id> (which only redirects there): one server round trip fewer at sign-in.
  if (level === "account" && ws.subAccounts.length === 1) return `/s/${ws.subAccounts[0]!.id}/dashboard`;
  return null;
}

/**
 * Their one agency, when they work in exactly one and aren't platform staff (docs/HIERARCHY.md "Where people land"):
 * they land on its dashboard, /workspaces sends them there, and the sidebar, user menu and account switcher show no
 * "Workspaces" / "All workspaces" link.
 */
export function soleAgency(ws: Workspaces, superAdmin: boolean): { id: string; name: string } | null {
  if (homeLevel(ws, superAdmin) !== "agency") return null;
  const own = ws.agencies.filter((a) => a.role !== "support");
  return own.length === 1 ? { id: own[0]!.id, name: own[0]!.name } : null;
}

/**
 * The "all workspaces" link in the switcher, user menu and home sidebar, worded for their level. None for someone
 * with a single client account (they never see a chooser) or nothing at all. The sidebar, user menu and switcher also
 * leave it out for someone in a single agency (`soleAgency`).
 */
export function homeLink(ws: Workspaces, superAdmin: boolean): { href: string; label: string } | null {
  const level = homeLevel(ws, superAdmin);
  if (level === "platform" || level === "agency") return { href: "/workspaces", label: "All workspaces" };
  if (level === "account" && ws.subAccounts.length > 1) return { href: "/workspaces", label: "All accounts" };
  return null;
}

export type ShellData = {
  workspaces: Workspaces;
  superAdmin: boolean;
  /** The platform owner (app.is_platform_owner): revenue and GST pages in the super admin menu. */
  platformOwner: boolean;
  profile: { fullName: string | null; email: string | null } | null;
  prefs: Record<string, unknown>;
};

/** What the app frame needs (workspace switcher, user menu, theme), in one query. */
export async function loadShellData(tx: UserTx, userId: string): Promise<ShellData> {
  const [row] = await tx.execute<WorkspaceRows & { super_admin: boolean; platform_owner: boolean; profile: ShellData["profile"]; prefs: Record<string, unknown> | null }>(sql`
    select ${workspaceColumns(userId)},
      app.is_platform_admin() as super_admin,
      app.is_platform_owner() as platform_owner,
      (select json_build_object('fullName', p.full_name, 'email', p.email) from public.profiles p where p.id = ${userId}) as profile,
      (select u.prefs from public.user_preferences u where u.user_id = ${userId}) as prefs`);
  return { workspaces: toWorkspaces(row!), superAdmin: row!.super_admin === true, platformOwner: row!.platform_owner === true, profile: row!.profile ?? null, prefs: row!.prefs ?? {} };
}

export type SubAccountAccess = {
  subAccount: { id: string; name: string; timezone: string; kind: "client" | "internal"; management: SubAccountManagement };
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
  /** ASR's billing of the agency: paused for a failed renewal closes every client account (app.can_uncached). */
  agencyBilling: { paused: boolean; pausedAt: Date | null };
  /** They're on the agency's own team (an agency-wide membership), not only the client's. */
  agencyMember: boolean;
  /**
   * They work on this account as the agency's team: agency-wide, or assigned to it with an agency role (app.assign_staff).
   * They use the agency's Client Hub for its chat (docs/COMM-HUB.md "Who sees which clients").
   */
  agencyTeam: boolean;
  /**
   * The names of the roles behind their access here, for labels: their agency-wide role (every client account) and
   * their own role in this account. Someone with both holds the permissions of both (app.my_permissions).
   */
  roleNames: { agency: string | null; account: string | null };
  /**
   * Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock"): the account's setting, and whether this person is
   * held on the Onboarding tab by it (locked, and they're the client's own; app.can refuses them everything else).
   */
  onboardingLock: "open" | "locked";
  onboardingLocked: boolean;
  /** The agency's custom menu links for this account, in order (docs/HIERARCHY.md "Custom menu links"). */
  menuLinks: { id: string; label: string; url: string; openIn: "new_tab" | "embed" }[];
};

export type ClientBilling = { pausedAt: Date | null; reason: "payment_failed" | "cancelled" | "manual" | null };

function agencyBillingState(pausedAt: string | null): SubAccountAccess["agencyBilling"] {
  const at = pausedAt === null ? null : new Date(pausedAt);
  return { paused: at !== null && at <= new Date(), pausedAt: at };
}

/** Paused now (not just scheduled after a failed payment). */
export const isPaused = (b: ClientBilling, now = new Date()) => b.pausedAt !== null && b.pausedAt <= now;

/** What this user may do inside one sub-account (from their memberships), or null if they can't open it. One query. */
export async function getSubAccountAccess(
  tx: UserTx,
  userId: string,
  subAccountId: string,
): Promise<SubAccountAccess | null> {
  const [row] = await tx.execute<{
    id: string;
    name: string;
    timezone: string;
    kind: string;
    management: SubAccountManagement;
    onboarding_lock: "open" | "locked";
    billing_paused_at: string | null;
    billing_pause_reason: string | null;
    agency_billing_paused_at: string | null;
    agency_id: string;
    agency_name: string;
    branding: Record<string, unknown>;
    mine: { subAccountId: string | null; roleKey: string | null; roleName: string; roleLevel: string }[];
    permissions: string[];
    features: Record<string, "enabled" | "locked" | "hidden">;
    platform: boolean;
    menu_links: { id: string; label: string; url: string; openIn: "new_tab" | "embed" }[];
  }>(sql`
    select s.id, s.name, s.timezone, s.kind, s.management, s.onboarding_lock, s.billing_paused_at, s.billing_pause_reason, a.billing_paused_at as agency_billing_paused_at,
      a.id as agency_id, a.name as agency_name, a.branding,
      coalesce((select json_agg(json_build_object('subAccountId', m.sub_account_id, 'roleKey', r.key, 'roleName', r.name, 'roleLevel', r.level))
        from public.memberships m join public.roles r on r.id = m.role_id
        where m.user_id = ${userId} and m.agency_id = a.id and m.status = 'active'), '[]'::json) as mine,
      array(select app.my_permissions(s.id)) as permissions,
      coalesce((select json_object_agg(f.feature_key, f.state) from app.sub_account_feature_states(s.id) f), '{}'::json) as features,
      app.platform_sub_access(s.id) as platform,
      coalesce((select json_agg(json_build_object('id', l.id, 'label', l.label, 'url', l.url, 'openIn', l.open_in) order by l.position, l.created_at)
        from public.agency_menu_links l where l.agency_id = a.id and (l.sub_account_ids is null or s.id = any(l.sub_account_ids))), '[]'::json) as menu_links
    from public.sub_accounts s join public.agencies a on a.id = s.agency_id
    where s.id = ${subAccountId} and s.deleted_at is null and a.deleted_at is null`);
  if (!row) return null; // not visible, or archived

  const agencyWide = row.mine.find((m) => m.subAccountId === null);
  const here = row.mine.find((m) => m.subAccountId === subAccountId);
  const { permissions, features } = row;
  const manage = permissions.includes("settings.edit");

  let level: SubAccountRoleLevel;
  if (agencyWide) level = agencyWide.roleKey === "agency_owner" ? "agency_owner" : manage ? "agency_staff" : "user";
  else if (row.platform) level = "platform_admin";
  else if (here) level = manage ? "admin" : "user";
  else return null;

  return {
    subAccount: { id: row.id, name: row.name, timezone: row.timezone, kind: row.kind as "client" | "internal", management: row.management },
    agency: { id: row.agency_id, name: row.agency_name, branding: row.branding },
    level,
    modules: MODULES.filter((m) => (level === "platform_admin" ? features[m.key] !== "hidden" && features[m.key] !== "locked" : permissions.includes(`${m.key}.view`))).map((m) => m.key),
    permissions,
    features,
    billing: { pausedAt: row.billing_paused_at === null ? null : new Date(row.billing_paused_at), reason: row.billing_pause_reason as ClientBilling["reason"] },
    agencyBilling: agencyBillingState(row.agency_billing_paused_at),
    agencyMember: agencyWide !== undefined,
    agencyTeam: agencyWide !== undefined || here?.roleLevel === "agency",
    roleNames: { agency: agencyWide?.roleName ?? null, account: here?.roleName ?? null },
    onboardingLock: row.onboarding_lock,
    // The same rule as app.can_uncached's lock (0871 + 1208).
    onboardingLocked: row.onboarding_lock === "locked" && row.kind === "client" && row.management === "managed" && !agencyWide && !row.platform,
    menuLinks: row.menu_links,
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
  /** The name of their agency-wide role (Agency owner, Agency admin, a custom role…); null for platform staff. */
  roleName: string | null;
  /**
   * On the agency's team but assigned to some client accounts only (no agency-wide membership): they open the Client
   * Hub for those clients and nothing else of the agency (docs/COMM-HUB.md "Who sees which clients").
   */
  assigned?: true;
};

/** The user's role in an agency, from their agency-wide membership (platform admins count as owners), or null. One query. */
export async function getAgencyAccess(tx: UserTx, userId: string, agencyId: string): Promise<AgencyAccess | null> {
  const [row] = await tx.execute<{ id: string; name: string; slug: string; branding: Record<string, unknown>; role_key: string | null; role_name: string | null; member: boolean; permissions: string[]; platform_admin: boolean }>(sql`
    select a.id, a.name, a.slug, a.branding, mr.key as role_key, mr.name as role_name, mr.id is not null as member,
      array(select p.key from public.permissions p where p.level = 'agency' and app.can_agency(a.id, p.key) order by p.key) as permissions,
      app.is_platform_admin() as platform_admin
    from public.agencies a
    left join lateral (select r.id, r.key, r.name from public.memberships m join public.roles r on r.id = m.role_id
        where m.agency_id = a.id and m.user_id = ${userId} and m.sub_account_id is null and m.status = 'active' limit 1) mr on true
    where a.id = ${agencyId} and a.deleted_at is null`);
  if (!row) return null; // not visible, or archived
  const agency = { id: row.id, name: row.name, slug: row.slug, branding: row.branding };
  // Custom agency roles have no key: any agency-wide membership counts.
  if (row.member) return { agency, role: row.role_key === "agency_owner" ? "owner" : "staff", permissions: row.permissions, roleName: row.role_name };
  if (row.platform_admin) return { agency, role: "platform_admin", permissions: row.permissions, roleName: null };
  return null; // e.g. a sub-account user can read the agency's branding but has no agency role
}

/**
 * {@link getAgencyAccess}, or for the agency's team assigned to some client accounts only, a Client Hub-only access
 * (`assigned`, no agency permissions; app.comm_hub_member). The agency's frame and the Client Hub use this; every other
 * agency page keeps getAgencyAccess.
 */
export async function getAgencyHubAccess(tx: UserTx, userId: string, agencyId: string): Promise<AgencyAccess | null> {
  const access = await getAgencyAccess(tx, userId, agencyId);
  if (access) return access;
  const [row] = await tx.execute<{ id: string; name: string; slug: string; branding: Record<string, unknown>; hub: boolean; role_name: string | null }>(sql`
    select a.id, a.name, a.slug, a.branding, app.comm_hub_member(a.id) as hub,
      (select r.name from public.memberships m join public.roles r on r.id = m.role_id
        where m.agency_id = a.id and m.user_id = ${userId} and m.sub_account_id is not null and m.status = 'active' and r.level = 'agency'
        order by r.rank desc, r.name limit 1) as role_name
    from public.agencies a where a.id = ${agencyId} and a.deleted_at is null`);
  if (!row?.hub) return null;
  return { agency: { id: row.id, name: row.name, slug: row.slug, branding: row.branding }, role: "staff", permissions: [], roleName: row.role_name, assigned: true };
}

export async function listSubAccounts(tx: UserTx, agencyId: string) {
  return tx
    .select({
      id: subAccounts.id,
      name: subAccounts.name,
      kind: subAccounts.kind,
      management: subAccounts.management,
      agencyAi: subAccounts.agencyAi,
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

/**
 * One page of the agency's client accounts (the agency home), by name, with how many match: `q` matches part of the
 * name. An agency with hundreds of clients gets a page at a time, not every card (and its menus) at once.
 */
export async function pageSubAccounts(tx: UserTx, agencyId: string, opts: { q?: string; limit: number; offset: number }) {
  const q = opts.q?.trim();
  const where = and(
    eq(subAccounts.agencyId, agencyId),
    isNull(subAccounts.deletedAt),
    q ? sql`${subAccounts.name} ilike ${`%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`}` : undefined,
  );
  const [rows, [count]] = await Promise.all([
    tx
      .select({
        id: subAccounts.id,
        name: subAccounts.name,
        kind: subAccounts.kind,
        management: subAccounts.management,
        onboardingLock: subAccounts.onboardingLock,
      agencyAi: subAccounts.agencyAi,
        timezone: subAccounts.timezone,
        createdAt: subAccounts.createdAt,
        billingPausedAt: subAccounts.billingPausedAt,
        billingPauseReason: subAccounts.billingPauseReason,
        billingSubscriptionId: subAccounts.billingSubscriptionId,
      })
      .from(subAccounts)
      .where(where)
      .orderBy(asc(subAccounts.name), asc(subAccounts.id))
      .limit(opts.limit)
      .offset(opts.offset),
    tx.select({ n: sql<number>`count(*)::int` }).from(subAccounts).where(where),
  ]);
  return { rows, total: count?.n ?? 0 };
}

/**
 * What the agency's client cards show besides the name: how many people sign in to each account and when something
 * last changed in it (its newest audit_log row, read through the (sub_account_id, created_at) index). As the person
 * (RLS): an account whose people or activity they can't see shows 0 people and no activity.
 */
export async function clientCardStats(tx: UserTx, subAccountIds: string[]): Promise<Map<string, { people: number; lastActivity: Date | null }>> {
  const out = new Map<string, { people: number; lastActivity: Date | null }>();
  if (!subAccountIds.length) return out;
  const ids = sql.join(
    subAccountIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const rows = await tx.execute<{ id: string; people: number; last_activity: string | null }>(sql`
    select s.id,
           (select count(*)::int from public.sub_account_members m where m.sub_account_id = s.id) as people,
           (select a.created_at from public.audit_log a where a.sub_account_id = s.id order by a.created_at desc nulls last limit 1) as last_activity
    from unnest(array[${ids}]) as s(id)`);
  for (const r of rows) out.set(r.id, { people: r.people, lastActivity: r.last_activity ? new Date(r.last_activity) : null });
  return out;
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
    billing_paused_at: string | null;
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
    /** ASR's billing paused it for a failed renewal (its client accounts are closed until it's paid). */
    billingPausedAt: r.billing_paused_at ? new Date(r.billing_paused_at) : null,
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
  return createWithSlug(tx, input, (name, slug) => sql`select app.admin_create_agency(${name}, ${slug}) as id`);
}

/** The signed-in user's own profile (name and email shown in the app). */
export async function getMyProfile(tx: UserTx, userId: string) {
  const [row] = await tx
    .select({ fullName: profiles.fullName, email: profiles.email })
    .from(profiles)
    .where(eq(profiles.id, userId));
  return row ?? null;
}
