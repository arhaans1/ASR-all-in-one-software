/**
 * Google Ads connections and linked accounts (docs/GOOGLE_ADS.md "Connecting"), read and written as the signed-in
 * person (RLS). Two models, like Meta Ads:
 *
 * - **Agency** (primary): the agency connects ASR's Manager (MCC) account once and assigns its client customer accounts
 *   to client accounts (`source = 'agency'`, read through the MCC with `login-customer-id`). Only the agency's owners and
 *   roles with "Connect Google Ads and link ad accounts" (app.can_agency_google_ads).
 * - **Client** (fallback): a client account not under the MCC connects its own Google sign-in and picks its accounts
 *   (`source = 'client'`). Self-managed accounts' admins, or the agency (app.can_client_google_ads). These show on the
 *   agency's Google Ads page too.
 */
import { googleAdsAccounts, googleAdsConnections, googleAdsLinks, subAccounts, type UserTx } from "@asr/db";
import { and, asc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { decryptSecret, encryptSecret } from "./ai";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";
import { GoogleAdsClient, listGoogleAdsAccounts, listManagerClients, normalizeCustomerId, type GoogleAdsAccountInfo } from "./google-ads";
import type { GoogleAdsGrant } from "./google-ads-auth";

type Fetch = typeof fetch;

export const AGENCY_GOOGLE_ADS_DENIED = "Ask your agency owner for the Connect Google Ads permission.";
export const MANAGED_GOOGLE_ADS_DENIED = "Your agency manages your Google Ads accounts. Ask them to link one.";

export type GoogleAdsAccount = {
  id: string;
  agencyId: string;
  subAccountId: string;
  customerId: string;
  accountName: string | null;
  currency: string | null;
  timeZone: string | null;
  source: "agency" | "client";
  loginCustomerId: string | null;
  createdAt: Date;
};

const accountColumns = {
  id: googleAdsAccounts.id,
  agencyId: googleAdsAccounts.agencyId,
  subAccountId: googleAdsAccounts.subAccountId,
  customerId: googleAdsAccounts.customerId,
  accountName: googleAdsAccounts.accountName,
  currency: googleAdsAccounts.currency,
  timeZone: googleAdsAccounts.timeZone,
  source: sql<"agency" | "client">`${googleAdsAccounts.source}`,
  loginCustomerId: googleAdsAccounts.loginCustomerId,
  createdAt: googleAdsAccounts.createdAt,
};

/** A client account's linked Google Ads accounts (the module reads them). */
export async function listGoogleAdsLinkedAccounts(tx: UserTx, subAccountId: string): Promise<GoogleAdsAccount[]> {
  return tx.select(accountColumns).from(googleAdsAccounts).where(eq(googleAdsAccounts.subAccountId, subAccountId)).orderBy(asc(googleAdsAccounts.position), asc(googleAdsAccounts.createdAt));
}

/** Every client account's linked Google Ads accounts, with the client's name (the agency's Google Ads page). */
export async function listAgencyGoogleAdsLinkedAccounts(tx: UserTx, agencyId: string): Promise<(GoogleAdsAccount & { subAccountName: string })[]> {
  return tx
    .select({ ...accountColumns, subAccountName: subAccounts.name })
    .from(googleAdsAccounts)
    .innerJoin(subAccounts, eq(subAccounts.id, googleAdsAccounts.subAccountId))
    .where(eq(googleAdsAccounts.agencyId, agencyId))
    .orderBy(asc(subAccounts.name), asc(googleAdsAccounts.position), asc(googleAdsAccounts.createdAt));
}

/** One linked account by its row id or customer id (dashes allowed); null when it isn't linked. */
export function pickGoogleAdsAccount<T extends Pick<GoogleAdsAccount, "id" | "customerId">>(accounts: T[], wanted?: string | null): T | null {
  if (!wanted) return null;
  const cid = normalizeCustomerId(wanted);
  return accounts.find((a) => a.id === wanted || (cid && a.customerId === cid)) ?? null;
}

// ── Who can ────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Whether this person may change the client account's Google Ads connection (and whether the agency manages it). */
export async function clientGoogleAdsAccess(tx: UserTx, subAccountId: string): Promise<{ managed: boolean; allowed: boolean }> {
  const rows = await tx.execute<{ managed: boolean; allowed: boolean }>(
    sql`select s.management = 'managed' as managed, coalesce(app.can_client_google_ads(s.id), false) as allowed from public.sub_accounts s where s.id = ${subAccountId}`,
  );
  return { managed: rows[0]?.managed === true, allowed: rows[0]?.allowed === true };
}

export async function assertClientGoogleAds(tx: UserTx, subAccountId: string) {
  const a = await clientGoogleAdsAccess(tx, subAccountId);
  if (!a.allowed) throw new UserFacingError(a.managed ? MANAGED_GOOGLE_ADS_DENIED : "Only admins can change the Google Ads settings.");
  return a;
}

// ── The agency's connection (ASR's MCC) ─────────────────────────────────────────────────────────────────────────────

export type AgencyGoogleAdsConnection = { tokenHint: string; googleEmail: string | null; loginCustomerId: string | null; managerName: string | null; updatedAt: Date };

export async function getAgencyGoogleAdsConnection(tx: UserTx, agencyId: string): Promise<AgencyGoogleAdsConnection | null> {
  const [row] = await tx
    .select({ tokenHint: googleAdsConnections.tokenHint, googleEmail: googleAdsConnections.googleEmail, loginCustomerId: googleAdsConnections.loginCustomerId, managerName: googleAdsConnections.managerName, updatedAt: googleAdsConnections.updatedAt })
    .from(googleAdsConnections)
    .where(eq(googleAdsConnections.agencyId, agencyId));
  return row ?? null;
}

/** The agency's sign-in as a client (agency Google Ads people only: app.get_agency_google_ads_credentials). */
async function agencyClient(tx: UserTx, agencyId: string, deps: { fetch?: Fetch } = {}): Promise<{ client: GoogleAdsClient; refreshToken: string; loginCustomerId: string | null } | null> {
  const rows = await tx
    .execute<{ encrypted_refresh_token: string; login_customer_id: string | null }>(sql`select * from app.get_agency_google_ads_credentials(${agencyId}::uuid)`)
    .catch((error: unknown) => {
      if (isPermissionDenied(error)) throw new UserFacingError(AGENCY_GOOGLE_ADS_DENIED);
      throw error;
    });
  const r = rows[0];
  if (!r) return null;
  const refreshToken = decryptSecret(r.encrypted_refresh_token);
  return { client: new GoogleAdsClient(refreshToken, { fetch: deps.fetch, loginCustomerId: r.login_customer_id }), refreshToken, loginCustomerId: r.login_customer_id };
}

/**
 * Saves the agency's Google sign-in (encrypted), replacing an earlier one. Returns the manager accounts it can open; with
 * exactly one, it becomes the login-customer-id right away, else the page asks which.
 */
export async function saveAgencyGoogleAdsLogin(tx: UserTx, scope: { agencyId: string; userId: string }, grant: GoogleAdsGrant, deps: { fetch?: Fetch } = {}): Promise<GoogleAdsAccountInfo[]> {
  const { managers } = await listGoogleAdsAccounts(new GoogleAdsClient(grant.refreshToken, { fetch: deps.fetch }));
  const only = managers.length === 1 ? managers[0]! : null;
  const values = {
    encryptedRefreshToken: encryptSecret(grant.refreshToken),
    tokenHint: grant.refreshToken.slice(-4),
    googleEmail: grant.email,
    loginCustomerId: only?.customerId ?? null,
    managerName: only?.name ?? null,
    createdBy: scope.userId,
  };
  await tx
    .insert(googleAdsConnections)
    .values({ agencyId: scope.agencyId, ...values })
    .onConflictDoUpdate({ target: googleAdsConnections.agencyId, set: values })
    .catch((error: unknown) => {
      if (isPermissionDenied(error)) throw new UserFacingError(AGENCY_GOOGLE_ADS_DENIED);
      throw error;
    });
  return managers;
}

/** The manager (MCC) accounts the agency's sign-in can open, for "Which manager account?". */
export async function listAgencyGoogleAdsManagers(tx: UserTx, agencyId: string, deps: { fetch?: Fetch } = {}): Promise<GoogleAdsAccountInfo[]> {
  const a = await agencyClient(tx, agencyId, deps);
  if (!a) return [];
  return (await listGoogleAdsAccounts(a.client.withLogin(null))).managers;
}

/** Picks the manager account the agency's calls go through (must be one its sign-in opens). */
export async function setAgencyGoogleAdsManager(tx: UserTx, agencyId: string, managerId: string, deps: { fetch?: Fetch } = {}): Promise<void> {
  const id = normalizeCustomerId(managerId);
  if (!id) throw new UserFacingError("Enter the manager account's 10-digit customer id.");
  const manager = (await listAgencyGoogleAdsManagers(tx, agencyId, deps)).find((m) => m.customerId === id);
  if (!manager) throw new UserFacingError("This Google sign-in can't open that manager account.");
  const changed = await tx
    .update(googleAdsConnections)
    .set({ loginCustomerId: manager.customerId, managerName: manager.name })
    .where(eq(googleAdsConnections.agencyId, agencyId))
    .returning({ a: googleAdsConnections.agencyId });
  if (!changed.length) throw new UserFacingError(AGENCY_GOOGLE_ADS_DENIED);
  // Accounts read through another manager follow the new one.
  await tx.update(googleAdsAccounts).set({ loginCustomerId: manager.customerId }).where(and(eq(googleAdsAccounts.agencyId, agencyId), eq(googleAdsAccounts.source, "agency")));
}

/**
 * The client customer accounts under the agency's manager account, each with the client accounts it's linked to
 * (so the page shows what's assigned where). Empty until a manager account is picked.
 */
export async function listAgencyManagerClients(tx: UserTx, agencyId: string, deps: { fetch?: Fetch } = {}): Promise<GoogleAdsAccountInfo[]> {
  const a = await agencyClient(tx, agencyId, deps);
  if (!a?.loginCustomerId) return [];
  return listManagerClients(a.client, a.loginCustomerId);
}

/** Removes the agency's connection (and revokes nothing at Google: the caller does, after this commits). */
export async function disconnectAgencyGoogleAds(tx: UserTx, agencyId: string): Promise<string | null> {
  const a = await agencyClient(tx, agencyId).catch(() => null);
  const rows = await tx.delete(googleAdsConnections).where(eq(googleAdsConnections.agencyId, agencyId)).returning({ a: googleAdsConnections.agencyId });
  if (!rows.length) throw new UserFacingError(AGENCY_GOOGLE_ADS_DENIED);
  return a?.refreshToken ?? null;
}

// ── A client account's own connection ───────────────────────────────────────────────────────────────────────────────

export type ClientGoogleAdsConnection = { tokenHint: string | null; googleEmail: string | null; updatedAt: Date };

export async function getClientGoogleAdsConnection(tx: UserTx, subAccountId: string): Promise<ClientGoogleAdsConnection | null> {
  const [row] = await tx
    .select({ tokenHint: googleAdsLinks.tokenHint, googleEmail: googleAdsLinks.googleEmail, updatedAt: googleAdsLinks.updatedAt })
    .from(googleAdsLinks)
    .where(eq(googleAdsLinks.subAccountId, subAccountId));
  return row?.tokenHint ? row : null;
}

async function clientToken(tx: UserTx, subAccountId: string): Promise<string | null> {
  const rows = await tx.execute<{ encrypted_refresh_token: string }>(sql`select * from app.get_client_google_ads_credentials(${subAccountId}::uuid)`).catch((error: unknown) => {
    if (isPermissionDenied(error)) throw new UserFacingError("Only admins can change the Google Ads settings.");
    throw error;
  });
  return rows[0] ? decryptSecret(rows[0].encrypted_refresh_token) : null;
}

async function clientClient(tx: UserTx, subAccountId: string, deps: { fetch?: Fetch } = {}): Promise<GoogleAdsClient | null> {
  const token = await clientToken(tx, subAccountId);
  return token ? new GoogleAdsClient(token, { fetch: deps.fetch }) : null;
}

/**
 * Saves a client account's own Google sign-in (encrypted). Accounts linked through the client's earlier sign-in stay
 * while the new one still sees them; the others are unlinked. Returns how many accounts it sees.
 */
export async function saveClientGoogleAdsLogin(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, grant: GoogleAdsGrant, deps: { fetch?: Fetch } = {}): Promise<number> {
  const { accounts } = await listGoogleAdsAccounts(new GoogleAdsClient(grant.refreshToken, { fetch: deps.fetch }));
  const values = { encryptedRefreshToken: encryptSecret(grant.refreshToken), tokenHint: grant.refreshToken.slice(-4), googleEmail: grant.email };
  await tx
    .insert(googleAdsLinks)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, createdBy: scope.userId, ...values })
    .onConflictDoUpdate({ target: googleAdsLinks.subAccountId, set: values })
    .catch((error: unknown) => {
      if (isPermissionDenied(error)) throw new UserFacingError("Only admins can connect Google Ads for this account.");
      throw error;
    });
  const visible = accounts.map((a) => a.customerId);
  await tx
    .delete(googleAdsAccounts)
    .where(and(eq(googleAdsAccounts.subAccountId, scope.subAccountId), eq(googleAdsAccounts.source, "client"), visible.length ? notInArray(googleAdsAccounts.customerId, visible) : sql`true`));
  return accounts.length;
}

/** Removes a client account's own sign-in and unlinks the accounts read with it. Returns the refresh token to revoke. */
export async function removeClientGoogleAds(tx: UserTx, subAccountId: string): Promise<string | null> {
  await assertClientGoogleAds(tx, subAccountId);
  const token = await clientToken(tx, subAccountId).catch(() => null);
  await tx.delete(googleAdsAccounts).where(and(eq(googleAdsAccounts.subAccountId, subAccountId), eq(googleAdsAccounts.source, "client")));
  await tx.update(googleAdsLinks).set({ encryptedRefreshToken: null, tokenHint: null, googleEmail: null }).where(eq(googleAdsLinks.subAccountId, subAccountId));
  return token;
}

// ── Linking ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type LinkableGoogleAdsAccount = GoogleAdsAccountInfo & { source: "agency" | "client" };

/**
 * What a client account can link: its own sign-in's accounts and, for the agency's Google Ads people, the agency MCC's
 * client accounts (an account both can see is offered with the client's own).
 */
export async function listLinkableGoogleAdsAccounts(tx: UserTx, subAccountId: string, opts: { agency: boolean; fetch?: Fetch }): Promise<{ accounts: LinkableGoogleAdsAccount[]; errors: string[] }> {
  const errors: string[] = [];
  const out = new Map<string, LinkableGoogleAdsAccount>();
  const own = await clientClient(tx, subAccountId, opts).catch((e: Error) => (errors.push(e.message), null));
  if (own) {
    const r = await listGoogleAdsAccounts(own).catch((e: Error) => (errors.push(e.message), null));
    for (const a of r?.accounts ?? []) out.set(a.customerId, { ...a, source: "client" });
  }
  if (opts.agency) {
    const [s] = await tx.select({ agencyId: subAccounts.agencyId }).from(subAccounts).where(eq(subAccounts.id, subAccountId));
    if (s) {
      const list = await listAgencyManagerClients(tx, s.agencyId, opts).catch((e: Error) => (errors.push(e.message), []));
      for (const a of list) if (!out.has(a.customerId)) out.set(a.customerId, { ...a, source: "agency" });
    }
  }
  return { accounts: [...out.values()].sort((a, b) => a.name.localeCompare(b.name)), errors };
}

/**
 * Links a customer account to a client account with the chosen connection, only if that connection can see it (and
 * only the agency's Google Ads people link through the agency's manager account; RLS checks the same). Adds, never
 * replaces.
 */
export async function linkGoogleAdsAccount(
  tx: UserTx,
  input: { agencyId: string; subAccountId: string; customerId: string; source: "agency" | "client"; userId: string },
  deps: { fetch?: Fetch } = {},
): Promise<GoogleAdsAccount> {
  const id = normalizeCustomerId(input.customerId);
  if (!id) throw new UserFacingError("Pick a Google Ads account.");
  let info: GoogleAdsAccountInfo | undefined;
  if (input.source === "agency") {
    info = (await listAgencyManagerClients(tx, input.agencyId, deps)).find((a) => a.customerId === id);
    if (!info) throw new UserFacingError("That account isn't under the agency's Google Ads manager account.");
  } else {
    await assertClientGoogleAds(tx, input.subAccountId);
    const c = await clientClient(tx, input.subAccountId, deps);
    if (!c) throw new UserFacingError("Connect Google Ads first.");
    info = (await listGoogleAdsAccounts(c)).accounts.find((a) => a.customerId === id);
    if (!info) throw new UserFacingError("This Google sign-in can't see that account.");
  }
  const [counted] = await tx.execute<{ n: number }>(sql`select count(*)::int as n from public.google_ads_accounts where sub_account_id = ${input.subAccountId}::uuid`);
  const [row] = await tx
    .insert(googleAdsAccounts)
    .values({
      agencyId: input.agencyId,
      subAccountId: input.subAccountId,
      customerId: id,
      accountName: info.name,
      currency: info.currency && /^[A-Z]{3}$/.test(info.currency) ? info.currency : null,
      timeZone: info.timeZone,
      source: input.source,
      loginCustomerId: info.loginCustomerId,
      position: Number(counted?.n ?? 0),
      createdBy: input.userId,
    })
    .returning(accountColumns)
    .catch((error: unknown) => {
      if (isUniqueViolation(error)) throw new UserFacingError("That Google Ads account is already linked here.");
      if (isPermissionDenied(error)) throw new UserFacingError(input.source === "agency" ? AGENCY_GOOGLE_ADS_DENIED : "Only admins can link Google Ads accounts.");
      throw error;
    });
  return row!;
}

/** Unlinks one account (its stored numbers go with it). */
export async function unlinkGoogleAdsAccount(tx: UserTx, subAccountId: string, accountId: string): Promise<void> {
  const rows = await tx
    .delete(googleAdsAccounts)
    .where(and(eq(googleAdsAccounts.subAccountId, subAccountId), eq(googleAdsAccounts.id, accountId)))
    .returning({ id: googleAdsAccounts.id });
  if (!rows.length) throw new UserFacingError("You can't unlink that account.");
}

/** Which client account each customer account is linked to, for the agency page's assignment column. */
export function assignmentsByCustomer(linked: Pick<GoogleAdsAccount, "customerId" | "subAccountId">[]): Map<string, string[]> {
  const m = new Map<string, string[]>();
  for (const a of linked) m.set(a.customerId, [...(m.get(a.customerId) ?? []), a.subAccountId]);
  return m;
}

/** Unlinks the agency's MCC accounts from a set of client accounts (Assign → none). */
export async function unassignAgencyGoogleAdsAccount(tx: UserTx, agencyId: string, customerId: string, subAccountIds: string[]): Promise<number> {
  if (!subAccountIds.length) return 0;
  const rows = await tx
    .delete(googleAdsAccounts)
    .where(and(eq(googleAdsAccounts.agencyId, agencyId), eq(googleAdsAccounts.customerId, customerId), inArray(googleAdsAccounts.subAccountId, subAccountIds)))
    .returning({ id: googleAdsAccounts.id });
  return rows.length;
}
