/**
 * Server only. Several Meta ad accounts per client account (docs/META_ADS.md "Several ad accounts"): each linked ad
 * account has its own result settings and ad identity, and is read with the agency's connection ('agency') or the
 * client's own Meta connection ('client', the token kept on meta_ad_links). RLS applies to every query.
 */
import { metaAdAccounts, type UserTx } from "@asr/db";
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { decryptSecret } from "./ai";
import { isPermissionDenied, UserFacingError } from "./errors";
import { listAdAccounts, MetaClient, metaClientFor, normalizeAccountId, parseResultEvents, type AdAccountSummary, type AdsConfig } from "./meta-ads";

type Fetch = typeof fetch;
export type MetaAccountSource = "agency" | "client";

const accountColumns = {
  id: metaAdAccounts.id,
  agencyId: metaAdAccounts.agencyId,
  subAccountId: metaAdAccounts.subAccountId,
  adAccountId: metaAdAccounts.adAccountId,
  accountName: metaAdAccounts.accountName,
  currency: metaAdAccounts.currency,
  source: metaAdAccounts.source,
  resultType: metaAdAccounts.resultType,
  resultEvents: metaAdAccounts.resultEvents,
  campaignFilter: metaAdAccounts.campaignFilter,
  pageId: metaAdAccounts.pageId,
  pageName: metaAdAccounts.pageName,
  instagramUserId: metaAdAccounts.instagramUserId,
  instagramUsername: metaAdAccounts.instagramUsername,
  position: metaAdAccounts.position,
  updatedAt: metaAdAccounts.updatedAt,
};
export type MetaAdAccount = {
  id: string;
  agencyId: string;
  subAccountId: string;
  adAccountId: string;
  accountName: string | null;
  currency: string | null;
  source: string;
  resultType: string;
  resultEvents: string[];
  campaignFilter: string | null;
  pageId: string | null;
  pageName: string | null;
  instagramUserId: string | null;
  instagramUsername: string | null;
  position: number;
  updatedAt: Date;
};

const denied = (message: string) => (error: unknown) => {
  if (isPermissionDenied(error)) throw new UserFacingError(message);
  throw error;
};

/** A client account's linked ad accounts, in the order they were linked. */
export async function listMetaAdAccounts(tx: UserTx, subAccountId: string): Promise<MetaAdAccount[]> {
  return tx.select(accountColumns).from(metaAdAccounts).where(eq(metaAdAccounts.subAccountId, subAccountId)).orderBy(asc(metaAdAccounts.position), asc(metaAdAccounts.createdAt));
}

/** Every client account's linked ad accounts (the agency's Meta Ads page). */
export async function listAgencyMetaAdAccounts(tx: UserTx, agencyId: string): Promise<MetaAdAccount[]> {
  return tx.select(accountColumns).from(metaAdAccounts).where(eq(metaAdAccounts.agencyId, agencyId)).orderBy(asc(metaAdAccounts.position), asc(metaAdAccounts.createdAt));
}

/**
 * One of the linked accounts, by its Meta id (act_…, or just the digits) or our row id; the first linked one when
 * none is asked for. Null when nothing matches (or nothing is linked).
 */
export function pickMetaAdAccount<T extends Pick<MetaAdAccount, "id" | "adAccountId">>(accounts: T[], wanted?: string | null): T | null {
  if (!wanted) return accounts[0] ?? null;
  const act = normalizeAccountId(wanted);
  return accounts.find((a) => a.id === wanted || (act && a.adAccountId === act)) ?? null;
}

/** Like pickMetaAdAccount, but says what's wrong (for actions and MCP tools). */
export function requireMetaAdAccount<T extends Pick<MetaAdAccount, "id" | "adAccountId" | "accountName">>(accounts: T[], wanted?: string | null): T {
  if (!accounts.length) throw new UserFacingError("No Meta ad account is linked to this client account yet (Meta Ads → Settings).");
  const a = pickMetaAdAccount(accounts, wanted);
  if (!a) throw new UserFacingError(`That ad account isn't linked to this client account. Linked: ${accounts.map((x) => `${x.accountName ?? x.adAccountId} (${x.adAccountId})`).join(", ")}.`);
  return a;
}

export function configFromAccount(a: Pick<MetaAdAccount, "adAccountId" | "resultType" | "resultEvents" | "campaignFilter">): AdsConfig {
  return {
    accountId: a.adAccountId,
    mode: (["purchase", "schedule", "auto"] as const).find((m) => m === a.resultType) ?? "auto",
    ...parseResultEvents(a.resultEvents),
    campaignFilter: a.campaignFilter?.trim() || null,
  };
}

export const metaAdAccountInput = z.object({
  adAccountId: z.string().transform((v, ctx) => normalizeAccountId(v) ?? (ctx.addIssue({ code: "custom", message: "Pick an ad account" }), z.NEVER)),
  accountName: z.string().trim().max(200).default(""),
  currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).nullable().default(null),
  source: z.enum(["agency", "client"]),
});

/** Links one more ad account (or refreshes its name and connection if it's already linked). Returns its row id. */
export async function addMetaAdAccount(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: z.input<typeof metaAdAccountInput>): Promise<string> {
  const v = metaAdAccountInput.parse(input);
  const values = { accountName: v.accountName || null, currency: v.currency, source: v.source };
  const [row] = await tx
    .insert(metaAdAccounts)
    .values({
      agencyId: scope.agencyId,
      subAccountId: scope.subAccountId,
      adAccountId: v.adAccountId,
      createdBy: scope.userId,
      position: sql`(select coalesce(max(position), -1) + 1 from public.meta_ad_accounts where sub_account_id = ${scope.subAccountId})`,
      ...values,
    })
    .onConflictDoUpdate({ target: [metaAdAccounts.subAccountId, metaAdAccounts.adAccountId], set: values })
    .returning({ id: metaAdAccounts.id })
    .catch(denied("Only admins can link an ad account."));
  return row!.id;
}

export const metaAccountSettingsInput = z.object({
  resultType: z.enum(["purchase", "schedule", "auto"]),
  resultEvents: z.array(z.string().regex(/^(standard|cc:\d{1,30})$/)).max(30),
  campaignFilter: z.string().trim().max(200),
});

/** What counts as a result for one linked ad account, and its optional campaign name filter. */
export async function updateMetaAdAccountSettings(tx: UserTx, subAccountId: string, id: string, input: z.input<typeof metaAccountSettingsInput>) {
  const v = metaAccountSettingsInput.parse(input);
  const rows = await tx
    .update(metaAdAccounts)
    .set({ resultType: v.resultType, resultEvents: v.resultEvents, campaignFilter: v.campaignFilter || null })
    .where(and(eq(metaAdAccounts.subAccountId, subAccountId), eq(metaAdAccounts.id, id)))
    .returning({ id: metaAdAccounts.id })
    .catch(denied("Only admins can change the Meta Ads settings."));
  if (!rows.length) throw new UserFacingError("That ad account isn't linked here (or you can't change it).");
}

/** Unlinks one ad account (its launch records stay). */
export async function removeMetaAdAccount(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .delete(metaAdAccounts)
    .where(and(eq(metaAdAccounts.subAccountId, subAccountId), eq(metaAdAccounts.id, id)))
    .returning({ id: metaAdAccounts.id })
    .catch(denied("Only admins can unlink an ad account."));
  if (!rows.length) throw new UserFacingError("That ad account isn't linked here (or you can't unlink it).");
}

/** A Meta client for one linked ad account: the connection it was linked with (the client's own, or the agency's). */
export async function metaAccountClient(tx: UserTx, subAccountId: string, source: string, fetchImpl: Fetch = fetch): Promise<MetaClient | null> {
  const rows = await tx.execute<{ encrypted_token: string; encrypted_app_secret: string | null; token_source: string | null }>(
    sql`select * from app.get_meta_account_credentials(${subAccountId}::uuid, ${source})`,
  );
  const row = rows[0];
  if (!row) return null;
  // A token from our own Facebook Login is proven with our app's secret (needed when the app requires it).
  const appSecret = row.token_source === "facebook_login" ? process.env.SOCIAL_META_APP_SECRET || process.env.META_APP_SECRET || null : row.encrypted_app_secret ? decryptSecret(row.encrypted_app_secret) : null;
  return new MetaClient(decryptSecret(row.encrypted_token), appSecret, fetchImpl);
}

/** The Meta client for an ad account id (a launch's): its linked connection, else the account's default one. */
export async function metaClientForAdAccount(tx: UserTx, subAccountId: string, adAccountId: string, fetchImpl: Fetch = fetch): Promise<MetaClient | null> {
  const [row] = await tx.select({ source: metaAdAccounts.source }).from(metaAdAccounts).where(and(eq(metaAdAccounts.subAccountId, subAccountId), eq(metaAdAccounts.adAccountId, adAccountId)));
  return row ? metaAccountClient(tx, subAccountId, row.source, fetchImpl) : metaClientFor(tx, subAccountId, fetchImpl);
}

export type PickableAdAccount = AdAccountSummary & { source: MetaAccountSource };

/**
 * Ad accounts that can be linked: the client's own connection's, and (for agency members) the agency's; each with
 * the connection it would be read with. An account both can see is offered with the client's own connection.
 */
export async function pickableMetaAdAccounts(clients: { client: MetaClient | null; agency: MetaClient | null }, fresh = false): Promise<PickableAdAccount[]> {
  const [own, agency] = await Promise.all([clients.client ? listAdAccounts(clients.client, fresh) : [], clients.agency ? listAdAccounts(clients.agency, fresh) : []]);
  const ownIds = new Set(own.map((a) => a.id));
  return [...own.map((a) => ({ ...a, source: "client" as const })), ...agency.filter((a) => !ownIds.has(a.id)).map((a) => ({ ...a, source: "agency" as const }))];
}

/** Names and currencies of linked accounts brought up to date from what Meta shows (an admin's session; RLS). */
export async function syncMetaAdAccountNames(tx: UserTx, subAccountId: string, linked: MetaAdAccount[], seen: AdAccountSummary[]) {
  for (const a of linked) {
    const s = seen.find((x) => x.id === a.adAccountId);
    if (s && (s.name.slice(0, 200) !== a.accountName || s.currency.toUpperCase() !== a.currency)) {
      await tx
        .update(metaAdAccounts)
        .set({ accountName: s.name.slice(0, 200), currency: /^[A-Za-z]{3}$/.test(s.currency) ? s.currency.toUpperCase() : null })
        .where(and(eq(metaAdAccounts.subAccountId, subAccountId), eq(metaAdAccounts.id, a.id)));
    }
  }
}

/**
 * Links an ad account only if the connection it will be read with can see it (so nobody links an account their
 * connection has no access to). The name and currency come from Meta. Returns the row id.
 */
export async function linkVisibleMetaAdAccount(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: { adAccountId: string; source: MetaAccountSource },
  client: MetaClient | null,
): Promise<string> {
  const act = normalizeAccountId(input.adAccountId);
  if (!act) throw new UserFacingError("Pick an ad account.");
  if (!client) throw new UserFacingError(input.source === "client" ? "Connect this account's own Meta first." : "Your agency hasn't connected Meta yet.");
  const seen = (await listAdAccounts(client)).find((a) => a.id === act) ?? (await listAdAccounts(client, true)).find((a) => a.id === act);
  if (!seen) throw new UserFacingError("That connection can't see this ad account. Assign it to the token in Meta Business Settings, then refresh.");
  return addMetaAdAccount(tx, scope, { adAccountId: act, accountName: seen.name.slice(0, 200), currency: /^[A-Za-z]{3}$/.test(seen.currency) ? seen.currency : null, source: input.source });
}
