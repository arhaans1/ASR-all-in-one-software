"use server";

import { getDatabase, withService } from "@asr/db";
import { acceptSuperAdminInvite, activateAllOpenInvitations, addSuperAdmin, cancelSuperAdminInvite, removeSuperAdmin, renewSuperAdminInvite, superAdminInviteEmail, adminCreateAgency, archiveAgency, restoreAgency, updateAgency, UserFacingError, inviteToAgency, ownerClose, ownerOpen, savePlatformTaxProfile, sendPlatformEmail, setAgencyPlan, setAiAgentAgency, setAiLeadCheckAgency, setNotetakerAgency, setPlatformAgency, AI_AGENT_PRODUCT_KEYS, aiAgentAgencies } from "@asr/core";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { addedState, addToTeam } from "@/lib/add-to-team";
import { appUrl } from "@/lib/app-url";
import { asUser, requireSuperAdmin, requireUser } from "@/lib/session";
import { accountHome } from "@/lib/account-home";

/** Super admin: create an agency with its owner, in one step. */
export async function createAgencyWithOwnerAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    const name = formText(form, "name");
    const slug = formText(form, "slug") || undefined;
    const ownerEmail = formText(form, "ownerEmail");
    const ownerPhone = formText(form, "ownerPhone");
    const token = await asUser(async (tx, user) => {
      const agencyId = await adminCreateAgency(tx, { name, slug });
      const invite = await inviteToAgency(tx, { agencyId, userId: user.sub }, { email: ownerEmail, phone: ownerPhone, role: "owner" });
      return invite.token;
    });
    const added = await addToTeam({ token, email: ownerEmail, phone: ownerPhone, name: formText(form, "ownerName"), agency: { name }, accountName: null, addedBy: "ASR Media Pro", platformEmail: true });
    revalidatePath("/admin");
    const state = addedState(ownerEmail, added);
    return { ...state, message: `Agency "${name}" created. ${state.message}` };
  });
}

/**
 * Super admin: everyone invited to a team before who hasn't accepted yet goes on it now (docs/ARCHITECTURE.md
 * "Invitations not accepted yet"). Safe to run again; a long list stops after 20 seconds and says how many are left.
 */
export async function activateInvitationsAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    const r = await activateAllOpenInvitations((fn) => withService(getDatabase(), fn), { expired: formText(form, "expired") === "yes" });
    revalidatePath("/admin");
    if (!r.activated && r.failed) throw new UserFacingError("That didn't work just now. Try again in a minute.");
    const parts = [`${r.activated} ${r.activated === 1 ? "person is" : "people are"} on their team now.`];
    if (r.failed) parts.push(`${r.failed} didn't work; try again.`);
    if (r.left) parts.push(`${r.left} still to do; run it again.`);
    return { message: parts.join(" ") };
  });
}

/** Super admin: move an agency to another plan (limits apply immediately). */
export async function setAgencyPlanAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) => setAgencyPlan(tx, agencyId, formText(form, "plan")));
    revalidatePath("/admin");
  });
}

/** Super admin: whether an agency can use the meeting notetaker (docs/NOTETAKER.md "Who may use it"). */
export async function setNotetakerAgencyAction(agencyId: string, on: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) => setNotetakerAgency(tx, agencyId, on));
    revalidatePath("/admin");
    return { message: on ? "Notetaker turned on. The agency now picks its accounts in Agency settings." : "Notetaker turned off for this agency and its accounts." };
  });
}

/** Super admin: whether an agency can use the forms' AI answer check (docs/FORMS.md "Who may use it"). */
export async function setAiLeadCheckAgencyAction(agencyId: string, on: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) => setAiLeadCheckAgency(tx, agencyId, on));
    revalidatePath("/admin");
    return { message: on ? "AI answer check turned on. The agency now picks its subaccounts in Agency settings." : "AI answer check turned off for this agency and its subaccounts." };
  });
}

/** Super admin: which AI agents an agency can use (docs/AI-BRAIN.md "Who may use it"). */
export async function setAiAgentAgencyAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser(async (tx) => {
      const now = (await aiAgentAgencies(tx)).get(agencyId);
      for (const p of AI_AGENT_PRODUCT_KEYS) {
        const on = form.get(p) != null;
        if (on !== (now?.[p] ?? false)) await setAiAgentAgency(tx, agencyId, p, on);
      }
    });
    revalidatePath("/admin");
    return { message: "Saved. The agency picks its accounts in AI settings → AI agents." };
  });
}

/** Super admin: an agency's name and branding (logo, colour). The URL name stays. */
export async function updateAgencyAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) => updateAgency(tx, agencyId, { name: formText(form, "name"), logoUrl: formText(form, "logoUrl"), primaryColor: formText(form, "primaryColor") }));
    revalidatePath("/admin");
    revalidatePath(`/agency/${agencyId}`, "layout");
    return { message: "Agency saved." };
  });
}

/** Super admin: archive an agency (typed name). Restorable for 7 days, then purged. */
export async function archiveAgencyAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) => archiveAgency(tx, agencyId, formText(form, "confirm")));
    revalidatePath("/admin");
    return { message: "Agency deleted. You can restore it for 7 days." };
  });
}

export async function restoreAgencyAction(agencyId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) => restoreAgency(tx, agencyId));
    revalidatePath("/admin");
    return { message: "Agency restored." };
  });
}

/** Super admin: checks platform email (Resend) by sending a test to yourself. */
export async function sendTestEmailAction(_: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    const user = await requireUser();
    if (!user.email) throw new UserFacingError("Your account has no email address.");
    const id = await sendPlatformEmail({
      to: user.email,
      subject: "Test email from ASR Media Pro",
      text: `This is a test of platform email (invitations).\n\nIt was sent through Resend from ${process.env.EMAIL_FROM || "ASR Media Pro <noreply@asrmediapro.com>"}.\n\nApp address: ${await appUrl()}`,
    }).catch((error: Error) => {
      throw new UserFacingError(error.message.slice(0, 300));
    });
    if (!id) throw new UserFacingError("Platform email isn't set up: add RESEND_API_KEY in Vercel and redeploy.");
    return { message: `Sent to ${user.email}. Check your inbox (and spam).` };
  });
}

/**
 * Platform owner: open an agency (or one of its client accounts) without a support grant. The
 * database checks the owner role and logs the visit with the owner as the actor (app.owner_open).
 */
export async function ownerOpenAction(agencyId: string, _: ActionState, form: FormData): Promise<ActionState> {
  const subAccountId = formText(form, "subAccountId") || null;
  const result = await runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) => ownerOpen(tx, agencyId, subAccountId, formText(form, "reason") || undefined));
  });
  if (result?.ok) redirect(subAccountId ? accountHome(subAccountId) : `/agency/${agencyId}`);
  return result;
}

/** Platform owner: end one of their visits early. */
export async function ownerCloseAction(grantId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) => ownerClose(tx, grantId));
    revalidatePath("/admin");
  });
}

/** Platform owner: ASR's GST details for invoices to agencies (RLS lets only the owner save them). */
export async function savePlatformTaxAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) =>
      savePlatformTaxProfile(tx, {
        gstin: formText(form, "gstin"),
        legalName: formText(form, "legalName"),
        address: formText(form, "address"),
        hsnSac: formText(form, "hsnSac"),
        gstRate: formText(form, "gstRate") || 18,
        invoicePrefix: formText(form, "invoicePrefix") || "ASR",
      }),
    );
    revalidatePath("/admin/gst");
  });
}

/** Super admin: mark (or unmark) the platform's own agency. Its sign-in emails always look like ASR Media Pro's. */
export async function setPlatformAgencyAction(agencyId: string, on: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSuperAdmin();
    await asUser((tx) => setPlatformAgency(tx, agencyId, on));
    revalidatePath(`/admin/agencies/${agencyId}`);
  });
}

function inviterName(me: { email?: string; user_metadata?: { full_name?: unknown } }): string | null {
  const name = me.user_metadata?.full_name;
  return typeof name === "string" && name.trim() ? name.trim() : (me.email ?? null);
}

/** Email a super admin invite link through platform email; the link is also returned so it can be copied. */
async function emailSuperAdminInvite(email: string, token: string, invitedBy: string | null): Promise<{ link: string; sent: boolean }> {
  const link = `${await appUrl()}/admin/join/${token}`;
  const sent = await sendPlatformEmail(superAdminInviteEmail({ to: email, link, invitedBy })).catch((error) => {
    console.error("super admin invite email failed", error);
    return null;
  });
  return { link, sent: Boolean(sent) };
}

/** Super admins: add someone by email. With no team account yet, they get an invite link by email. */
export async function addSuperAdminAction(_: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const me = await requireUser();
    const result = await asUser((tx) => addSuperAdmin(tx, formText(form, "email"), formText(form, "phone")));
    revalidatePath("/admin/super-admins");
    if (result.status === "added") return { message: "Added. They're a super admin now." };
    const { link, sent } = await emailSuperAdminInvite(result.email, result.token, inviterName(me));
    return { link, message: sent ? `They don't have an account yet, so the invitation was emailed to ${result.email}. The link is also here:` : `They don't have an account yet. Send them this link:` };
  }, "superAdminAdd");
}

/** Super admins: a new link for an open invite (the old one stops working), emailed again. */
export async function resendSuperAdminInviteAction(inviteId: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    const me = await requireUser();
    const { email, token } = await asUser((tx) => renewSuperAdminInvite(tx, inviteId));
    revalidatePath("/admin/super-admins");
    const { link, sent } = await emailSuperAdminInvite(email, token, inviterName(me));
    return { link, message: sent ? `Sent again to ${email}. The new link is also here:` : `Send them this new link:` };
  }, "superAdminResend");
}

export async function cancelSuperAdminInviteAction(inviteId: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => cancelSuperAdminInvite(tx, inviteId));
    revalidatePath("/admin/super-admins");
  }, "superAdminCancel");
}

export async function removeSuperAdminAction(userId: string, _: ActionState, __: FormData): Promise<ActionState> {
  return runAction(async () => {
    await asUser((tx) => removeSuperAdmin(tx, userId));
    revalidatePath("/admin/super-admins");
  }, "superAdminRemove");
}

/** The invited person accepts a super admin invite (signed in with the invited email). */
export async function acceptSuperAdminInviteAction(token: string, _: ActionState, __: FormData): Promise<ActionState> {
  const result = await runAction(async () => {
    await asUser((tx) => acceptSuperAdminInvite(tx, token));
  }, "superAdminAccept");
  if (result?.ok) redirect("/admin");
  return result;
}
