"use server";

import { listPortalMembers, portalMemberFilters, PREVIEW_NEW_MEMBER } from "@asr/core";
import { redirect } from "next/navigation";
import { requestOrigin } from "@/lib/actions";
import { startPortalPreview } from "@/lib/learn-preview";
import { asUser } from "@/lib/session";
import { requireLearning } from "./access";

export type ViewAsMatch = { contactId: string; name: string; email: string | null; team: boolean };

/**
 * "View as" (docs/COURSES.md "Preview as member"): members whose name or email matches, read as the team member (RLS),
 * so they only find people they can already see in this account.
 */
export async function viewAsSearchAction(sub: string, q: string): Promise<ViewAsMatch[]> {
  await requireLearning(sub);
  const query = q.trim();
  if (query.length < 2) return [];
  const { members } = await asUser((tx) => listPortalMembers(tx, sub, portalMemberFilters.parse({ q: query })));
  return members.slice(0, 8).map((m) => ({ contactId: m.contactId, name: m.name, email: m.email, team: m.team }));
}

/** Opens the portal as this member (or, with "new", as someone with nothing yet), read only, back to the area after. */
export async function viewAsAction(sub: string, contactId: string): Promise<void> {
  await requireLearning(sub);
  const origin = await requestOrigin();
  const who = contactId === "new" ? PREVIEW_NEW_MEMBER : contactId;
  redirect(await startPortalPreview(sub, who, "", `/s/${sub}/learning`, origin.startsWith("https:")));
}
