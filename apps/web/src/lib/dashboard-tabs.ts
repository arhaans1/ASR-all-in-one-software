import "server-only";
import { getClientWorkspace, visibleModules } from "@asr/core";
import { notFound } from "next/navigation";
import { cache } from "react";
import type { DashboardTabKey } from "@/components/dashboard/tabs";
import { asUser, canUseLibrary, requireSubAccount, type SubAccountContext } from "./session";

/**
 * The Dashboard tabs this person sees (docs/ONBOARDING-REVAMP.md §2). Onboarding and Project overview follow the
 * Client onboarding and Projects modules (the client has the first, the team the second), in accounts the agency
 * manages only: a self-managed account has neither (§6).
 */
export function dashboardTabs(ctx: SubAccountContext): DashboardTabKey[] {
  const keys = visibleModules(ctx.level, ctx.modules).map((m) => m.key as string);
  const workspace = ctx.subAccount.management !== "self" && (keys.includes("onboarding") || keys.includes("projects"));
  // The Library is one page, /media, in the sidebar (no Dashboard tab of its own any more).
  return ["dashboard", ...(workspace ? (["onboarding", "project"] as const) : [])];
}

/** Whether the Library's image picker can open (Docs uses it): the same rule as the Library itself. */
export const canOpenMedia = (ctx: SubAccountContext) => canUseLibrary(ctx);

/** The client's own people see the client side (no Projects module); the agency team sees the team side. */
export const isClientView = (ctx: SubAccountContext) => ctx.level === "user" && !ctx.modules.includes("projects");

/** The onboarding / project tabs: people with Client onboarding or Projects in this account; 404 otherwise. */
export async function requireWorkspace(subAccountId: string) {
  const ctx = await requireSubAccount(subAccountId);
  if (!dashboardTabs(ctx).includes("project")) notFound();
  return ctx;
}

/** The account's workspace (funnel type, project, onboarding), read once per request as the signed-in person. */
export const loadWorkspace = cache((subAccountId: string, projectId: string | null = null) => asUser((tx) => getClientWorkspace(tx, subAccountId, projectId)));
