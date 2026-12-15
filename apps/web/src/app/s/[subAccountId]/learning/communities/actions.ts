"use server";

import { createMemberPortal, domainCacheTag, listDomains, portalRouteTag, portalSlug, renameMemberPortal, setMemberPortalStatus, UserFacingError } from "@asr/core";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { formText, runAction, type ActionState } from "@/lib/actions";
import { portalPickCookie } from "@/lib/learning-portal";
import { purgePublicCache } from "@/lib/public-cache";
import { asUser } from "@/lib/session";
import { requireLearning } from "../access";

// The Communities tab (docs/MULTI-PORTAL.md "In the CRM"): the account's member portals. Account admins add, rename,
// archive and restore them (RLS: portals_write); anyone in the area picks the one they work on.
const area = (sub: string) => `/s/${sub}/learning`;

async function admin(sub: string) {
  const ctx = await requireLearning(sub);
  if (!ctx.manager) throw new UserFacingError("Only account admins can change communities.");
  return ctx;
}

async function pick(sub: string, portalId: string) {
  (await cookies()).set(portalPickCookie(sub, portalId));
  revalidatePath(area(sub), "layout");
}

export async function createPortalAction(sub: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await admin(sub);
    const portal = await asUser((tx) => createMemberPortal(tx, { agencyId: ctx.agency.id, subAccountId: sub, userId: ctx.userId }, formText(form, "name")));
    await pick(sub, portal.id);
    return { message: `${portal.name} added. You're working on it now: set its branding, address and courses.` };
  });
}

export async function renamePortalAction(sub: string, portalId: string, _: ActionState, form: FormData): Promise<ActionState> {
  return runAction(async () => {
    await admin(sub);
    const portal = await asUser((tx) => renameMemberPortal(tx, sub, portalId, formText(form, "name")));
    revalidatePath(area(sub), "layout");
    return { message: `Renamed to ${portal.name}.` };
  });
}

/** Archive or restore: its addresses and domain stop (or start) opening, so the proxy's cached answers go. */
export async function setPortalStatusAction(sub: string, portalId: string, status: "active" | "archived", _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    const ctx = await admin(sub);
    const { portal, slug, hosts } = await asUser(async (tx) => ({
      portal: await setMemberPortalStatus(tx, sub, portalId, status),
      slug: await portalSlug(tx, portalId),
      hosts: (await listDomains(tx, sub)).filter((d) => d.portalId === portalId).map((d) => d.hostname),
    }));
    purgePublicCache([portalRouteTag(portalId), ...(slug ? [portalRouteTag(slug)] : []), ...hosts.map(domainCacheTag)]);
    if (status === "archived" && ctx.portal.id === portalId) await pick(sub, sub);
    revalidatePath(area(sub), "layout");
    return { message: status === "archived" ? `${portal.name} is archived. Its portal doesn't open any more; restore it any time.` : `${portal.name} is back. Its portal opens again.` };
  });
}

/** Picks the community the area shows (a view choice only). */
export async function pickPortalAction(sub: string, portalId: string): Promise<void> {
  const ctx = await requireLearning(sub);
  const portal = ctx.portals.find((p) => p.id === portalId && p.status === "active");
  if (portal) await pick(sub, portal.id);
}
