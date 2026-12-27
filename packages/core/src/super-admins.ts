import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { brandedEmail, PLATFORM_EMAIL_NAME as PLATFORM_NAME } from "./auth-emails";
import { hasPgCode, isPermissionDenied, UserFacingError } from "./errors";
import { invitePhone } from "./invite-phone";
import type { PlatformEmail } from "./platform-email";

/**
 * Super admins (platform_admins role "owner"): they open the super admin panel, any agency or client account
 * (owner visits) and change the support team. Listed, added and removed by super admins only; the database keeps
 * at least one (docs/HIERARCHY.md "Super admins").
 */
export type SuperAdmin = { userId: string; name: string | null; email: string; addedAt: Date };
export type SuperAdminInvite = { id: string; email: string; phone: string | null; invitedBy: string | null; createdAt: Date; expiresAt: Date; expired: boolean };
export type AddSuperAdminResult = { status: "added"; userId: string } | { status: "invited"; inviteId: string; email: string; token: string };

const NOT_ALLOWED = "Only super admins can change the super admins.";

function rethrow(error: unknown, denied = NOT_ALLOWED): never {
  if (isPermissionDenied(error)) throw new UserFacingError(denied);
  if (hasPgCode(error, "22023") || hasPgCode(error, "23514")) {
    const e = error as { cause?: { message?: string }; message?: string };
    throw new UserFacingError(e.cause?.message ?? e.message ?? "That didn't work.");
  }
  throw error;
}

async function call<T>(run: () => Promise<T>, denied?: string): Promise<T> {
  try {
    return await run();
  } catch (error) {
    rethrow(error, denied);
  }
}

const newToken = () => randomBytes(32).toString("base64url");
export const SUPER_ADMIN_TOKEN = /^[A-Za-z0-9_-]{20,100}$/;

export async function listSuperAdmins(tx: UserTx): Promise<SuperAdmin[]> {
  const rows = await call(() => tx.execute<{ user_id: string; name: string | null; email: string; added_at: string | Date }>(sql`select * from app.platform_super_admins()`));
  return rows.map((r) => ({ userId: r.user_id, name: r.name, email: r.email, addedAt: new Date(r.added_at) }));
}

export async function listSuperAdminInvites(tx: UserTx): Promise<SuperAdminInvite[]> {
  const rows = await call(() =>
    tx.execute<{ id: string; email: string; phone: string | null; invited_by: string | null; created_at: string | Date; expires_at: string | Date }>(sql`select * from app.platform_super_admin_invites()`),
  );
  const now = Date.now();
  return rows.map((r) => ({ id: r.id, email: r.email, phone: r.phone, invitedBy: r.invited_by, createdAt: new Date(r.created_at), expiresAt: new Date(r.expires_at), expired: new Date(r.expires_at).getTime() < now }));
}

/**
 * Someone with a team account becomes a super admin now; anyone else gets an invitation (the token is for the link). The
 * phone is required: an invited person signs in with it on WhatsApp once they accept; for someone with an account it's
 * their profile's phone if that's empty (it only signs them in after they confirm it themselves).
 */
export async function addSuperAdmin(tx: UserTx, email: string, rawPhone: string): Promise<AddSuperAdminResult> {
  const phone = invitePhone().parse(rawPhone);
  const token = newToken();
  const rows = await call(() => tx.execute<{ r: { status: string; user_id?: string; invite_id?: string; email?: string } }>(sql`select app.platform_add_super_admin(${email}, ${token}, ${phone}) as r`));
  const r = rows[0]!.r;
  return r.status === "added" ? { status: "added", userId: r.user_id! } : { status: "invited", inviteId: r.invite_id!, email: r.email!, token };
}

/** A new link for an open invitation; the old link stops working. */
export async function renewSuperAdminInvite(tx: UserTx, inviteId: string): Promise<{ email: string; token: string }> {
  const token = newToken();
  const rows = await call(() => tx.execute<{ email: string }>(sql`select app.platform_renew_super_admin_invite(${inviteId}::uuid, ${token}) as email`));
  return { email: rows[0]!.email, token };
}

export async function cancelSuperAdminInvite(tx: UserTx, inviteId: string): Promise<void> {
  await call(() => tx.execute(sql`select app.platform_cancel_super_admin_invite(${inviteId}::uuid)`));
}

export async function removeSuperAdmin(tx: UserTx, userId: string): Promise<void> {
  await call(() => tx.execute(sql`select app.platform_remove_super_admin(${userId}::uuid)`));
}

export type SuperAdminInvitePreview = { email: string; invitedBy: string | null; status: "pending" | "accepted" | "revoked" | "expired" };

export async function getSuperAdminInvite(tx: UserTx, token: string): Promise<SuperAdminInvitePreview | null> {
  if (!SUPER_ADMIN_TOKEN.test(token)) return null;
  const rows = await tx.execute<{ email: string; invited_by: string | null; status: SuperAdminInvitePreview["status"] }>(sql`select * from app.platform_invite_preview(${token})`);
  const r = rows[0];
  return r ? { email: r.email, invitedBy: r.invited_by, status: r.status } : null;
}

export async function acceptSuperAdminInvite(tx: UserTx, token: string): Promise<void> {
  try {
    await tx.execute(sql`select app.accept_platform_invite(${token})`);
  } catch (error) {
    const message = (error as { cause?: { message?: string } }).cause?.message ?? "";
    if (/different email/.test(message)) throw new UserFacingError("This invitation is for a different email. Sign in with the email it was sent to.");
    if (/team account/.test(message)) throw new UserFacingError("Sign in with a team account (not a member portal login) to accept.");
    if (hasPgCode(error, "P0002")) throw new UserFacingError("Invitation not found. Ask for a new link.");
    rethrow(error, "Sign in to accept the invitation.");
  }
}

/** The invitation email (sent from the platform's address). */
export function superAdminInviteEmail(p: { to: string; link: string; invitedBy: string | null }): PlatformEmail {
  return brandedEmail({
    to: p.to,
    subject: `You've been invited to be a super admin of ${PLATFORM_NAME}`,
    intro: `${p.invitedBy ?? "A super admin"} invited you to be a super admin of ${PLATFORM_NAME}: you'll manage every agency, the support team and the platform's settings. Create your account (or sign in) with this email address, then accept. The link works for 7 days.`,
    button: { label: "Accept invitation", url: p.link },
    footer: "If you weren't expecting this, you can ignore this email.",
    brand: null,
  });
}

/** Agency owners rename someone on their team (their name everywhere in the app). */
export async function setAgencyMemberName(tx: UserTx, agencyId: string, userId: string, name: string): Promise<void> {
  await call(() => tx.execute(sql`select app.agency_set_member_name(${agencyId}::uuid, ${userId}::uuid, ${name})`), "Only agency owners can change the team.");
}
