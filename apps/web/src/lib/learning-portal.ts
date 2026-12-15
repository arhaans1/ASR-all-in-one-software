import "server-only";
import { listMemberPortals, setPortalScope, type MemberPortal } from "@asr/core";
import type { UserTx } from "@asr/db";
import { cookies } from "next/headers";
import { cache } from "react";
import { asUser } from "@/lib/session";

/**
 * The community (member portal) the team is working on in Courses & Community (docs/MULTI-PORTAL.md "In the CRM"),
 * remembered per account in a cookie on the account's own path. Only a choice of view: every read and write still
 * goes through the person's own RLS.
 */
export const PORTAL_PICK_COOKIE = "asr_cc_portal";

export const portalPickCookie = (subAccountId: string, portalId: string) => ({
  name: PORTAL_PICK_COOKIE,
  value: portalId,
  path: `/s/${subAccountId}`,
  httpOnly: true,
  sameSite: "lax" as const,
  maxAge: 60 * 60 * 24 * 365,
});

/** The account's portals and the picked one (an active portal; else the first). */
export const learningPortals = cache(async (subAccountId: string): Promise<{ portals: MemberPortal[]; portal: MemberPortal }> => {
  const portals = await asUser((tx) => listMemberPortals(tx, subAccountId));
  const picked = (await cookies()).get(PORTAL_PICK_COOKIE)?.value;
  const first = portals.find((p) => p.first) ?? { id: subAccountId, name: "Main community", status: "active" as const, position: 0, first: true, createdAt: new Date(0) };
  const portal = portals.find((p) => p.id === picked && p.status === "active") ?? first;
  return { portals: portals.length ? portals : [first], portal };
});

/**
 * As the signed-in person (RLS), with the transaction scoped to one portal: lists and counts that filter with
 * app.in_portal (courses, groups, members, overview, share links) show that portal's only.
 */
export function asPortalUser<T>(portalId: string, fn: (tx: UserTx) => Promise<T>): Promise<T> {
  return asUser(async (tx) => {
    await setPortalScope(tx, portalId);
    return fn(tx);
  });
}
