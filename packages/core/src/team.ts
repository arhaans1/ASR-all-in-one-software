import { agencyMembers, invitations, profiles, roles, subAccountMembers, type UserTx } from "@asr/db";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { createHash, randomBytes } from "node:crypto";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { MODULE_KEYS } from "./modules";
import { invitePhone } from "./invite-phone";
import { assertWithinLimit } from "./plans";
import { roleKeysOf, setAgencyWide } from "./permissions";

export const INVITE_VALID_DAYS = 7;

const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const expiry = () => new Date(Date.now() + INVITE_VALID_DAYS * 86_400_000);

/** A fresh invitation link token and the hash the database stores (accept_invitation hashes the same way). */
export function newInviteToken(): { token: string; hash: string } {
  const token = newToken();
  return { token, hash: hashToken(token) };
}

const email = z.string().trim().toLowerCase().pipe(z.email("Enter a valid email"));
const modules = z.array(z.enum(MODULE_KEYS)).max(MODULE_KEYS.length).default([]);

export const agencyInviteInput = z.object({
  email,
  /** Their sign-in WhatsApp number (docs/ARCHITECTURE.md "Phone numbers on invitations"). */
  phone: invitePhone(),
  role: z.enum(["owner", "staff"]),
  /**
   * Staff only: an agency role other than Agency admin (Agency manager, Agency staff or one of the agency's own roles;
   * docs/HIERARCHY.md "Agency sections"). They get it on accepting, with every client account.
   */
  roleId: z.uuid().nullish(),
});

export const subAccountInviteInput = z.object({
  email,
  /** As for agency invitations. */
  phone: invitePhone(),
  role: z.enum(["admin", "user"]),
  modules,
  /** A role from listSubAccountRoles. Picking one fills the modules (still tweakable) and the records setting. */
  roleId: z.uuid().nullish(),
  dataScope: z.enum(["all", "team", "assigned"]).nullish(),
});

/** Modules (invite ticks) a role opens: its "<module>.view" keys. */
export const roleModules = (permissionKeys: string[]) => MODULE_KEYS.filter((m) => permissionKeys.includes(`${m}.view`));

export type CreatedInvite = { id: string; token: string };

function rethrowInviteError(error: unknown): never {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  if ((cause?.code === "42501" || cause?.code === "22023") && cause.message && cause.message !== "not allowed" && !/row-level security/.test(cause.message)) {
    throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + (cause.message.endsWith(".") ? "" : "."));
  }
  if (isPermissionDenied(error)) throw new UserFacingError("You don't have permission to invite people here.");
  throw error;
}

/** Adding someone never changes the role of a person who's on that team already (app.activate_invitation neither). */
async function assertNotOnTeam(tx: UserTx, scope: { agencyId: string; subAccountId?: string }, address: string): Promise<void> {
  const [r] = await tx.execute<{ v: boolean }>(
    scope.subAccountId
      ? sql`select exists (select 1 from public.sub_account_members m join public.profiles p on p.id = m.user_id where m.sub_account_id = ${scope.subAccountId}::uuid and lower(p.email) = ${address}) as v`
      : sql`select exists (select 1 from public.agency_members m join public.profiles p on p.id = m.user_id where m.agency_id = ${scope.agencyId}::uuid and lower(p.email) = ${address}) as v`,
  );
  if (r?.v) throw new UserFacingError("They're already on this team. Change their role in the list instead.");
}

/** Invite someone to the agency team. activateAdded (instant-accounts.ts) then puts them on it at once. Returns the secret token for the invite link (shown once). */
export async function inviteToAgency(
  tx: UserTx,
  scope: { agencyId: string; userId: string },
  input: z.input<typeof agencyInviteInput>,
): Promise<CreatedInvite> {
  const data = agencyInviteInput.parse(input);
  await assertNotOnTeam(tx, { agencyId: scope.agencyId }, data.email);
  await assertWithinLimit(tx, scope.agencyId, "seats");
  const token = newToken();
  try {
    const [row] = await tx
      .insert(invitations)
      .values({
        agencyId: scope.agencyId,
        email: data.email,
        phone: data.phone,
        agencyRole: data.role,
        roleId: data.role === "staff" ? (data.roleId ?? null) : null,
        tokenHash: hashToken(token),
        invitedBy: scope.userId,
        expiresAt: expiry(),
      })
      .returning({ id: invitations.id });
    return { id: row!.id, token };
  } catch (error) {
    rethrowInviteError(error);
  }
}

/** Invite someone to a client sub-account's team, with the modules they may open. */
export async function inviteToSubAccount(
  tx: UserTx,
  scope: { agencyId: string; subAccountId: string; userId: string },
  input: z.input<typeof subAccountInviteInput>,
): Promise<CreatedInvite> {
  const data = subAccountInviteInput.parse(input);
  await assertNotOnTeam(tx, scope, data.email);
  await assertWithinLimit(tx, scope.agencyId, "seats");
  // With a role, the legacy team role follows it (Account admin = admin) and the modules are the tweaks applied on
  // accept; app.check_invitation_role refuses a role that doesn't fit here or is above the inviter.
  let role = data.role;
  let picked: string | null = null;
  if (data.roleId) {
    const [r] = await tx.select({ id: roles.id, key: roles.key, level: roles.level }).from(roles).where(eq(roles.id, data.roleId));
    if (!r || r.level !== "sub_account") throw new UserFacingError("Pick a role for this client account.");
    picked = r.id;
    role = r.key === "sub_admin" || r.key === "sub_owner" ? "admin" : "user";
    // No modules given (e.g. from MCP): exactly the role's.
    if (input.modules === undefined) {
      const keys = await tx.execute<{ key: string }>(roleKeysOf(sql`${r.id}::uuid`, sql`${scope.agencyId}::uuid`));
      data.modules = roleModules(keys.map((k) => k.key)) as typeof data.modules;
    }
  }
  const token = newToken();
  try {
    const [row] = await tx
      .insert(invitations)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        email: data.email,
        phone: data.phone,
        subAccountRole: role,
        modules: picked ? data.modules : role === "admin" ? [] : data.modules,
        roleId: picked,
        dataScope: picked ? (data.dataScope ?? null) : null,
        tokenHash: hashToken(token),
        invitedBy: scope.userId,
        expiresAt: expiry(),
      })
      .returning({ id: invitations.id });
    return { id: row!.id, token };
  } catch (error) {
    rethrowInviteError(error);
  }
}

/** Issue a fresh link for a pending invitation (the old link stops working). Its email, phone and role stay. */
export async function renewInvitation(tx: UserTx, invitationId: string): Promise<string> {
  const token = newToken();
  const rows = await tx
    .update(invitations)
    .set({ tokenHash: hashToken(token), expiresAt: expiry() })
    .where(and(eq(invitations.id, invitationId), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
    .returning({ id: invitations.id })
    // An expired invitation's number may be someone else's by now (app.check_invitation_phone).
    .catch(rethrowInviteError);
  if (rows.length === 0) throw new UserFacingError("That invitation can't be renewed.");
  return token;
}

/** Who a pending invitation is for and where to, to email a fresh link (RLS: people who manage that team). */
export async function invitationForResend(tx: UserTx, invitationId: string) {
  const rows = await tx.execute<{ email: string; agency_id: string; agency_name: string; branding: Record<string, unknown> | null; sub_account_name: string | null }>(sql`
    select i.email, i.agency_id, a.name as agency_name, a.branding, s.name as sub_account_name
    from public.invitations i
    join public.agencies a on a.id = i.agency_id
    left join public.sub_accounts s on s.id = i.sub_account_id
    where i.id = ${invitationId}::uuid and i.accepted_at is null and i.revoked_at is null`);
  const r = rows[0];
  if (!r) throw new UserFacingError("That invitation can't be resent.");
  return { email: r.email, agency: { id: r.agency_id, name: r.agency_name, branding: r.branding ?? {} }, teamName: r.sub_account_name ?? r.agency_name, accountName: r.sub_account_name };
}

export async function revokeInvitation(tx: UserTx, invitationId: string): Promise<void> {
  await tx
    .update(invitations)
    .set({ revokedAt: new Date() })
    .where(and(eq(invitations.id, invitationId), isNull(invitations.acceptedAt)));
}

/** Pending (not accepted, not revoked) invitations for the agency team or one sub-account. */
export async function listPendingInvitations(tx: UserTx, scope: { agencyId: string; subAccountId?: string }) {
  const rows = await tx
    .select({
      id: invitations.id,
      email: invitations.email,
      phone: invitations.phone,
      agencyRole: invitations.agencyRole,
      subAccountRole: invitations.subAccountRole,
      modules: invitations.modules,
      // The role picked in the invite (a custom agency role, Agency manager, a client account role...), by its name.
      roleName: roles.name,
      expiresAt: invitations.expiresAt,
      createdAt: invitations.createdAt,
    })
    .from(invitations)
    .leftJoin(roles, eq(roles.id, invitations.roleId))
    .where(
      and(
        eq(invitations.agencyId, scope.agencyId),
        scope.subAccountId ? eq(invitations.subAccountId, scope.subAccountId) : isNull(invitations.subAccountId),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    )
    .orderBy(desc(invitations.createdAt));
  const now = Date.now();
  return rows.map((r) => ({ ...r, expired: r.expiresAt.getTime() < now }));
}

export type InvitationDetails = {
  id: string;
  agencyId: string;
  agencyName: string;
  subAccountId: string | null;
  subAccountName: string | null;
  email: string;
  role: string;
  /** The invited role's name (a custom role's own name) when the invitation names one. */
  roleName: string | null;
  modules: string[];
  invitedByName: string | null;
  status: "pending" | "accepted" | "revoked" | "expired";
};

export async function getInvitation(tx: UserTx, token: string): Promise<InvitationDetails | null> {
  const rows = await tx.execute<{
    id: string;
    agency_id: string;
    agency_name: string;
    sub_account_id: string | null;
    sub_account_name: string | null;
    email: string;
    agency_role: string | null;
    sub_account_role: string | null;
    modules: string[];
    invited_by_name: string | null;
    status: InvitationDetails["status"];
    role_name: string | null;
  }>(sql`select g.*, app.invitation_role_name(${token}) as role_name from app.get_invitation(${token}) g`);
  const r = rows[0];
  if (!r) return null;
  return {
    id: r.id,
    agencyId: r.agency_id,
    agencyName: r.agency_name,
    subAccountId: r.sub_account_id,
    subAccountName: r.sub_account_name,
    email: r.email,
    role: (r.agency_role ?? r.sub_account_role)!,
    roleName: r.role_name,
    modules: r.modules,
    invitedByName: r.invited_by_name,
    status: r.status,
  };
}

/** Accept an invitation as the signed-in user. Returns where to send them next. */
export async function acceptInvitation(
  tx: UserTx,
  token: string,
): Promise<{ agencyId: string; subAccountId: string | null }> {
  try {
    const rows = await tx.execute<{ r: { agency_id: string; sub_account_id: string | null } }>(
      sql`select app.accept_invitation(${token}) as r`,
    );
    const r = rows[0]!.r;
    return { agencyId: r.agency_id, subAccountId: r.sub_account_id };
  } catch (error) {
    const message = (error as { cause?: { message?: string } }).cause?.message ?? "";
    if (/different email/.test(message)) {
      throw new UserFacingError("This invitation was sent to a different email address.");
    }
    if (/already used|revoked|expired|not found/.test(message)) {
      throw new UserFacingError("This invitation link is no longer valid. Ask for a new one.");
    }
    throw error;
  }
}

// ── Team members ────────────────────────────────────────────────────────────────────

export async function listAgencyTeam(tx: UserTx, agencyId: string) {
  return tx
    .select({
      userId: agencyMembers.userId,
      role: agencyMembers.role,
      /** Their agency-wide role (every client account): Agency owner, Agency admin, a custom role…; null when they only have assigned accounts. */
      roleId: sql<string | null>`(select m.role_id from public.memberships m where m.agency_id = ${agencyMembers.agencyId} and m.user_id = ${agencyMembers.userId} and m.sub_account_id is null limit 1)`,
      roleName: sql<string | null>`(select r.name from public.memberships m join public.roles r on r.id = m.role_id where m.agency_id = ${agencyMembers.agencyId} and m.user_id = ${agencyMembers.userId} and m.sub_account_id is null limit 1)`,
      name: profiles.fullName,
      email: profiles.email,
      joinedAt: agencyMembers.createdAt,
    })
    .from(agencyMembers)
    .innerJoin(profiles, eq(profiles.id, agencyMembers.userId))
    .where(eq(agencyMembers.agencyId, agencyId))
    .orderBy(asc(agencyMembers.createdAt));
}

function rethrowOwnerError(error: unknown): never {
  const code = (error as { cause?: { code?: string } }).cause?.code;
  if (code === "23514") throw new UserFacingError("An agency must keep at least one owner.");
  if (isPermissionDenied(error)) throw new UserFacingError("Only agency owners can change the team.");
  throw error;
}

export async function setAgencyMemberRole(tx: UserTx, agencyId: string, userId: string, role: "owner" | "staff") {
  try {
    const rows = await tx
      .update(agencyMembers)
      .set({ role: z.enum(["owner", "staff"]).parse(role) })
      .where(and(eq(agencyMembers.agencyId, agencyId), eq(agencyMembers.userId, userId)))
      .returning({ userId: agencyMembers.userId });
    if (rows.length === 0) throw new UserFacingError("Only agency owners can change the team.");
  } catch (error) {
    rethrowOwnerError(error);
  }
}

/**
 * Give someone on the agency's team an agency role, working in every client account with it: Agency owner makes them an
 * owner, any other agency role (Agency admin, manager, staff or the agency's own) makes them staff with that role.
 */
export async function setAgencyMemberAgencyRole(tx: UserTx, agencyId: string, userId: string, choice: "owner" | "staff" | (string & {})) {
  // "owner" and "staff" are the built-in Agency owner and Agency admin.
  const [role] =
    choice === "owner" || choice === "staff"
      ? await tx.execute<{ id: string; key: string | null; level: string; agency_id: string | null }>(sql`select id, key, level, agency_id from public.roles where key = ${choice === "owner" ? "agency_owner" : "agency_admin"} and agency_id is null and sub_account_id is null limit 1`)
      : await tx.execute<{ id: string; key: string | null; level: string; agency_id: string | null }>(sql`select id, key, level, agency_id from public.roles where id = ${z.uuid().parse(choice)}::uuid`);
  if (!role || role.level !== "agency" || (role.agency_id !== null && role.agency_id !== agencyId)) throw new UserFacingError("That isn't one of this agency's roles.");
  await setAgencyMemberRole(tx, agencyId, userId, role.key === "agency_owner" ? "owner" : "staff");
  await setAgencyWide(tx, agencyId, userId, role.id);
}

export async function removeAgencyMember(tx: UserTx, agencyId: string, userId: string) {
  try {
    const rows = await tx
      .delete(agencyMembers)
      .where(and(eq(agencyMembers.agencyId, agencyId), eq(agencyMembers.userId, userId)))
      .returning({ userId: agencyMembers.userId });
    if (rows.length === 0) throw new UserFacingError("Only agency owners can change the team.");
  } catch (error) {
    rethrowOwnerError(error);
  }
}

export async function listSubAccountTeam(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      userId: subAccountMembers.userId,
      role: subAccountMembers.role,
      modules: subAccountMembers.modules,
      name: profiles.fullName,
      email: profiles.email,
      joinedAt: subAccountMembers.createdAt,
    })
    .from(subAccountMembers)
    .innerJoin(profiles, eq(profiles.id, subAccountMembers.userId))
    .where(eq(subAccountMembers.subAccountId, subAccountId))
    .orderBy(asc(subAccountMembers.createdAt));
}

export const subAccountMemberInput = z.object({ role: z.enum(["admin", "user"]), modules });

export async function updateSubAccountMember(
  tx: UserTx,
  subAccountId: string,
  userId: string,
  input: z.input<typeof subAccountMemberInput>,
) {
  const data = subAccountMemberInput.parse(input);
  const rows = await tx
    .update(subAccountMembers)
    .set({ role: data.role, modules: data.role === "admin" ? [] : data.modules })
    .where(and(eq(subAccountMembers.subAccountId, subAccountId), eq(subAccountMembers.userId, userId)))
    .returning({ userId: subAccountMembers.userId });
  if (rows.length === 0) throw new UserFacingError("You can't change this person's access.");
}

/** Refuses when `userId` is the account's only admin (team admins, role "admin"). */
async function keepAnAdmin(tx: UserTx, subAccountId: string, userId: string, message: string) {
  const admins = await tx
    .select({ userId: subAccountMembers.userId })
    .from(subAccountMembers)
    .where(and(eq(subAccountMembers.subAccountId, subAccountId), eq(subAccountMembers.role, "admin")));
  if (admins.length === 1 && admins[0]!.userId === userId) throw new UserFacingError(message);
}

/** Removes someone from a client account's team. Not yourself, and not the last admin. */
export async function removeSubAccountMember(tx: UserTx, subAccountId: string, userId: string, actorId: string) {
  if (userId === actorId) throw new UserFacingError("You can't remove yourself. Ask another admin to do it.");
  await keepAnAdmin(tx, subAccountId, userId, "This is the account's only admin. Make someone else an admin before removing them.");
  const rows = await tx
    .delete(subAccountMembers)
    .where(and(eq(subAccountMembers.subAccountId, subAccountId), eq(subAccountMembers.userId, userId)))
    .returning({ userId: subAccountMembers.userId });
  if (rows.length === 0) throw new UserFacingError("You can't remove this person.");
}
