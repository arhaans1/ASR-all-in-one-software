"use server";

import {
  canManage,
  inviteToAgency,
  inviteToSubAccount,
  removeAgencyMember,
  removeSubAccountMember,
  renewInvitation,
  revokeInvitation,
  setAgencyMemberRole,
  updateSubAccountMember,
  UserFacingError,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, requestOrigin, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireAgency, requireSubAccount } from "@/lib/session";

const inviteLink = async (token: string) => `${await requestOrigin()}/invite/${token}`;
const checkedModules = (form: FormData) => form.getAll("modules").filter((m): m is string => typeof m === "string");

async function requireAgencyOwner(agencyId: string) {
  const ctx = await requireAgency(agencyId);
  if (ctx.role === "staff") throw new UserFacingError("Only agency owners can manage the agency team.");
  return ctx;
}

async function requireSubAccountManager(subAccountId: string) {
  const ctx = await requireSubAccount(subAccountId);
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can manage this team.");
  return ctx;
}

// ── Agency team ─────────────────────────────────────────────────────────────────────

export async function inviteAgencyMemberAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireAgencyOwner(agencyId);
    const { token } = await asUser((tx) =>
      inviteToAgency(tx, { agencyId, userId: ctx.userId }, {
        email: formText(form, "email"),
        role: formText(form, "role") === "owner" ? "owner" : "staff",
      }),
    );
    revalidatePath(`/agency/${agencyId}/team`);
    return { link: await inviteLink(token), message: "Invitation created." };
  });
}

export async function setAgencyRoleAction(agencyId: string, userId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAgencyOwner(agencyId);
    const role = formText(form, "role") === "owner" ? "owner" : "staff";
    await asUser((tx) => setAgencyMemberRole(tx, agencyId, userId, role));
    revalidatePath(`/agency/${agencyId}/team`);
    return { message: "Saved." };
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

export async function inviteSubAccountMemberAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccountManager(subAccountId);
    const { token } = await asUser((tx) =>
      inviteToSubAccount(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, {
        email: formText(form, "email"),
        role: formText(form, "role") === "admin" ? "admin" : "user",
        modules: checkedModules(form) as never,
      }),
    );
    revalidatePath(`/s/${subAccountId}/team`);
    return { link: await inviteLink(token), message: "Invitation created." };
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
    await requireSubAccountManager(subAccountId);
    await asUser((tx) => removeSubAccountMember(tx, subAccountId, userId));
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

export async function revokeInvitationAction(invitationId: string, path: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => revokeInvitation(tx, invitationId));
    revalidatePath(path);
  });
}
