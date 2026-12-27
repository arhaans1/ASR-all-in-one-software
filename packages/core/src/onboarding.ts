import { type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { agencyAppOrigin } from "./agency-domain";
import { UserFacingError } from "./errors";
import { guarded } from "./permissions";
import { invitePhone } from "./invite-phone";

/** "Snapshots" are called Templates in the app; the database's messages still say snapshot. */
async function templateGuarded<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await guarded(run);
  } catch (error) {
    if (error instanceof UserFacingError) throw new UserFacingError(error.message.replace(/snapshot/g, "template").replace(/Snapshot/g, "Template"));
    throw error;
  }
}
import { newInviteToken } from "./team";
import { listAgencyFunnelTypes } from "./agency-funnel-types";
import { launchProjectIfNone, setFunnelTypeIfAllowed } from "./projects";

/**
 * Hierarchy phase 4: onboarding. Manual (agency staff), from a snapshot, and after a paid checkout
 * of a product tagged with a client plan. Every path creates the client account, applies its plan,
 * loads the snapshot (given, or the plan's) and invites the owner as Account owner. All checks run
 * in the database (app.onboard_client and friends). See docs/HIERARCHY.md.
 */

// ── Templates (snapshots in the database) ──────────────────────────────────────────────────────────────────────
export const SNAPSHOT_CATEGORIES = [
  { key: "custom_fields", label: "Custom fields" },
  { key: "custom_values", label: "Custom values" },
  { key: "pipelines", label: "Pipelines and stages" },
  { key: "forms", label: "Forms" },
  { key: "pages", label: "Pages (as unpublished drafts)", needs: ["forms"] },
  { key: "workflows", label: "Automations (as drafts)", needs: ["forms", "pipelines", "custom_fields"] },
  { key: "funnels", label: "Funnels (as drafts, with their pages, forms and automations)", needs: ["pages", "forms", "workflows", "pipelines", "custom_values", "custom_fields"] },
] as const;
export type SnapshotCategory = (typeof SNAPSHOT_CATEGORIES)[number]["key"];
const categoryKeys = SNAPSHOT_CATEGORIES.map((c) => c.key) as [SnapshotCategory, ...SnapshotCategory[]];

export const snapshotInput = z.object({
  name: z.string().trim().min(1, "Name the template").max(80),
  description: z.string().trim().max(500).optional(),
  sourceSubAccountId: z.uuid("Pick a client account"),
  categories: z.array(z.enum(categoryKeys)).min(1, "Pick at least one thing to copy"),
});

export async function listSnapshots(tx: UserTx, agencyId: string) {
  return tx.execute<{
    id: string;
    name: string;
    description: string | null;
    source_name: string | null;
    /** The source account still exists, so the template can be refreshed from it. */
    source_live: boolean;
    counts: Record<string, number>;
    created_at: string;
    plans: number;
    version: number;
    refreshed_at: string | null;
    /** Client accounts with copies from this template (made or loaded from it). */
    accounts: number;
    /** The share link's token while the link is on (docs/HIERARCHY.md "Share links"). */
    share_token: string | null;
    shared_at: string | null;
    /** Imported from another agency's link: "<template> · <agency>". */
    imported_from: string | null;
  }>(sql`
    select s.id, s.name, s.description, sa.name as source_name, (sa.id is not null and sa.deleted_at is null) as source_live, s.counts, s.created_at,
      (select count(*)::int from public.plans p where p.snapshot_id = s.id) as plans, s.version, s.refreshed_at,
      (select count(distinct c.sub_account_id)::int from public.snapshot_copies c join public.sub_accounts x on x.id = c.sub_account_id and x.deleted_at is null
        where c.snapshot_id = s.id) as accounts,
      s.share_token, s.shared_at, s.imported_from
    from public.snapshots s left join public.sub_accounts sa on sa.id = s.source_sub_account_id
    where s.agency_id = ${agencyId}::uuid and s.deleted_at is null order by s.created_at desc`);
}

/**
 * Captures a template again from its source account, the same kinds of items as before, as its next version
 * (docs/HIERARCHY.md "Pushing updates"). Accounts already made from it change only when it's pushed to them.
 */
export const refreshSnapshot = (tx: UserTx, snapshotId: string) =>
  templateGuarded(async () => Number((await tx.execute<{ version: number }>(sql`select app.refresh_snapshot(${snapshotId}::uuid) as version`))[0]!.version));

/** The client accounts that have copies from a template, with the version they last got. */
export const snapshotAccounts = (tx: UserTx, snapshotId: string) =>
  tx.execute<{ sub_account_id: string; name: string; version: number; copied_at: string }>(sql`select * from app.snapshot_accounts(${snapshotId}::uuid)`);

export type PushResult = { sub_account_id: string; name: string; added?: number; updated?: number; unchanged?: number; kept?: number; live?: number; error?: string };
export const pushSnapshotInput = z.object({ subAccountIds: z.array(z.uuid()).min(1, "Pick at least one client account").max(100, "Push to up to 100 accounts at a time") });

/**
 * Pushes a template's current version into client accounts: copies nobody changed in the account are updated, new
 * items are added as drafts, and copies changed in the account, switched-on automations and published funnels are left
 * alone. Nothing is deleted. One result per account; an account that fails doesn't stop the others.
 */
export const pushSnapshot = (tx: UserTx, snapshotId: string, input: z.input<typeof pushSnapshotInput>) => {
  const d = pushSnapshotInput.parse(input);
  return templateGuarded(async () => {
    const [row] = await tx.execute<{ result: PushResult[] }>(sql`select app.push_snapshot(${snapshotId}::uuid, ${`{${d.subAccountIds.join(",")}}`}::uuid[]) as result`);
    return (row?.result ?? []).map((r) => (r.error ? { ...r, error: r.error.replace(/snapshot/g, "template") } : r));
  });
};

export const captureSnapshot = (tx: UserTx, agencyId: string, input: z.input<typeof snapshotInput>) => {
  const d = snapshotInput.parse(input);
  return templateGuarded(async () =>
    (await tx.execute<{ id: string }>(sql`select app.capture_snapshot(${agencyId}::uuid, ${d.name}, ${d.description ?? null}, ${d.sourceSubAccountId}::uuid, ${`{${d.categories.join(",")}}`}::text[]) as id`))[0]!.id,
  );
};
/**
 * Loads a template into an existing client account (Agency → Templates → "Load into an account"): copies are added as
 * drafts and nothing in the account is changed or removed (docs/HIERARCHY.md "Templates"). Returns what was copied.
 */
export const loadSnapshot = (tx: UserTx, snapshotId: string, subAccountId: string) =>
  templateGuarded(async () => (await tx.execute<{ counts: Record<string, number> }>(sql`select app.load_snapshot(${snapshotId}::uuid, ${subAccountId}::uuid) as counts`))[0]!.counts ?? {});
/**
 * Share links (docs/HIERARCHY.md "Share links"; GoHighLevel's snapshot share links). Turning a link on makes a new one
 * (an old link stops working); off stops it. Returns the token, or null when off.
 */
export const shareSnapshot = (tx: UserTx, snapshotId: string, on: boolean) =>
  templateGuarded(async () => (await tx.execute<{ token: string | null }>(sql`select app.share_snapshot(${snapshotId}::uuid, ${on}) as token`))[0]?.token ?? null);

export const SHARE_TOKEN = /^[0-9a-f]{64}$/;
export type SharedTemplate = { name: string; description: string | null; counts: Record<string, number>; agency_name: string; shared_at: string };

/** What a share link holds (name, what's in it, who shared it), or null when the link doesn't work. */
export async function sharedTemplateInfo(tx: UserTx, token: string): Promise<SharedTemplate | null> {
  if (!SHARE_TOKEN.test(token)) return null;
  const [row] = await tx.execute<SharedTemplate>(sql`select * from app.snapshot_share_info(${token})`);
  return row ?? null;
}

/**
 * Imports a copy of a shared template into the agency's Templates. Secrets are left out (webhook secrets, custom
 * webhook header values, custom values' values). Returns the new template's id.
 */
export const importSharedSnapshot = (tx: UserTx, token: string, agencyId: string) => {
  if (!SHARE_TOKEN.test(token)) throw new UserFacingError("That isn't a template share link.");
  return templateGuarded(async () => (await tx.execute<{ id: string }>(sql`select app.import_shared_snapshot(${token}, ${agencyId}::uuid) as id`))[0]!.id);
};

/** The agencies the signed-in person can import a shared template into (they manage templates there). */
export const templateImportAgencies = (tx: UserTx) =>
  tx.execute<{ id: string; name: string }>(sql`
    select a.id, a.name from public.agencies a
    where a.deleted_at is null and (app.is_platform_owner() or app.can_agency(a.id, 'snapshots.manage')) order by a.name limit 200`);

/** Takes the token out of a pasted share link (or the token itself). */
export function shareTokenFrom(raw: string): string | null {
  const m = /([0-9a-f]{64})/i.exec(raw.trim());
  return m ? m[1]!.toLowerCase() : null;
}

export const deleteSnapshot = (tx: UserTx, snapshotId: string) => templateGuarded(async () => void (await tx.execute(sql`select app.delete_snapshot(${snapshotId}::uuid)`)));
export const setPlanSnapshot = (tx: UserTx, planId: string, snapshotId: string | null) =>
  templateGuarded(async () => void (await tx.execute(sql`select app.set_plan_snapshot(${planId}::uuid, ${snapshotId}::uuid)`)));

// ── Onboarding ──────────────────────────────────────────────────────────────────────────
const optionalId = z.preprocess((v) => (v === "" ? null : v), z.uuid().nullable().default(null));
const OWNER_PHONE_REQUIRED = "Enter the owner's phone number too. They can sign in with a WhatsApp code sent to it.";
export const onboardInput = z.object({
  name: z.string().trim().min(2, "Name is too short").max(100),
  kind: z.enum(["client", "internal"]).default("client"),
  timezone: z.string().trim().min(1).max(60).default("Asia/Kolkata"),
  planId: optionalId,
  snapshotId: optionalId,
  ownerEmail: z.preprocess((v) => (v === "" ? null : v), z.string().trim().toLowerCase().pipe(z.email("Enter a valid email")).nullable().default(null)),
  /** Goes with ownerEmail: an owner is invited with both or not at all (docs/ARCHITECTURE.md "Phone numbers on invitations"). */
  ownerPhone: z.preprocess((v) => (typeof v === "string" && !v.trim() ? null : v), invitePhone(OWNER_PHONE_REQUIRED).nullable().default(null)),
  ownerName: z.string().trim().max(100).optional(),
  /** Managed by the agency (default) or self-managed by the client (docs/ONBOARDING-REVAMP.md §6). */
  management: z.enum(["managed", "self"]).default("managed"),
  /** Keep the client on the Onboarding tab until onboarding is complete (managed client accounts; docs/ONBOARDING-REVAMP.md "Onboarding lock"). */
  onboardingLock: z.enum(["open", "locked"]).default("open"),
}).superRefine((d, c) => {
  if (d.ownerEmail && !d.ownerPhone) c.addIssue({ code: "custom", path: ["ownerPhone"], message: OWNER_PHONE_REQUIRED });
  if (d.ownerPhone && !d.ownerEmail) c.addIssue({ code: "custom", path: ["ownerEmail"], message: "Enter the owner's email too: their invitation is sent there." });
});

export type OnboardResult = { status: "created" | "duplicate" | "failed"; subAccountId: string | null; invitationId: string | null; token: string | null };

/** Agency staff create a client (or internal) account and invite its owner. The token is for the invite link (shown once). */
export async function onboardClient(tx: UserTx, agencyId: string, input: z.input<typeof onboardInput>): Promise<OnboardResult> {
  const d = onboardInput.parse(input);
  const invite = d.ownerEmail ? newInviteToken() : null;
  // The new account's type, read by the sub_accounts insert trigger (0505) so a self-managed account never gets the
  // agency's fixed Library folders; cleared again afterwards (a failure rolls the whole transaction back).
  await tx.execute(sql`select set_config('app.new_account_management', ${d.management}, true)`);
  const r = await templateGuarded(async () =>
    (await tx.execute<{ r: { status: OnboardResult["status"]; sub_account_id?: string; invitation_id?: string } }>(sql`
      select app.onboard_client(${agencyId}::uuid, ${d.name}, ${d.timezone}, ${d.kind}, ${d.planId}::uuid, ${d.snapshotId}::uuid,
        ${d.ownerEmail}, ${d.ownerName ?? null}, ${invite?.hash ?? null}, ${d.ownerPhone}) as r`))[0]!.r,
  );
  await tx.execute(sql`select set_config('app.new_account_management', '', true)`);
  if (r.status === "created" && r.sub_account_id && d.onboardingLock === "locked" && d.management === "managed" && d.kind === "client") {
    await guarded(() => tx.execute(sql`select app.set_onboarding_lock(${r.sub_account_id}::uuid, 'locked')`));
  }
  return { status: r.status, subAccountId: r.sub_account_id ?? null, invitationId: r.invitation_id ?? null, token: r.invitation_id ? (invite?.token ?? null) : null };
}

/**
 * "New client account" in one step (the agency's dialog and MCP create_client_account): creates the account and invites
 * its owner (onboardClient), sets a managed client account's funnel type (the agency's first type when none is given)
 * and launches its project from it (launchProjectIfNone; docs/ONBOARDING-REVAMP.md "Project on creation"). Self-managed
 * and internal accounts get neither. The funnel type and project are skipped, not refused, when the account has no
 * Projects module or the person can't edit projects there.
 */
export async function createClientAccount(
  tx: UserTx,
  scope: { agencyId: string; userId: string },
  input: z.input<typeof onboardInput> & { funnelType?: string | null },
): Promise<OnboardResult & { funnelType: string | null; projectId: string | null }> {
  const { funnelType: pick, ...rest } = input;
  const r = await onboardClient(tx, scope.agencyId, rest);
  const managedClient = (rest.management ?? "managed") === "managed" && (rest.kind ?? "client") === "client";
  if (r.status !== "created" || !r.subAccountId || (rest.management ?? "managed") !== "managed") return { ...r, funnelType: null, projectId: null };
  const key = pick?.trim() || (managedClient ? ((await listAgencyFunnelTypes(tx, scope.agencyId)).types[0]?.key ?? null) : null);
  const funnelType = await setFunnelTypeIfAllowed(tx, r.subAccountId, key);
  const projectId = funnelType && managedClient ? await launchProjectIfNone(tx, { agencyId: scope.agencyId, subAccountId: r.subAccountId, userId: scope.userId }) : null;
  return { ...r, funnelType, projectId };
}

/**
 * What the owner's invitation email needs. `appOrigin` is the agency's own app domain once it's live (white-label),
 * so the link opens there like every other invite from the agency; null means the platform's address.
 */
function inviteResult(row: { email: string; owner_name: string | null; account_name: string; agency_name: string; app_domain: string | null }, token: string) {
  return {
    email: row.email,
    ownerName: row.owner_name,
    accountName: row.account_name,
    agencyName: row.agency_name,
    appOrigin: row.app_domain ? agencyAppOrigin({ appDomain: row.app_domain, appDomainStatus: "active" }) : null,
    token,
  };
}

/**
 * After a paid checkout (trusted, app_service): if the order created a client account, issue its
 * owner's invitation once. Returns what the invitation email needs, or null.
 */
export async function issueCheckoutInvite(tx: UserTx, orderId: string) {
  const invite = newInviteToken();
  const [row] = await tx.execute<{ email: string; owner_name: string | null; account_name: string; agency_name: string; app_domain: string | null }>(
    sql`select * from app.onboarding_issue_invite(${orderId}::uuid, ${invite.hash})`,
  );
  return row ? inviteResult(row, invite.token) : null;
}

/**
 * After a subscription that sells a client plan went live (first charge or free trial; trusted,
 * app_service): issue the new account owner's invitation once. Returns what the email needs, or null.
 */
export async function issueSubscriptionInvite(tx: UserTx, subscriptionId: string) {
  const invite = newInviteToken();
  const [row] = await tx.execute<{ email: string; owner_name: string | null; account_name: string; agency_name: string; app_domain: string | null }>(
    sql`select * from app.subscription_onboarding_invite(${subscriptionId}::uuid, ${invite.hash})`,
  );
  return row ? inviteResult(row, invite.token) : null;
}

export type OnboardingRow = {
  id: string;
  source: "manual" | "snapshot" | "checkout";
  /** attached: a client plan paid for an existing account (no new account, no invitation). */
  status: "created" | "duplicate" | "failed" | "attached";
  owner_email: string | null;
  owner_name: string | null;
  note: string | null;
  sub_account_id: string | null;
  sub_account_name: string | null;
  plan_name: string | null;
  invitation_id: string | null;
  invitation_accepted: boolean;
  created_at: string;
};

/** Recent onboardings, and the ones that need attention (duplicate or failed, not dismissed). */
export async function listOnboardings(tx: UserTx, agencyId: string) {
  const rows = await tx.execute<OnboardingRow & { resolved_at: string | null }>(sql`
    select o.id, o.source, o.status, o.owner_email, o.owner_name, o.note, o.sub_account_id, s.name as sub_account_name, p.name as plan_name,
      o.invitation_id, (i.accepted_at is not null) as invitation_accepted, o.created_at, o.resolved_at
    from public.client_onboardings o
    left join public.sub_accounts s on s.id = o.sub_account_id
    left join public.plans p on p.id = o.plan_id
    left join public.invitations i on i.id = o.invitation_id
    where o.agency_id = ${agencyId}::uuid order by o.created_at desc limit 100`);
  return {
    attention: rows.filter((r) => (r.status === "duplicate" || r.status === "failed") && !r.resolved_at),
    recent: rows.filter((r) => r.status === "created" || r.status === "attached").slice(0, 20),
  };
}
export const resolveOnboarding = (tx: UserTx, id: string) => guarded(async () => void (await tx.execute(sql`select app.resolve_onboarding(${id}::uuid)`)));

// ── Request upgrade (locked features) ─────────────────────────────────────────────────────
export const requestUpgrade = (tx: UserTx, subAccountId: string, feature: string) =>
  guarded(async () => (await tx.execute<{ id: string }>(sql`select app.request_upgrade(${subAccountId}::uuid, ${feature}) as id`))[0]!.id);

export async function listUpgradeRequests(tx: UserTx, agencyId: string) {
  return tx.execute<{ id: string; sub_account_id: string; sub_account_name: string; feature_key: string; feature_label: string; requested_by_name: string | null; created_at: string }>(sql`
    select r.id, r.sub_account_id, s.name as sub_account_name, r.feature_key, f.label as feature_label,
      coalesce(pr.full_name, pr.email) as requested_by_name, r.created_at
    from public.upgrade_requests r
    join public.sub_accounts s on s.id = r.sub_account_id
    join public.features f on f.key = r.feature_key
    left join public.profiles pr on pr.id = r.requested_by
    where r.agency_id = ${agencyId}::uuid and r.resolved_at is null and s.deleted_at is null order by r.created_at desc`);
}
export async function hasRequestedUpgrade(tx: UserTx, subAccountId: string, feature: string) {
  const [r] = await tx.execute<{ ok: boolean }>(sql`
    select exists (select 1 from public.upgrade_requests where sub_account_id = ${subAccountId}::uuid and feature_key = ${feature} and resolved_at is null) as ok`);
  return !!r?.ok;
}
export const resolveUpgradeRequest = (tx: UserTx, id: string) => guarded(async () => void (await tx.execute(sql`select app.resolve_upgrade_request(${id}::uuid)`)));
