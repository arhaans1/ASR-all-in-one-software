/**
 * WhatsApp (QR) groups (docs/CONVERSATIONS.md "WhatsApp groups"): the groups a linked number is in can be turned on
 * as contacts. A group contact has no phone or email; messages to it go only from the number in the group, and what
 * members write comes into its conversation and can start "WhatsApp group message" automations.
 */
import { contacts, messagingChannels, type UserTx } from "@asr/db";
import { and, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { workerClient } from "./whatsapp-qr";

type Scope = { agencyId: string; subAccountId: string; userId: string };

/** A group's id on WhatsApp: "120363012345678901@g.us" (older groups: "<creator>-<time>@g.us"). */
export const WA_GROUP_JID = /^[0-9]+(-[0-9]+)?@g\.us$/;
export const isWaGroupJid = (v: unknown): v is string => typeof v === "string" && WA_GROUP_JID.test(v);

/** The tag every group contact gets (for workflows and filters). */
export const WA_GROUP_TAG = "wa group";
/** Groups turned on per number (a group is one contact; sending to many groups quickly is what gets numbers banned). */
export const WA_GROUPS_PER_NUMBER = 50;

export type WhatsAppGroup = {
  jid: string;
  name: string;
  size: number;
  /** The group's contact, when it was turned on before (for this number or another). */
  contactId: string | null;
  /** On for this number. */
  on: boolean;
  /** On for another of the account's numbers (turning it on here moves it). */
  onOtherNumber: boolean;
};

/** The number, when the person may manage its groups: its owner, or an admin of the account. */
async function manageableNumber(tx: UserTx, scope: Scope, channelId: string) {
  const [ch] = await tx
    .select({ id: messagingChannels.id, ownerUserId: messagingChannels.ownerUserId, status: sql<string | null>`${messagingChannels.settings} ->> 'status'` })
    .from(messagingChannels)
    .where(and(eq(messagingChannels.subAccountId, scope.subAccountId), eq(messagingChannels.kind, "whatsapp_qr"), eq(messagingChannels.id, channelId)));
  if (!ch) throw new UserFacingError("That WhatsApp number isn't on this account.");
  if (ch.ownerUserId !== scope.userId) {
    const [perm] = await tx.execute<{ ok: boolean }>(sql`select app.can_manage_sub_account(${scope.subAccountId}::uuid) as ok`);
    if (!perm?.ok) throw new UserFacingError("Only the number's owner or an admin can choose its groups.");
  }
  return ch;
}

/** The number's groups from WhatsApp ("Sync"), with which are on. */
export async function listWhatsAppGroups(tx: UserTx, scope: Scope, channelId: string, deps: { fetch?: typeof fetch } = {}): Promise<WhatsAppGroup[]> {
  const ch = await manageableNumber(tx, scope, channelId);
  if (ch.status !== "connected") throw new UserFacingError("Link this number first (scan its QR code), then sync its groups.");
  const { groups } = await workerClient(deps.fetch).groups(channelId);
  const found = (Array.isArray(groups) ? groups : []).filter((g) => isWaGroupJid(g?.jid)).slice(0, 1000);
  const jids = found.map((g) => g.jid);
  const known = jids.length
    ? await tx
        .select({ id: contacts.id, jid: contacts.waGroupJid, channelId: contacts.waGroupChannelId })
        .from(contacts)
        .where(and(eq(contacts.subAccountId, scope.subAccountId), inArray(contacts.waGroupJid, jids)))
    : [];
  const byJid = new Map(known.map((k) => [k.jid, k]));
  return found
    .map((g) => {
      const k = byJid.get(g.jid);
      return {
        jid: g.jid,
        name: String(g.name ?? "").trim().slice(0, 100) || "WhatsApp group",
        size: Math.max(0, Math.floor(Number(g.size) || 0)),
        contactId: k?.id ?? null,
        on: k?.channelId === channelId,
        onOtherNumber: !!k?.channelId && k.channelId !== channelId,
      };
    })
    .sort((a, b) => Number(b.on) - Number(a.on) || a.name.localeCompare(b.name));
}

export const waGroupPicksInput = z
  .array(z.object({ jid: z.string().regex(WA_GROUP_JID, "That isn't a WhatsApp group."), name: z.string().trim().min(1).max(100) }))
  .max(WA_GROUPS_PER_NUMBER, `Turn on up to ${WA_GROUPS_PER_NUMBER} groups per number.`);

/**
 * Turns on exactly these groups for the number: each becomes (or stays) a contact named after the group, tagged
 * "wa group"; groups it no longer has ticked are turned off (the contact and its conversation stay).
 */
export async function saveWhatsAppGroups(tx: UserTx, scope: Scope, channelId: string, input: z.input<typeof waGroupPicksInput>): Promise<{ on: number; off: number }> {
  const picks = [...new Map(waGroupPicksInput.parse(input).map((p) => [p.jid, p])).values()];
  const ch = await manageableNumber(tx, scope, channelId);
  try {
    for (const p of picks) {
      await tx
        .insert(contacts)
        .values({
          agencyId: scope.agencyId,
          subAccountId: scope.subAccountId,
          firstName: p.name,
          tags: [WA_GROUP_TAG],
          source: "WhatsApp group",
          ownerUserId: ch.ownerUserId,
          waGroupJid: p.jid,
          waGroupChannelId: channelId,
        })
        .onConflictDoUpdate({
          target: [contacts.subAccountId, contacts.waGroupJid],
          targetWhere: isNotNull(contacts.waGroupJid),
          set: { waGroupChannelId: channelId, firstName: p.name },
        });
    }
    const off = await tx
      .update(contacts)
      .set({ waGroupChannelId: null })
      .where(
        and(
          eq(contacts.subAccountId, scope.subAccountId),
          eq(contacts.waGroupChannelId, channelId),
          picks.length ? notInArray(contacts.waGroupJid, picks.map((p) => p.jid)) : undefined,
        ),
      )
      .returning({ id: contacts.id });
    return { on: picks.length, off: off.length };
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("You need access to Contacts to turn groups on.");
    throw error;
  }
}

/** Turns one group off (from its contact page): nothing more is sent to it or recorded from it. */
export async function turnOffWhatsAppGroup(tx: UserTx, scope: Scope, contactId: string) {
  const [c] = await tx
    .select({ channelId: contacts.waGroupChannelId })
    .from(contacts)
    .where(and(eq(contacts.subAccountId, scope.subAccountId), eq(contacts.id, contactId), isNotNull(contacts.waGroupJid)));
  if (!c) throw new UserFacingError("That isn't a WhatsApp group contact.");
  if (!c.channelId) return;
  await manageableNumber(tx, scope, c.channelId);
  await tx.update(contacts).set({ waGroupChannelId: null }).where(and(eq(contacts.subAccountId, scope.subAccountId), eq(contacts.id, contactId)));
}
