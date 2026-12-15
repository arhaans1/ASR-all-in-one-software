import "server-only";
import { canManage, visibleModules, type MemberPortal } from "@asr/core";
import { notFound, redirect } from "next/navigation";
import { learningPortals } from "@/lib/learning-portal";
import { requireSubAccount, type SubAccountContext } from "@/lib/session";

export type LearningAccess = SubAccountContext & {
  /** The Courses module (courses.view). */
  courses: boolean;
  /** The Community module (community.view). */
  community: boolean;
  /** An account admin: creates courses and groups and changes the area's settings. */
  manager: boolean;
  /** The community (member portal) being worked on (docs/MULTI-PORTAL.md "In the CRM"): picked, else the first. */
  portal: MemberPortal;
  /** All of the account's communities, the first one first. */
  portals: MemberPortal[];
};

/**
 * The "Courses & Community" area (docs/COURSES.md "Courses & Community area"): open with either module; each tab
 * follows its own. Locked by the plan (both): the upgrade page. Neither: not found.
 */
export async function requireLearning(subAccountId: string): Promise<LearningAccess> {
  const ctx = await requireSubAccount(subAccountId);
  const visible = visibleModules(ctx.level, ctx.modules);
  const courses = visible.some((m) => m.key === "courses");
  const community = visible.some((m) => m.key === "community");
  if (!courses && !community) {
    if (ctx.features.courses === "locked") redirect(`/s/${subAccountId}/upgrade?feature=courses`);
    if (ctx.features.community === "locked") redirect(`/s/${subAccountId}/upgrade?feature=community`);
    notFound();
  }
  const { portal, portals } = await learningPortals(subAccountId);
  return { ...ctx, courses, community, manager: canManage(ctx.level), portal, portals };
}
