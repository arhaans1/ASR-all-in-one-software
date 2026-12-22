"use server";

import { listPortalMembers, normalPortalMember, portalMemberFilters, PREVIEW_NEW_MEMBER, PREVIEW_SAMPLE_MEMBER, UserFacingError } from "@asr/core";
import { redirect } from "next/navigation";
import { requestOrigin } from "@/lib/actions";
import { startPortalPreview } from "@/lib/learn-preview";
import { asPortalUser } from "@/lib/learning-portal";
import { portalBase, portalIdOf } from "@/lib/portal-base";
import { teamPortalLogin } from "@/lib/team-portal";

// "Preview as member" from inside the portal (docs/COURSES.md "Preview as member"). Everything here is read as the team
// member signed in to the app (RLS), never with the portal's own session, so they only find people they can already see.

export type PreviewMatch = { contactId: string; name: string; email: string | null };

/** Members whose name or email matches, for the header's preview menu. */
export async function previewSearchAction(sub: string, q: string): Promise<PreviewMatch[]> {
  const query = typeof q === "string" ? q.trim().slice(0, 60) : "";
  if (query.length < 2 || !(await teamPortalLogin(sub))) return [];
  const { members } = await asPortalUser(await portalIdOf(sub), (tx) => listPortalMembers(tx, sub, portalMemberFilters.parse({ q: query })));
  return members.filter((m) => !m.team).slice(0, 8).map((m) => ({ contactId: m.contactId, name: m.name, email: m.email }));
}

/**
 * Opens this page as a normal member ("member"; the sample member while the portal has none, on the leaderboard, where its
 * progress, level and badges are), someone brand new ("new") or one member by id; Exit comes back here.
 */
export async function previewAsAction(sub: string, who: string, path: "" | "/leaderboard"): Promise<{ error: string } | undefined> {
  if (!(await teamPortalLogin(sub))) return { error: "Sign in to the app first." };
  const portalId = await portalIdOf(sub);
  const to = path === "/leaderboard" ? path : "";
  let url: string;
  try {
    const contactId = who === "new" ? PREVIEW_NEW_MEMBER : who === "member" ? ((await asPortalUser(portalId, (tx) => normalPortalMember(tx, sub))) ?? PREVIEW_SAMPLE_MEMBER) : who;
    const secure = (await requestOrigin()).startsWith("https:");
    url = await startPortalPreview(sub, contactId, contactId === PREVIEW_SAMPLE_MEMBER ? "/leaderboard" : to, `${await portalBase(sub)}${to}`, secure, portalId);
  } catch (error) {
    if (error instanceof UserFacingError) return { error: error.message };
    throw error;
  }
  redirect(url);
}
