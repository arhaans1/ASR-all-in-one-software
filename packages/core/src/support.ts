import { type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { guarded } from "./permissions";

/**
 * Hierarchy phase 5: support grants and "log in as". All checks run in the database
 * (app.grant_support, app.start_impersonation and friends). See docs/HIERARCHY.md.
 */

// ── Support grants ──────────────────────────────────────────────────────────────────────
export const SUPPORT_DURATIONS = [
  { hours: 2, label: "2 hours" },
  { hours: 24, label: "1 day" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "1 week" },
  { hours: 720, label: "30 days" },
] as const;

export const supportGrantInput = z.object({
  platformUserId: z.uuid("Pick someone"),
  subAccountId: z.preprocess((v) => (v === "" ? null : v), z.uuid().nullable().default(null)),
  hours: z.coerce.number().int().min(1).max(720),
  reason: z.string().trim().max(500).optional(),
});

export const grantSupport = (tx: UserTx, agencyId: string, input: z.input<typeof supportGrantInput>) => {
  const d = supportGrantInput.parse(input);
  return guarded(async () =>
    (await tx.execute<{ id: string }>(sql`select app.grant_support(${agencyId}::uuid, ${d.platformUserId}::uuid, ${d.subAccountId}::uuid, ${d.hours}::int, ${d.reason ?? null}) as id`))[0]!.id,
  );
};
export const extendSupportGrant = (tx: UserTx, grantId: string, hours: number) =>
  guarded(async () => void (await tx.execute(sql`select app.extend_support_grant(${grantId}::uuid, ${z.number().int().min(1).max(720).parse(hours)}::int)`)));
export const revokeSupportGrant = (tx: UserTx, grantId: string) => guarded(async () => void (await tx.execute(sql`select app.revoke_support_grant(${grantId}::uuid)`)));

/**
 * The agency's support grants and platform owner visits. Platform staff aren't in the agency, so profile RLS hides their
 * names from it: those come from app.list_platform_staff (the "Who" list), and a person who has left the platform team
 * shows as such.
 */
export async function listSupportGrants(tx: UserTx, agencyId: string) {
  const rows = await tx.execute<{
    id: string;
    platform_user_id: string;
    platform_user_name: string | null;
    sub_account_name: string | null;
    reason: string | null;
    granted_by_name: string | null;
    expires_at: string;
    revoked_at: string | null;
    created_at: string;
    kind: "grant" | "owner_visit";
    status: "active" | "expired" | "revoked";
  }>(sql`
    select g.id, g.kind, g.platform_user_id, coalesce(p.full_name, p.email) as platform_user_name, s.name as sub_account_name, g.reason,
      coalesce(b.full_name, b.email) as granted_by_name, g.expires_at, g.revoked_at, g.created_at,
      case when g.revoked_at is not null then 'revoked' when g.expires_at <= now() then 'expired' else 'active' end as status
    from public.support_grants g
    left join public.profiles p on p.id = g.platform_user_id
    left join public.profiles b on b.id = g.granted_by
    left join public.sub_accounts s on s.id = g.sub_account_id
    where g.agency_id = ${agencyId}::uuid order by (g.revoked_at is null and g.expires_at > now()) desc, g.created_at desc limit 100`);
  if (rows.every((r) => r.platform_user_name)) return rows;
  const staff = new Map((await listPlatformStaff(tx, agencyId).catch(() => [])).map((p) => [p.user_id, p.name]));
  return rows.map((r) => ({ ...r, platform_user_name: r.platform_user_name ?? staff.get(r.platform_user_id) ?? "A former ASR team member" }));
}
export const listPlatformStaff = (tx: UserTx, agencyId: string) =>
  guarded(() => tx.execute<{ user_id: string; name: string; email: string | null; role: string }>(sql`select * from app.list_platform_staff(${agencyId}::uuid)`));
export const mySupportGrants = (tx: UserTx) =>
  tx.execute<{ id: string; agency_id: string; agency_name: string; sub_account_id: string | null; sub_account_name: string | null; reason: string | null; expires_at: string; kind: "grant" | "owner_visit" }>(
    sql`select m.*, g.kind from app.my_support_grants() m join public.support_grants g on g.id = m.id`,
  );

// ── Platform owner visits ─────────────────────────────────────────────────────────────────
/**
 * The platform owner opens an agency (subAccountId null: the whole agency) or one client account,
 * without a grant. Each visit is logged with the owner as the actor and lasts 4 hours.
 */
export const ownerOpen = (tx: UserTx, agencyId: string, subAccountId: string | null, reason?: string) =>
  guarded(async () =>
    (await tx.execute<{ id: string }>(sql`select app.owner_open(${z.uuid().parse(agencyId)}::uuid, ${subAccountId ? z.uuid().parse(subAccountId) : null}::uuid, ${reason ?? null}) as id`))[0]!.id,
  );
export const ownerClose = (tx: UserTx, grantId: string) => guarded(async () => void (await tx.execute(sql`select app.owner_close(${z.uuid().parse(grantId)}::uuid)`)));

// ── Log in as ─────────────────────────────────────────────────────────────────────────────
export const startImpersonation = (tx: UserTx, subAccountId: string, targetUserId: string, reason?: string) =>
  guarded(async () => (await tx.execute<{ id: string }>(sql`select app.start_impersonation(${subAccountId}::uuid, ${targetUserId}::uuid, ${reason ?? null}) as id`))[0]!.id);

export type ImpersonationState = { sessionId: string; targetUserId: string; targetName: string | null; targetEmail: string | null; subAccountId: string; expiresAt: Date };

/** As the real person: the live session they're viewing through, or null (an expired one is ended). */
export async function resolveImpersonation(tx: UserTx, sessionId: string): Promise<ImpersonationState | null> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
  const [r] = await tx.execute<{ target_user_id: string; target_name: string | null; target_email: string | null; sub_account_id: string; expires_at: string }>(
    sql`select * from app.resolve_impersonation(${sessionId}::uuid)`,
  );
  return r ? { sessionId, targetUserId: r.target_user_id, targetName: r.target_name, targetEmail: r.target_email, subAccountId: r.sub_account_id, expiresAt: new Date(r.expires_at) } : null;
}
export async function endImpersonation(tx: UserTx, sessionId: string): Promise<string | null> {
  if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return null;
  const [r] = await tx.execute<{ sub: string | null }>(sql`select app.end_impersonation(${sessionId}::uuid) as sub`);
  return r?.sub ?? null;
}
