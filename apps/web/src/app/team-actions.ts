"use server";

import {
  agencyEmailBrand,
  canManage,
  deleteTeam,
  INVITE_VALID_DAYS,
  invitationEmail,
  invitationForResend,
  inviteToAgency,
  inviteToSubAccount,
  removeAgencyMember,
  removeSubAccountMember,
  renewInvitation,
  revokeInvitation,
  saveTeam,
  sendPlatformEmail,
  setAgencyMemberName,
  setTeamMemberPhone,
  setAgencyMemberAgencyRole,
  updateSubAccountMember,
  UserFacingError,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { appUrl } from "@/lib/app-url";
import { addedState, addToTeam } from "@/lib/add-to-team";
import { asUser, assertAgencySection, requireSubAccount, requireUser } from "@/lib/session";

const inviteLink = async (token: string, agencyBranding?: Record<string, unknown> | null) => `${await appUrl(agencyBranding)}/invite/${token}`;

/**
 * For invitations not accepted yet. Emails the invitation (through Resend) and says so; the link is shown too, so an invite still
 * works when email isn't set up or the message lands in spam.
 */
async function sendInvite(to: string, link: string, accountName: string | null, agency: { name: string; branding?: Record<string, unknown> | null }): Promise<string> {
  const user = await requireUser();
  const meta = (user.user_metadata ?? {}) as { full_name?: string };
  try {
    const sent = await sendPlatformEmail(invitationEmail({ to, link, agencyName: agency.name, accountName, invitedBy: meta.full_name || user.email || null, validDays: INVITE_VALID_DAYS, brand: agencyEmailBrand(agency.name, agency.branding) }));
    return sent ? `Invitation emailed to ${to}. You can also send them this link:` : "Invitation created. Send them this link:";
  } catch (error) {
    console.error("invite email failed", error);
    return "Invitation created, but the email couldn't be sent. Send them this link:";
  }
}
const checkedModules = (form: FormData) => form.getAll("modules").filter((m): m is string => typeof m === "string");

async function requireAgencyOwner(agencyId: string) {
  const ctx = await assertAgencySection(agencyId, "team");
  if (ctx.role === "staff") throw new UserFacingError("Only agency owners can manage the agency team.");
  return ctx;
}

async function requireSubAccountManager(subAccountId: string) {
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can manage this team.");
  return ctx;
}

// ── Agency team ─────────────────────────────────────────────────────────────────────

/** Adds someone to the agency's team: on it at once, with nothing to accept (docs/ARCHITECTURE.md "Adding people"). */
export async function inviteAgencyMemberAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireAgencyOwner(agencyId);
    const email = formText(form, "email");
    const phone = formText(form, "phone");
    // "owner", "staff" (Agency admin) or an agency role's id (docs/HIERARCHY.md "Agency sections").
    const choice = formText(form, "role");
    const { token } = await asUser((tx) =>
      inviteToAgency(tx, { agencyId, userId: ctx.userId }, {
        email,
        phone,
        role: choice === "owner" ? "owner" : "staff",
        roleId: choice === "owner" || choice === "staff" ? null : choice,
      }),
    );
    const added = await addToTeam({ token, email, phone, name: formText(form, "name"), agency: ctx.agency, accountName: null });
    revalidatePath(`/agency/${agencyId}/team`);
    return addedState(email, added);
  });
}

export async function setAgencyRoleAction(agencyId: string, userId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAgencyOwner(agencyId);
    // Owner, or any other agency role, with every client account.
    await asUser((tx) => setAgencyMemberAgencyRole(tx, agencyId, userId, formText(form, "role") || "staff"));
    revalidatePath(`/agency/${agencyId}/team`);
    return { message: "Saved." };
  });
}

/** Agency owners: change a team member's name (their email is theirs to change, on their own profile). */
export async function setAgencyMemberNameAction(agencyId: string, userId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAgencyOwner(agencyId);
    await asUser((tx) => setAgencyMemberName(tx, agencyId, userId, formText(form, "name")));
    revalidatePath(`/agency/${agencyId}/team`);
    return { message: "Name saved." };
  });
}

/**
 * Adds or changes a team member's phone number ("Notify team" sends WhatsApp there): on a client account's team, or the
 * agency's own with no `subAccountId`. The database checks who may (app.can_edit_member_phone).
 */
export async function setTeamPhoneAction(agencyId: string, subAccountId: string | null, userId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    if (subAccountId) {
      const ctx = await requireSubAccountManager(subAccountId);
      if (ctx.agency.id !== agencyId) throw new UserFacingError("That person isn't on this team.");
    } else await assertAgencySection(agencyId, "team");
    const saved = await asUser((tx) => setTeamMemberPhone(tx, { agencyId, subAccountId }, userId, formText(form, "phone")));
    if (subAccountId) {
      revalidatePath(`/s/${subAccountId}/team`);
      revalidatePath("/s/[subAccountId]/automations/[workflowId]", "page");
    } else revalidatePath(`/agency/${agencyId}/team`);
    return { message: saved ? "Phone number saved." : "Phone number removed." };
  });
}

export async function removeAgencyMemberAction(agencyId: string, userId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireAgencyOwner(agencyId);
    await asUser((tx) => removeAgencyMember(tx, agencyId, userId));
    revalidatePath(`/agency/${agencyId}/team`);
  });
}

// ── Client (sub-account) team ───────────────────────────────────────────────────────

/** As inviteAgencyMemberAction, for a client account's team. */
export async function inviteSubAccountMemberAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccountManager(subAccountId);
    const email = formText(form, "email");
    const phone = formText(form, "phone");
    const { token } = await asUser((tx) =>
      inviteToSubAccount(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, {
        email,
        phone,
        role: formText(form, "role") === "admin" ? "admin" : "user",
        modules: checkedModules(form) as never,
        roleId: formText(form, "roleId") || null,
        dataScope: (formText(form, "dataScope") || null) as never,
      }),
    );
    const added = await addToTeam({ token, email, phone, name: formText(form, "name"), agency: ctx.agency, accountName: ctx.subAccount.name });
    revalidatePath(`/s/${subAccountId}/team`);
    return addedState(email, added);
  });
}

export async function updateSubAccountMemberAction(
  subAccountId: string,
  userId: string,
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccountManager(subAccountId);
    await asUser((tx) =>
      updateSubAccountMember(tx, subAccountId, userId, {
        role: formText(form, "role") === "admin" ? "admin" : "user",
        modules: checkedModules(form) as never,
      }),
    );
    revalidatePath(`/s/${subAccountId}/team`);
    return { message: "Saved." };
  });
}

export async function removeSubAccountMemberAction(subAccountId: string, userId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccountManager(subAccountId);
    await asUser((tx) => removeSubAccountMember(tx, subAccountId, userId, ctx.userId));
    revalidatePath(`/s/${subAccountId}/team`);
  });
}

// ── Pending invitations (agency or client) ──────────────────────────────────────────

/** `path` is the page to refresh; permission is enforced by row-level security on invitations. */
export async function renewInvitationAction(invitationId: string, path: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const token = await asUser((tx) => renewInvitation(tx, invitationId));
    revalidatePath(path);
    return { link: await inviteLink(token), message: "New link created; the old one no longer works." };
  });
}

/** Renews the link and emails it again (the fresh link is shown too, so it can still be copied). */
export async function resendInvitationAction(invitationId: string, path: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const { token, invite } = await asUser(async (tx) => {
      const invite = await invitationForResend(tx, invitationId);
      return { invite, token: await renewInvitation(tx, invitationId) };
    });
    revalidatePath(path);
    const link = await inviteLink(token, invite.agency.branding);
    return { link, message: await sendInvite(invite.email, link, invite.accountName, invite.agency) };
  });
}

export async function revokeInvitationAction(invitationId: string, path: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => revokeInvitation(tx, invitationId));
    revalidatePath(path);
  });
}

// ── Teams inside a client account (the "team" data scope) ───────────────────────────

/** Creates or edits a team: its name and exactly who is on it (checkboxes named memberIds). RLS: users.manage_users. */
export async function saveTeamAction(subAccountId: string, teamId: string | null, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    const memberIds = form.getAll("memberIds").filter((v): v is string => typeof v === "string" && v.length > 0);
    await asUser((tx) => saveTeam(tx, { agencyId: ctx.agency.id, subAccountId }, { id: teamId, name: formText(form, "name"), memberIds }));
    revalidatePath(`/s/${subAccountId}/team`);
    return { message: teamId ? "Team saved." : "Team added." };
  });
}

export async function deleteTeamAction(subAccountId: string, teamId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => deleteTeam(tx, subAccountId, teamId));
    revalidatePath(`/s/${subAccountId}/team`);
  });
}
