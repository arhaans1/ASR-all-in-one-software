"use server";

import { addDomain, checkClientDomain, connectClientDomain, disconnectClientDomain, domainDnsReady, listDomains, portalRouteTag, removeDomain, setDomainStatus, setPortalSlug, sslJustTried, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { purgePublicCache } from "@/lib/public-cache";
import { asUser } from "@/lib/session";
import { requireLearning } from "../access";

// The member portal's own domain (docs/COURSES.md "Portal domain"): account admins, as the person (RLS: domains_write,
// and domains_select_portal so admins without Pages & websites see it).
const path = (subAccountId: string) => `/s/${subAccountId}/learning/domain`;

async function admin(subAccountId: string) {
  const ctx = await requireLearning(subAccountId);
  if (!ctx.manager) throw new UserFacingError("Only account admins can change the portal's domain.");
  return ctx;
}

async function portalDomain(subAccountId: string, domainId: string) {
  // A portal domain of any of the account's communities (each has at most one; docs/MULTI-PORTAL.md).
  const d = (await asUser((tx) => listDomains(tx, subAccountId))).find((x) => x.id === domainId && x.purpose === "portal");
  return d ?? null;
}

export async function addPortalDomainAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await admin(subAccountId);
    // For the community being worked on (docs/MULTI-PORTAL.md "In the CRM").
    const added = await asUser((tx) => addDomain(tx, { agencyId: ctx.agency.id, subAccountId, portalId: ctx.portal.id }, formText(form, "hostname"), null, "portal"));
    // Registered with the host for automatic HTTPS, outside the database transaction (as Pages → Domains does).
    const check = await connectClientDomain(asUser, added.hostname);
    if (check) await asUser((tx) => setDomainStatus(tx, subAccountId, added.id, check));
    revalidatePath(path(subAccountId));
    return { message: check && domainDnsReady(check.status) ? `${added.hostname} added. ${check.detail ?? "It's connected."}` : `${added.hostname} added. Now add the DNS record shown.` };
  });
}

/** `force`: "Try again now", which asks for the SSL certificate at once (docs/FUNNELS.md "Connecting a domain"). */
export async function checkPortalDomainAction(subAccountId: string, domainId: string, force: boolean, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await admin(subAccountId);
    const d = await portalDomain(subAccountId, domainId);
    if (!d) return;
    const check = await checkClientDomain(asUser, d, { forceCertIssue: force === true });
    if (!check) return { message: "Automatic checks aren't set up yet; the domain works once its DNS record is in place." };
    await asUser((tx) => setDomainStatus(tx, subAccountId, domainId, check));
    revalidatePath(path(subAccountId));
    if (check.status === "active") return { message: check.detail ?? "Connected. Your portal is live on this domain." };
    if (force === true && sslJustTried(d)) return { message: "We asked for the certificate just now. Give it a minute, then try again." };
    return { message: check.detail ?? "Still waiting for DNS." };
  });
}

export async function removePortalDomainAction(subAccountId: string, domainId: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    await admin(subAccountId);
    if (!(await portalDomain(subAccountId, domainId))) return;
    const removed = await asUser((tx) => removeDomain(tx, subAccountId, domainId));
    if (removed) await disconnectClientDomain(asUser, removed.hostname);
    revalidatePath(path(subAccountId));
  });
}

/**
 * The portal's address name (docs/COURSES.md "Portal address"): <app address>/learn/<name> instead of the account's id;
 * empty goes back to the id. The proxy's cached answers for the old name, the new one and the id are purged.
 */
export async function setPortalSlugAction(subAccountId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await admin(subAccountId);
    const portalId = ctx.portal.id;
    const { slug, old } = await asUser((tx) => setPortalSlug(tx, { agencyId: ctx.agency.id, subAccountId, portalId }, formText(form, "slug")));
    purgePublicCache([portalId, ...(old ? [old] : []), ...(slug ? [slug] : [])].map(portalRouteTag));
    revalidatePath(path(subAccountId));
    revalidatePath(`/s/${subAccountId}/learning`);
    return { message: slug ? `Saved. Your portal's link now ends with /learn/${slug}; old links keep working.` : "Saved. Your portal's link uses its code again." };
  });
}
