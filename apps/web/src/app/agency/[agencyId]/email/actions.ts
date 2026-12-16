"use server";

import { addAgencySendingDomain, authEmailBrand, authEmailStatus, removeAgencySendingDomain, sendAuthTestEmail, setAgencyDefaultSendingDomain, setSendingDomainReplies, UserFacingError, verifyAgencySendingDomainNow } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { appUrl } from "@/lib/app-url";
import { asUser, requireRealUser, assertAgencySection } from "@/lib/session";

const path = (agencyId: string) => `/agency/${agencyId}/email`;

async function requireDomainManager(agencyId: string) {
  const ctx = await assertAgencySection(agencyId, "email");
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
    const { result: r, reply, domain } = await verifyAgencySendingDomainNow(asUser, (fn) => withService(getDatabase(), fn), agencyId, domainId);
    revalidatePath(path(agencyId));
    if (r.error) throw new UserFacingError(r.error);
    if (reply?.error && r.status === "verified") throw new UserFacingError(`${domain?.domain ?? "The domain"} is verified. Replies: ${reply.error}`);
    if (r.status === "verified" && reply?.status === "verified") return { message: `${domain?.domain ?? "The domain"} and its reply address are verified.` };
    if (r.status === "verified") return { message: `${domain?.domain ?? "The domain"} is verified. Use it for your client accounts below.` };
    return { message: "Not verified yet. DNS changes can take a few minutes to a few hours; we keep checking." };
  }, "verifyAgencySendingDomain");
}

export async function setAgencyDomainRepliesAction(agencyId: string, domainId: string, on: boolean, _prev: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireDomainManager(agencyId);
    const r = await asUser((tx) => setSendingDomainReplies(tx, "agency", domainId, on));
    revalidatePath(path(agencyId));
    return { message: r.on ? `Add the reply records below. Once they're verified, replies come back to ${r.replyDomain}.` : "Replies come back to the platform's reply address again." };
  }, "setAgencySendingDomainReplies");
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

/** A sample sign-in email to the owner's own address, sent the way their people get them. */
export async function sendSignInTestAction(agencyId: string, _prev: ActionState, _form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireDomainManager(agencyId);
    const user = await requireRealUser();
    if (!user.email) throw new UserFacingError("Your account has no email address.");
    const status = await asUser((tx) => authEmailStatus(tx, agencyId));
    if (!status) throw new UserFacingError("Agency not found.");
    // Like real delivery: from the agency's domain only when white label with SES; otherwise its look from
    // app.auth_email_brand (as its members get it) from the platform's address. The owner check above ran first.
    const own = status.branded && status.sesReady;
    const brand = own ? status.brand : await withService(getDatabase(), (tx) => authEmailBrand(tx, { agencyId }));
    const r = await sendAuthTestEmail({ to: user.email, kind: "magiclink", agencyName: status.brand.name, brand, domain: own ? status.sendingDomain : null, origin: own && status.appDomain ? `https://${status.appDomain}` : await appUrl() });
    if (!r.id) throw new UserFacingError("Nothing could send it: email isn't set up yet.");
    return { message: `Sent to ${user.email}${r.from ? ` from ${r.from}` : ""}.` };
  }, "sendSignInTest");
}
