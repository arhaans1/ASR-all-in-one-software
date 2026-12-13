import { contacts, profiles, type UserTx } from "@asr/db";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";

/**
 * "Remove member" and "Block from rejoining" (docs/COURSES.md "Remove a member"). One confirm takes the contact out of
 * every course and every community and group in their account, whatever gave the access; with `block` nothing gives
 * it back (a purchase, an automation, a bundle, a join request, the team) until someone unblocks them. Nothing is
 * refunded and the team's own access is never touched. Runs as the signed-in person: `app.remove_member` checks they
 * have "Edit courses and give access" and "Moderate the community" here.
 */
export type RemovedMember = { courses: number; communities: number; blocked: boolean };

const NEEDS = 'Removing and blocking members needs "Edit courses and give access" and "Moderate the community" in this account.';

function dbMessage(error: unknown): string {
  const e = error as { message?: string; cause?: { message?: string } } | null;
  return String(e?.cause?.message ?? e?.message ?? "");
}

export async function removeMember(tx: UserTx, contactId: string, opts: { block: boolean }): Promise<RemovedMember> {
  const id = z.uuid("Pick a contact").parse(contactId);
  try {
    const [row] = (await tx.execute<{ r: RemovedMember }>(sql`select app.remove_member(${id}, ${opts.block}) as r`)) as unknown as { r: RemovedMember }[];
    return row!.r;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(NEEDS);
    if (hasPgCode(error, "22023")) throw new UserFacingError(dbMessage(error) || "This person can't be blocked.");
    throw error;
  }
}

export async function unblockMember(tx: UserTx, contactId: string): Promise<boolean> {
  const id = z.uuid("Pick a contact").parse(contactId);
  try {
    const [row] = (await tx.execute<{ r: boolean }>(sql`select app.unblock_member(${id}) as r`)) as unknown as { r: boolean }[];
    return row?.r === true;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError(NEEDS);
    throw error;
  }
}

export type BlockedMember = { contactId: string; name: string; email: string | null; blockedAt: Date; blockedBy: string | null };

/** Who is blocked in this account, newest first (contacts RLS applies). */
export async function listBlockedMembers(tx: UserTx, subAccountId: string): Promise<BlockedMember[]> {
  const rows = await tx
    .select({
      contactId: contacts.id,
      name: sql<string>`coalesce(nullif(trim(concat_ws(' ', ${contacts.firstName}, ${contacts.lastName})), ''), ${contacts.email}, 'Contact')`,
      email: contacts.email,
      blockedAt: contacts.portalBlockedAt,
      blockedBy: profiles.fullName,
    })
    .from(contacts)
    .leftJoin(profiles, eq(profiles.id, contacts.portalBlockedBy))
    .where(and(eq(contacts.subAccountId, subAccountId), isNotNull(contacts.portalBlockedAt)))
    .orderBy(desc(contacts.portalBlockedAt))
    .limit(500);
  return rows.map((r) => ({ ...r, blockedAt: r.blockedAt! }));
}

/** When this contact was blocked, or null (contacts RLS applies). */
export async function memberBlockedAt(tx: UserTx, contactId: string): Promise<Date | null> {
  const [row] = await tx.select({ at: contacts.portalBlockedAt }).from(contacts).where(eq(contacts.id, contactId));
  return row?.at ?? null;
}

/** "Removed from 2 courses and 1 community. Blocked from rejoining." */
export function removedMemberMessage(r: RemovedMember): string {
  const parts = [`${r.courses} ${r.courses === 1 ? "course" : "courses"}`, `${r.communities} ${r.communities === 1 ? "community" : "communities"}`];
  return `Removed from ${parts.join(" and ")}.${r.blocked ? " Blocked from rejoining." : ""} Nothing was refunded.`;
}

/** Whether the signed-in person can remove and block members here (both permissions app.remove_member asks for). */
export async function canRemoveMembers(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [row] = (await tx.execute<{ ok: boolean }>(
    sql`select (app.can(${subAccountId}, 'courses.edit') and app.can(${subAccountId}, 'community.moderate')) as ok`,
  )) as unknown as { ok: boolean }[];
  return row?.ok === true;
}
