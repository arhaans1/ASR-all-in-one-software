"use server";

import { addSendingDomain, canManage, removeSendingDomain, saveEmailInbound, saveEmailSettings, sendTestEmail, setSendingDomainReplies, UserFacingError, verifySendingDomainNow } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

const path = (sub: string) => `/s/${sub}/settings/email`;

async function requireAdmin(subAccountId: string) {
  const ctx = await requireModule(subAccountId, "conversations");
  if (!canManage(ctx.level)) throw new UserFacingError("Only admins can change email settings.");
  return ctx;
}

export async function saveEmailSettingsAction(subAccountId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) =>
      saveEmailSettings(tx, subAccountId, {
        provider: formText(form, "provider") === "custom_smtp" ? "custom_smtp" : "builtin_ses",
        domainId: formText(form, "domainId"),
        fromLocal: formText(form, "fromLocal"),
        fromName: formText(form, "fromName"),
        replyTo: formText(form, "replyTo"),
        physicalAddress: formText(form, "physicalAddress"),
      }),
    );
    revalidatePath(path(subAccountId));
    return { message: "Email settings saved." };
  }, "saveEmailSettings");
}

export async function saveEmailInboundAction(subAccountId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => saveEmailInbound(tx, subAccountId, { enabled: form.get("enabled") === "on", forwardTo: formText(form, "forwardTo"), createContacts: form.get("createContacts") === "on" }));
    revalidatePath(path(subAccountId));
    return { message: "Reply settings saved." };
  }, "saveEmailInbound");
}

export async function addDomainAction(subAccountId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireAdmin(subAccountId);
    await asUser((tx) => addSendingDomain(tx, { agencyId: ctx.agency.id, subAccountId, userId: ctx.userId }, formText(form, "domain")));
    revalidatePath(path(subAccountId));
    return { message: "Domain added. Now add the DNS records below; emails switch to it once it's verified." };
  }, "addSendingDomain");
}

export async function verifyDomainAction(subAccountId: string, domainId: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    const { result: r, domain } = await verifySendingDomainNow(asUser, (fn) => withService(getDatabase(), fn), subAccountId, domainId);
    revalidatePath(path(subAccountId));
    if (r.status === "verified" && domain?.inUse) return { message: `${domain.domain} is verified. Emails now go out from it.` };
    if (r.status === "verified") return { message: `${domain?.domain ?? "The domain"} is verified.` };
    if (r.error) throw new UserFacingError(r.error);
    return { message: "Not verified yet. DNS changes can take a few minutes to a few hours; we keep checking." };
  }, "verifySendingDomain");
}

export async function removeDomainAction(subAccountId: string, domainId: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    await asUser((tx) => removeSendingDomain(tx, subAccountId, domainId));
    revalidatePath(path(subAccountId));
    return { message: "Domain removed." };
  }, "removeSendingDomain");
}

export async function setDomainRepliesAction(subAccountId: string, domainId: string, on: boolean, _prev: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    const r = await asUser((tx) => setSendingDomainReplies(tx, "account", domainId, on));
    revalidatePath(path(subAccountId));
    return { message: r.on ? `Add the reply records below. Once they're verified, replies come back to ${r.replyDomain}.` : "Replies come back to the platform's reply address again." };
  }, "setSendingDomainReplies");
}

export async function sendTestEmailAction(subAccountId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireAdmin(subAccountId);
    const r = await sendTestEmail((fn) => withService(getDatabase(), fn), subAccountId, formText(form, "to"));
    revalidatePath(path(subAccountId));
    return { message: `Test email sent from ${r.from}.` };
  }, "sendTestEmail");
}
