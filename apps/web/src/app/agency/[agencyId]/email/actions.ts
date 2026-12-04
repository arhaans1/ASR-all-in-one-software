"use server";

import { addAgencySendingDomain, checkSendingDomain, defaultSes, listAgencySendingDomains, removeAgencySendingDomain, setAgencyDefaultSendingDomain, UserFacingError } from "@asr/core";
import { getDatabase, withService, type UserTx } from "@asr/db";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireAgency } from "@/lib/session";

const path = (agencyId: string) => `/agency/${agencyId}/email`;

async function requireDomainManager(agencyId: string) {
  const ctx = await requireAgency(agencyId);
  if (!ctx.permissions.includes("white_label.manage")) throw new UserFacingError("Only the agency owner can change sending domains.");
  return ctx;
}

export async function addAgencyDomainAction(agencyId: string, _prev: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireDomainManager(agencyId);
    await asUser((tx) => addAgencySendingDomain(tx, { agencyId, userId: ctx.userId }, formText(form, "domain")));
    revalidatePath(path(agencyId));
    return { message: "Domain added. Now add the DNS records below." };
  }, "addAgencySendingDomain");
}

export async function verifyAgencyDomainAction(agencyId: string, domainId: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireDomainManager(agencyId);
    const domain = (await asUser((tx) => listAgencySendingDomains(tx, agencyId))).find((d) => d.id === domainId);
    if (!domain) throw new UserFacingError("Domain not found.");
    const ses = defaultSes();
    if (!ses) throw new UserFacingError("The built-in email service isn't set up yet.");
    const r = await withService(getDatabase(), (tx: UserTx) => checkSendingDomain(tx, domain.id, domain.domain, ses, "agency"));
    revalidatePath(path(agencyId));
    if (r.status === "verified") return { message: `${domain.domain} is verified. Use it for your client accounts below.` };
    if (r.error) throw new UserFacingError(r.error);
    return { message: "Not verified yet. DNS changes can take a few minutes to a few hours; we keep checking." };
  }, "verifyAgencySendingDomain");
}

export async function removeAgencyDomainAction(agencyId: string, domainId: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireDomainManager(agencyId);
    await asUser((tx) => removeAgencySendingDomain(tx, agencyId, domainId));
    revalidatePath(path(agencyId));
    return { message: "Domain removed. Client accounts that used it send from the platform's shared domain again." };
  }, "removeAgencySendingDomain");
}

export async function setAgencyDefaultDomainAction(agencyId: string, domainId: string | null, _prev: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireDomainManager(agencyId);
    await asUser((tx) => setAgencyDefaultSendingDomain(tx, agencyId, domainId));
    revalidatePath(path(agencyId));
    return { message: domainId ? "Client accounts now send from this domain." : "Client accounts now send from the platform's shared domain." };
  }, "setAgencyDefaultSendingDomain");
}
