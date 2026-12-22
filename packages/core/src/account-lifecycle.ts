import { memberships, subAccounts, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { guarded } from "./permissions";
import { r2Client, r2Config, type R2Client } from "./r2";
import { assertWithinLimit } from "./plans";

/**
 * Editing and deleting agencies and client accounts (docs/HIERARCHY.md "Deleting an agency or client account").
 * Deleting archives: the place is hidden, nobody can sign in to it and nothing more is sent from it. It can be
 * restored for {@link RESTORE_DAYS} days; then the jobs tick purges it for good, with everything in it.
 */
export const RESTORE_DAYS = 7;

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

/** Platform admin: bring an archived agency back (within 7 days). */
export async function restoreAgency(tx: UserTx, agencyId: string) {
  await guarded(() => tx.execute(sql`select app.restore_agency(${agencyId}::uuid)`));
}

export const SUB_ACCOUNT_KINDS = { client: "Client business", internal: "Our own workspace" } as const;

export const subAccountEditInput = z.object({
  name: z.string().trim().min(2, "The name is too short").max(100),
  timezone: z.string().trim().min(1, "Pick a time zone").max(64),
  /** Only agency staff who can edit client accounts (sub_accounts.edit, or the agency's owners) may change it; leave empty to keep it. */
  kind: z.enum(["client", "internal"]).optional(),
  /** Managed by the agency or self-managed by the client (sub_accounts.edit); leave empty to keep it. */
  management: z.enum(["managed", "self"]).optional(),
  /** Lock the app until onboarding is complete, or open it (docs/ONBOARDING-REVAMP.md "Onboarding lock"); leave empty to keep it. */
  onboardingLock: z.enum(["open", "locked"]).optional(),
});

/**
 * A client account's name and time zone (the agency's "Edit client accounts", sub_accounts.edit, or the account's own
 * settings.edit), whether it's a client or the agency's own, who manages it (both sub_accounts.edit; the agency's owners
 * always) and the onboarding lock (app.set_onboarding_lock). Archive and restore stay sub_accounts.delete.
 */
export async function updateSubAccount(tx: UserTx, subAccountId: string, input: z.input<typeof subAccountEditInput>) {
  const d = subAccountEditInput.parse(input);
  await guarded(() => tx.execute(sql`select app.update_sub_account(${subAccountId}::uuid, ${d.name}, ${d.timezone}, ${d.kind ?? null})`));
  if (d.management) await setSubAccountManagement(tx, subAccountId, d.management);
  // A self-managed (or internal) account is never locked: only an explicit lock there is refused.
  if (d.onboardingLock && !(d.onboardingLock === "locked" && (d.management === "self" || d.kind === "internal"))) {
    await guarded(() => tx.execute(sql`select app.set_onboarding_lock(${subAccountId}::uuid, ${d.onboardingLock})`));
  }
}

/** Settings → Account: the business's phone and address, for {{location.phone}} / {{location.address}} (docs/CUSTOM-VALUES.md). */
export const accountBusinessInput = z.object({
  phone: z.string().trim().max(40, "Keep the business phone under 40 characters").default(""),
  address: z.string().trim().max(500, "Keep the business address under 500 characters").default(""),
});
export type AccountBusiness = { phone: string | null; address: string | null };

/** The account's business phone and address (anyone who can open the account reads its row; RLS). */
export async function getAccountBusiness(tx: UserTx, subAccountId: string): Promise<AccountBusiness> {
  const [row] = await tx.select({ phone: subAccounts.businessPhone, address: subAccounts.businessAddress }).from(subAccounts).where(eq(subAccounts.id, subAccountId));
  return { phone: row?.phone ?? null, address: row?.address ?? null };
}

/** settings.edit: set (or clear, with "") the business phone and address. */
export async function setAccountBusiness(tx: UserTx, subAccountId: string, input: z.input<typeof accountBusinessInput>): Promise<AccountBusiness> {
  const d = accountBusinessInput.parse(input);
  await guarded(() => tx.execute(sql`select app.set_sub_account_business(${subAccountId}::uuid, ${d.phone}, ${d.address})`));
  return { phone: d.phone || null, address: d.address || null };
}

/**
 * Managed by the agency or self-managed by the client (docs/ONBOARDING-REVAMP.md §6; sub_accounts.edit). To
 * self-managed, the agency's fixed Library folders become ordinary folders; back to managed, the template is applied again.
 */
export async function setSubAccountManagement(tx: UserTx, subAccountId: string, management: "managed" | "self") {
  await guarded(() => tx.execute(sql`select app.set_sub_account_management(${subAccountId}::uuid, ${management})`));
}

/** sub_accounts.delete: archive a client account. `confirm` must be its name, exactly. */
export async function archiveSubAccount(tx: UserTx, subAccountId: string, confirm: string) {
  await guarded(() => tx.execute(sql`select app.archive_sub_account(${subAccountId}::uuid, ${confirm})`));
}

/** sub_accounts.delete: bring an archived client account back (within 7 days, and within the agency's plan). */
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

/** Jobs tick (withService): hard-delete what was archived 7 days ago, a few at a time. */
export async function purgeArchived(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>): Promise<number> {
  return run(async (tx) => Number((await tx.execute<{ n: number }>(sql`select app.purge_archived() as n`))[0]?.n ?? 0));
}

export type StorageRemover = (bucket: string, paths: string[]) => Promise<void>;

/** Deletes files with the server key (Storage API). Only for purging files of places that no longer exist. */
export function storageRemover(env: Record<string, string | undefined> = process.env, f: typeof fetch = fetch): StorageRemover | null {
  const base = (env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "");
  const key = env.SUPABASE_SECRET_KEY ?? "";
  if (!base || !key) return null;
  return async (bucket, paths) => {
    const res = await f(`${base}/storage/v1/object/${encodeURIComponent(bucket)}`, {
      method: "DELETE",
      headers: { apikey: key, authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({ prefixes: paths }),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`Storage delete failed (${res.status})`);
  };
}

/**
 * Jobs tick (withService), after purgeArchived: deletes Storage files of client accounts and agencies that no longer
 * exist (app.orphan_storage_files), up to `limit` per run, so nothing is kept beyond 7 days after deletion.
 */
export async function purgeOrphanFiles(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, remove: StorageRemover | null = storageRemover(), limit = 1000): Promise<number> {
  if (!remove) return 0;
  const rows = await run((tx) => tx.execute<{ bucket_id: string; name: string }>(sql`select * from app.orphan_storage_files(${limit}::int)`));
  const byBucket = new Map<string, string[]>();
  for (const r of rows) byBucket.set(r.bucket_id, [...(byBucket.get(r.bucket_id) ?? []), r.name]);
  let n = 0;
  for (const [bucket, paths] of byBucket) {
    for (let i = 0; i < paths.length; i += 100) {
      const chunk = paths.slice(i, i + 100);
      await remove(bucket, chunk);
      n += chunk.length;
    }
  }
  return n;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The same for Cloudflare R2 (docs/R2.md), when it's set up: lists both buckets' top folders, asks the database which
 * are no longer a client account or agency (app.orphan_place_ids), and removes up to `limit` of their files older than
 * an hour. Returns how many it removed.
 */
export async function purgeOrphanR2Files(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, r2: R2Client | null = r2FromEnv(), limit = 1000): Promise<number> {
  if (!r2) return 0;
  let n = 0;
  const hourAgo = Date.now() - 3600_000;
  for (const kind of ["media", "library"] as const) {
    const ids: string[] = [];
    let next: string | null = null;
    do {
      const page = await r2.list(kind, { delimiter: "/", next });
      ids.push(...page.prefixes.map((p) => p.replace(/\/$/, "")).filter((p) => UUID_RE.test(p)));
      next = page.next;
    } while (next && ids.length < 20_000);
    if (!ids.length) continue;
    const gone = await run((tx) => tx.execute<{ id: string }>(sql`select app.orphan_place_ids(${`{${ids.join(",")}}`}::uuid[]) as id`));
    for (const { id } of gone) {
      const page = await r2.list(kind, { prefix: `${id}/`, max: Math.min(1000, limit - n) });
      const keys = page.files.filter((f) => !f.modified || Date.parse(f.modified) < hourAgo).map((f) => f.key);
      await r2.remove(kind, keys);
      n += keys.length;
      if (n >= limit) return n;
    }
  }
  return n;
}

/**
 * Contact files' R2 objects whose row is gone (deleted, or gone with their contact): a trigger lists them in storage_trash,
 * and the jobs tick removes them here. Returns how many it removed.
 */
export async function emptyStorageTrash(run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>, r2: R2Client | null = r2FromEnv(), limit = 200): Promise<number> {
  if (!r2) return 0;
  const paths = (await run((tx) => tx.execute<{ path: string }>(sql`select t as path from app.storage_trash_due(${limit}) t`))).map((r) => r.path);
  if (!paths.length) return 0;
  // Pictures and videos of a Drive import are under "<account>/other/" in the public bucket; everything else is private.
  const isPublic = (p: string) => p.split("/")[1] === "other";
  await r2.remove("media", paths.filter(isPublic));
  await r2.remove("library", paths.filter((p) => !isPublic(p)));
  await run((tx) => tx.execute(sql`select app.storage_trash_done(array(select jsonb_array_elements_text(${JSON.stringify(paths)}::jsonb)))`));
  return paths.length;
}

function r2FromEnv(): R2Client | null {
  const cfg = r2Config();
  return cfg ? r2Client(cfg) : null;
}

/** Whether the signed-in person's access was closed because its agency or client account was deleted. */
export async function hasArchivedAccess(tx: UserTx, userId: string): Promise<boolean> {
  const rows = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.userId, userId), eq(memberships.status, "archived"))).limit(1);
  return rows.length > 0;
}
