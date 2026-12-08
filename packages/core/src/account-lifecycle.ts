import { memberships, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { guarded } from "./permissions";
import { assertWithinLimit } from "./plans";

/**
 * Editing and deleting agencies and client accounts (docs/HIERARCHY.md "Deleting an agency or client account").
 * Deleting archives: the place is hidden, nobody can sign in to it and nothing more is sent from it. It can be
 * restored for {@link RESTORE_DAYS} days; then the jobs tick purges it for good, with everything in it.
 */
export const RESTORE_DAYS = 30;

export const agencyEditInput = z.object({
  name: z.string().trim().min(2, "The agency name is too short").max(100),
  logoUrl: z.union([z.literal(""), z.url({ protocol: /^https$/, message: "The logo must be an https:// link" })]).default(""),
  primaryColor: z.union([z.literal(""), z.string().regex(/^#[0-9a-fA-F]{6}$/, "The brand colour must look like #2563eb")]).default(""),
});

/** Platform admin: an agency's name and branding (logo, colour). Its URL name never changes. */
export async function updateAgency(tx: UserTx, agencyId: string, input: z.input<typeof agencyEditInput>) {
  const d = agencyEditInput.parse(input);
  await guarded(() => tx.execute(sql`select app.update_agency(${agencyId}::uuid, ${d.name}, ${d.logoUrl}, ${d.primaryColor})`));
}

/** Platform admin: archive an agency. `confirm` must be its name, exactly. */
export async function archiveAgency(tx: UserTx, agencyId: string, confirm: string) {
  await guarded(() => tx.execute(sql`select app.archive_agency(${agencyId}::uuid, ${confirm})`));
}

/** Platform admin: bring an archived agency back (within 30 days). */
export async function restoreAgency(tx: UserTx, agencyId: string) {
  await guarded(() => tx.execute(sql`select app.restore_agency(${agencyId}::uuid)`));
}

export const SUB_ACCOUNT_KINDS = { client: "Client business", internal: "Our own workspace" } as const;

export const subAccountEditInput = z.object({
  name: z.string().trim().min(2, "The name is too short").max(100),
  timezone: z.string().trim().min(1, "Pick a time zone").max(64),
  /** Only agency staff who can create client accounts may change it; leave empty to keep it. */
  kind: z.enum(["client", "internal"]).optional(),
  /** Managed by the agency or self-managed by the client (sub_accounts.create); leave empty to keep it. */
  management: z.enum(["managed", "self"]).optional(),
});

/**
 * A client account's name and time zone (settings.edit), whether it's a client or the agency's own, and who manages it
 * (both sub_accounts.create).
 */
export async function updateSubAccount(tx: UserTx, subAccountId: string, input: z.input<typeof subAccountEditInput>) {
  const d = subAccountEditInput.parse(input);
  await guarded(() => tx.execute(sql`select app.update_sub_account(${subAccountId}::uuid, ${d.name}, ${d.timezone}, ${d.kind ?? null})`));
  if (d.management) await setSubAccountManagement(tx, subAccountId, d.management);
}

/**
 * Managed by the agency or self-managed by the client (docs/ONBOARDING-REVAMP.md §6; sub_accounts.create). To
 * self-managed, the agency's fixed Library folders become ordinary folders; back to managed, the template is applied again.
 */
export async function setSubAccountManagement(tx: UserTx, subAccountId: string, management: "managed" | "self") {
  await guarded(() => tx.execute(sql`select app.set_sub_account_management(${subAccountId}::uuid, ${management})`));
}

/** sub_accounts.delete: archive a client account. `confirm` must be its name, exactly. */
export async function archiveSubAccount(tx: UserTx, subAccountId: string, confirm: string) {
  await guarded(() => tx.execute(sql`select app.archive_sub_account(${subAccountId}::uuid, ${confirm})`));
}

/** sub_accounts.delete: bring an archived client account back (within 30 days, and within the agency's plan). */
export async function restoreSubAccount(tx: UserTx, agencyId: string, subAccountId: string) {
  await assertWithinLimit(tx, agencyId, "subAccounts");
  await guarded(() => tx.execute(sql`select app.restore_sub_account(${subAccountId}::uuid)`));
}

export type ArchivedSubAccount = { id: string; name: string; kind: "client" | "internal"; deletedAt: Date; purgeAt: Date };

/** The agency's archived client accounts (for people who can delete and restore them). */
export async function listArchivedSubAccounts(tx: UserTx, agencyId: string): Promise<ArchivedSubAccount[]> {
  const rows = await tx.execute<{ id: string; name: string; kind: "client" | "internal"; deleted_at: string; purge_at: string }>(
    sql`select * from app.archived_sub_accounts(${agencyId}::uuid)`,
  );
  return rows.map((r) => ({ id: r.id, name: r.name, kind: r.kind, deletedAt: new Date(r.deleted_at), purgeAt: new Date(r.purge_at) }));
}

/** Jobs tick (withService): hard-delete what was archived more than 30 days ago, a few at a time. */
export async function purgeArchived(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>): Promise<number> {
  return run(async (tx) => Number((await tx.execute<{ n: number }>(sql`select app.purge_archived() as n`))[0]?.n ?? 0));
}

/** Whether the signed-in person's access was closed because its agency or client account was deleted. */
export async function hasArchivedAccess(tx: UserTx, userId: string): Promise<boolean> {
  const rows = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.status, "archived"))).limit(1);
  return rows.length > 0;
}
