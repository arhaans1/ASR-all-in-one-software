import { communities, communityInvites, subAccounts, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";

// Invite links (docs/COURSES.md "Invite links"): anyone with a link joins the main community or a group (not a course's
// group), whatever its "Who can join". The team manages links as themselves (RLS: the Community module to read, account
// managers to change); the portal reads and uses them withService (app.portal_invite, app.portal_invite_join,
// app.student_invite_join).

export type InviteState = "ok" | "off" | "expired" | "used_up";

export type CommunityInvite = {
  id: string;
  communityId: string;
  token: string;
  label: string | null;
  expiresAt: Date | null;
  maxUses: number | null;
  uses: number;
  disabledAt: Date | null;
  createdAt: Date;
  state: InviteState;
};

/** Whether a link still lets people in. */
export function inviteState(i: { disabledAt: Date | null; expiresAt: Date | null; maxUses: number | null; uses: number }, now = new Date()): InviteState {
  if (i.disabledAt) return "off";
  if (i.expiresAt && i.expiresAt.getTime() <= now.getTime()) return "expired";
  if (i.maxUses != null && i.uses >= i.maxUses) return "used_up";
  return "ok";
}

/** The address of a link: `<portal>/invite/<token>`. */
export function inviteUrl(portalBase: string, token: string) {
  return `${portalBase.replace(/\/$/, "")}/invite/${token}`;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

export const inviteInput = z.object({
  label: z.string().trim().max(80, "Keep the name under 80 characters").optional().transform((v) => v || null),
  /** The last day it works (the account's time zone), as YYYY-MM-DD; empty for no end. */
  expiresOn: z.string().trim().optional().transform((v) => v || null).refine((v) => v === null || DATE.test(v), "Pick a valid date"),
  maxUses: z
    .union([z.number(), z.string()])
    .optional()
    .transform((v) => (v === undefined || v === "" ? null : Number(v)))
    .refine((v) => v === null || (Number.isInteger(v) && v >= 1 && v <= 100000), "Uses must be a whole number from 1 to 100,000"),
});

/** End of the given day in the account's time zone. */
const endOfDay = (subAccountId: string, day: string) =>
  sql`((${day}::date + 1)::timestamp at time zone coalesce((select nullif(s.timezone, '') from ${subAccounts} s where s.id = ${subAccountId}::uuid), 'Asia/Kolkata'))`;

function denied(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError("Only admins can manage invite links.");
  if (hasPgCode(error, "22023")) throw new UserFacingError("A course's group comes with the course, so it has no invite links.");
  throw error;
}

const columns = {
  id: communityInvites.id,
  communityId: communityInvites.communityId,
  token: communityInvites.token,
  label: communityInvites.label,
  expiresAt: communityInvites.expiresAt,
  maxUses: communityInvites.maxUses,
  uses: communityInvites.uses,
  disabledAt: communityInvites.disabledAt,
  createdAt: communityInvites.createdAt,
};

/** A space's links, newest first (RLS: the Community module). */
export async function listInvites(tx: UserTx, subAccountId: string, communityId: string): Promise<CommunityInvite[]> {
  const rows = await tx
    .select(columns)
    .from(communityInvites)
    .where(and(eq(communityInvites.subAccountId, subAccountId), eq(communityInvites.communityId, communityId)))
    .orderBy(desc(communityInvites.createdAt));
  return rows.map((r) => ({ ...r, state: inviteState(r) }));
}

/**
 * The latest people (up to 3) who joined this space by each of its links, newest first, keyed by link id: the link's
 * card shows them (RLS: the Community module, as listMembers).
 */
export async function recentInviteJoins(tx: UserTx, subAccountId: string, communityId: string): Promise<Record<string, string[]>> {
  const rows = await tx.execute<{ invite_id: string; name: string }>(sql`
    select invite_id, name from (
      select m.invite_id, coalesce(nullif(trim(concat_ws(' ', c.first_name, c.last_name)), ''), c.email, 'Contact') as name,
             row_number() over (partition by m.invite_id order by m.joined_at desc) as n
      from community_members m join contacts c on c.id = m.contact_id
      where m.sub_account_id = ${subAccountId}::uuid and m.community_id = ${communityId}::uuid and m.invite_id is not null
    ) x where n <= 3 order by n`);
  const out: Record<string, string[]> = {};
  for (const r of rows) (out[r.invite_id] ??= []).push(r.name);
  return out;
}

/** Makes a link for the main community or a group without a course (account managers; RLS). */
export async function createInvite(tx: UserTx, subAccountId: string, communityId: string, input: z.input<typeof inviteInput>): Promise<CommunityInvite> {
  const parsed = inviteInput.safeParse(input);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]?.message ?? "Check the invite link");
  const d = parsed.data;
  const [c] = await tx
    .select({ agencyId: communities.agencyId, courseId: communities.courseId })
    .from(communities)
    .where(and(eq(communities.subAccountId, subAccountId), eq(communities.id, communityId)));
  if (!c) throw new UserFacingError("Community not found.");
  if (c.courseId) throw new UserFacingError("A course's group comes with the course, so it has no invite links.");
  try {
    const [row] = await tx
      .insert(communityInvites)
      .values({
        agencyId: c.agencyId,
        subAccountId,
        communityId,
        label: d.label,
        maxUses: d.maxUses,
        expiresAt: d.expiresOn ? endOfDay(subAccountId, d.expiresOn) : null,
      })
      .returning(columns);
    return { ...row!, state: inviteState(row!) };
  } catch (error) {
    denied(error);
  }
}

export type InviteChanges = z.input<typeof inviteInput> & { off?: boolean };

/** Renames a link, changes its limits, or turns it off and on (account managers; RLS). */
export async function updateInvite(tx: UserTx, subAccountId: string, inviteId: string, changes: InviteChanges) {
  const parsed = inviteInput.partial().safeParse(changes);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]?.message ?? "Check the invite link");
  const set: Record<string, unknown> = {};
  if ("label" in changes) set.label = parsed.data.label ?? null;
  if ("maxUses" in changes) set.maxUses = parsed.data.maxUses ?? null;
  if ("expiresOn" in changes) set.expiresAt = parsed.data.expiresOn ? endOfDay(subAccountId, parsed.data.expiresOn) : null;
  if (changes.off !== undefined) set.disabledAt = changes.off ? sql`coalesce(${communityInvites.disabledAt}, now())` : null;
  if (!Object.keys(set).length) return;
  let rows: { id: string }[];
  try {
    rows = await tx
      .update(communityInvites)
      .set(set)
      .where(and(eq(communityInvites.subAccountId, subAccountId), eq(communityInvites.id, inviteId)))
      .returning({ id: communityInvites.id });
  } catch (error) {
    denied(error);
  }
  if (!rows.length) throw new UserFacingError("Invite link not found, or only admins can change it.");
}

/** Deletes a link: it stops working; people who joined by it stay (account managers; RLS). */
export async function deleteInvite(tx: UserTx, subAccountId: string, inviteId: string) {
  let rows: { id: string }[];
  try {
    rows = await tx
      .delete(communityInvites)
      .where(and(eq(communityInvites.subAccountId, subAccountId), eq(communityInvites.id, inviteId)))
      .returning({ id: communityInvites.id });
  } catch (error) {
    denied(error);
  }
  if (!rows.length) throw new UserFacingError("Invite link not found, or only admins can delete it.");
}

// ---- The portal (withService) ----

export type PortalInvite = {
  communityId: string;
  kind: "general" | "group";
  name: string;
  description: string | null;
  iconUrl: string | null;
  coverUrl: string | null;
  state: InviteState;
};

const TOKEN = /^[0-9a-f]{32}$/;

/** What the invite page shows, or null when there's no such link (run withService). */
export async function portalInvite(tx: UserTx, subAccountId: string, token: string): Promise<PortalInvite | null> {
  if (!TOKEN.test(token)) return null;
  const [row] = await tx.execute<{ r: Record<string, string | null> | null }>(sql`select app.portal_invite(${subAccountId}::uuid, ${token}) as r`);
  const r = row?.r;
  if (!r) return null;
  return {
    communityId: r.community_id!,
    kind: r.kind === "general" ? "general" : "group",
    name: r.name ?? "",
    description: r.description ?? null,
    iconUrl: r.icon_url ?? null,
    coverUrl: r.cover_url ?? null,
    state: (r.state as InviteState) ?? "off",
  };
}

export type InviteOutcome = "joined" | "member" | "closed" | "invalid";

export const inviteJoinInput = z.object({
  firstName: z.string().trim().min(1, "Enter your first name").max(100, "Keep your name under 100 characters"),
  lastName: z.string().trim().max(100, "Keep your name under 100 characters").default(""),
  email: z.string().trim().toLowerCase().pipe(z.email("Enter a valid email address")),
});

/**
 * A signed-out visitor joins by a link (run withService, after the server's own rate limit). The caller emails a
 * sign-in link for "joined" and "member" and shows the same words for both.
 */
export async function portalInviteJoin(tx: UserTx, subAccountId: string, token: string, input: z.input<typeof inviteJoinInput>): Promise<InviteOutcome> {
  if (!TOKEN.test(token)) return "invalid";
  const parsed = inviteJoinInput.safeParse(input);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues[0]?.message ?? "Check your details");
  const d = parsed.data;
  try {
    const [row] = await tx.execute<{ r: InviteOutcome }>(
      sql`select app.portal_invite_join(${subAccountId}::uuid, ${token}, ${d.firstName}, ${d.lastName}, ${d.email}) as r`,
    );
    return row?.r ?? "invalid";
  } catch (error) {
    if (hasPgCode(error, "22023")) throw new UserFacingError("Enter a valid email address.");
    throw error;
  }
}

/** A signed-in member joins by a link (run withService, after the signed student session). */
export async function studentInviteJoin(tx: UserTx, subAccountId: string, contactId: string, token: string): Promise<InviteOutcome> {
  if (!TOKEN.test(token)) return "invalid";
  const [row] = await tx.execute<{ r: InviteOutcome }>(sql`select app.student_invite_join(${subAccountId}::uuid, ${contactId}::uuid, ${token}) as r`);
  return row?.r ?? "invalid";
}
