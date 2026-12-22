"use server";

import {
  addDomain,
  checkClientDomain,
  connectClientDomain,
  disconnectClientDomain,
  domainDnsReady,
  listDomains,
  removeDomain,
  removeRedirect,
  saveRedirect,
  setDomainHomePage,
  setDomainSiteSettings,
  setRobotsTxt,
  setDomainStatus,
} from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { asUser, requireSubAccount } from "@/lib/session";

const path = (subAccountId: string) => `/s/${subAccountId}/pages/domains`;

export async function addDomainAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    const added = await asUser((tx) => addDomain(tx, { agencyId: ctx.agency.id, subAccountId }, formText(form, "hostname"), formText(form, "homePageId") || null));
    // Register it with the host for automatic HTTPS, and www. with a root domain (outside the database transaction).
    const check = await connectClientDomain(asUser, added.hostname);
    if (check) await asUser((tx) => setDomainStatus(tx, subAccountId, added.id, check));
    revalidatePath(path(subAccountId));
    return { message: check && domainDnsReady(check.status) ? `${added.hostname} added. ${check.detail ?? "It's connected."}` : `${added.hostname} added. Now add the DNS record shown.` };
  });
}

export async function checkDomainAction(subAccountId: string, domainId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    const domain = (await asUser((tx) => listDomains(tx, subAccountId))).find((d) => d.id === domainId);
    if (!domain) return;
    const check = await checkClientDomain(asUser, domain);
    if (!check) return { message: "Automatic checks aren't set up yet; the domain works once its DNS record is in place." };
    await asUser((tx) => setDomainStatus(tx, subAccountId, domainId, check));
    revalidatePath(path(subAccountId));
    return { message: check.status === "active" ? "Connected. Your pages are live on this domain." : (check.detail ?? "Still waiting for DNS.") };
  });
}

export async function setHomePageAction(subAccountId: string, domainId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => setDomainHomePage(tx, subAccountId, domainId, formText(form, "homePageId") || null));
    revalidatePath(path(subAccountId));
  });
}

export async function removeDomainAction(subAccountId: string, domainId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    const removed = await asUser((tx) => removeDomain(tx, subAccountId, domainId));
    if (removed) await disconnectClientDomain(asUser, removed.hostname);
    revalidatePath(path(subAccountId));
  });
}

const domainPath = (subAccountId: string, domainId: string) => `${path(subAccountId)}/${domainId}`;

export async function saveRedirectAction(subAccountId: string, domainId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await requireSubAccount(subAccountId);
    await asUser((tx, user) =>
      saveRedirect(tx, { agencyId: ctx.agency.id, subAccountId, userId: user.sub }, { domainId, path: formText(form, "path"), target: formText(form, "target"), permanent: form.get("temporary") !== "1" }),
    );
    revalidatePath(domainPath(subAccountId, domainId));
  });
}

export async function removeRedirectAction(subAccountId: string, domainId: string, redirectId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => removeRedirect(tx, subAccountId, redirectId));
    revalidatePath(domainPath(subAccountId, domainId));
  });
}

export async function saveRobotsAction(subAccountId: string, domainId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => setRobotsTxt(tx, subAccountId, domainId, String(form.get("robots") ?? "")));
    revalidatePath(domainPath(subAccountId, domainId));
  });
}

export async function saveSiteSettingsAction(subAccountId: string, domainId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await requireSubAccount(subAccountId);
    await asUser((tx) => setDomainSiteSettings(tx, subAccountId, domainId, { notFoundPageId: formText(form, "notFoundPageId") || null, faviconUrl: formText(form, "faviconUrl") || null }));
    revalidatePath(domainPath(subAccountId, domainId));
  });
}
