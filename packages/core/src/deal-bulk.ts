import { opportunities, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { bulkAddTag, bulkEnroll, bulkRemoveTag } from "./contacts";
import { isPermissionDenied, UserFacingError } from "./errors";
import { DEAL_BULK_MAX } from "./opportunities";

/**
 * More bulk actions for the deals list view (docs/CONTACTS.md "Deals list view"), like GoHighLevel's opportunity bulk
 * actions: give the selected deals an owner (or clear it), add or remove a tag on the deals' contacts, and add those
 * contacts to an automation. All run as the person, so RLS decides which deals and contacts change.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function dealIds(ids: string[]): string[] {
  const unique = [...new Set(ids)].filter((id) => UUID.test(id));
  if (unique.length === 0) throw new UserFacingError("Select at least one deal.");
  if (unique.length > DEAL_BULK_MAX) throw new UserFacingError(`Select at most ${DEAL_BULK_MAX} deals at a time.`);
  return unique;
}

/**
 * Sets the owner of the selected deals (null clears it). The owner must be on the account's team (its own members or
 * agency-wide staff). Returns how many deals changed; ones that already had that owner are left alone.
 */
export async function bulkAssignDealOwner(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string },
  ids: string[],
  userId: string | null,
): Promise<number> {
  const list = dealIds(ids);
  if (userId !== null) {
    if (!UUID.test(userId)) throw new UserFacingError("Pick someone on this account's team.");
    const [ok] = await tx.execute<{ ok: boolean }>(sql`select exists (
      select 1 from public.memberships m where m.agency_id = ${scope.agencyId} and m.user_id = ${userId}::uuid and m.status = 'active'
        and (m.sub_account_id = ${scope.subAccountId} or m.sub_account_id is null)) as ok`);
    if (!ok?.ok) throw new UserFacingError("Pick someone on this account's team.");
  }
  try {
    const rows = await tx
      .update(opportunities)
      .set({ ownerUserId: userId })
      .where(
        and(
          eq(opportunities.subAccountId, scope.subAccountId),
          inArray(opportunities.id, list),
          sql`${opportunities.ownerUserId} is distinct from ${userId}::uuid`,
        ),
      )
      .returning({ id: opportunities.id });
    return rows.length;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who can edit deals can change their owner.");
    throw error;
  }
}

/** The contacts of the selected deals the person can see, each once. */
async function dealContactIds(tx: UserTx, subAccountId: string, ids: string[]): Promise<string[]> {
  const list = dealIds(ids);
  const rows = await tx
    .selectDistinct({ contactId: opportunities.contactId })
    .from(opportunities)
    .where(and(eq(opportunities.subAccountId, subAccountId), inArray(opportunities.id, list)));
  return rows.map((r) => r.contactId);
}

/**
 * Adds (or removes) a tag on the contacts of the selected deals; a contact with several of the deals counts once.
 * Returns how many contacts changed. Needs permission to edit contacts.
 */
export async function bulkTagDealContacts(tx: UserTx, subAccountId: string, ids: string[], tag: string, mode: "add" | "remove"): Promise<number> {
  const contactIds = await dealContactIds(tx, subAccountId, ids);
  if (contactIds.length === 0) return 0;
  try {
    return await (mode === "add" ? bulkAddTag : bulkRemoveTag)(tx, subAccountId, contactIds, tag);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only people who can edit contacts can change tags.");
    throw error;
  }
}

/**
 * Starts an active automation for the contacts of the selected deals (each contact once). Returns how many were added
 * and how many contacts there were; ones already in the automation are skipped.
 */
export async function bulkEnrollDealContacts(tx: UserTx, subAccountId: string, ids: string[], workflowId: string): Promise<{ added: number; contacts: number }> {
  const contactIds = await dealContactIds(tx, subAccountId, ids);
  if (contactIds.length === 0) return { added: 0, contacts: 0 };
  return { added: await bulkEnroll(tx, workflowId, contactIds), contacts: contactIds.length };
}
