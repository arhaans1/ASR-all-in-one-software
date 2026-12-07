import "server-only";
import { getClientWorkspace, visibleModules } from "@asr/core";
import { notFound } from "next/navigation";
import { cache } from "react";
import type { DashboardTabKey } from "@/components/dashboard/tabs";
import { asUser, requireSubAccount, type SubAccountContext } from "./session";

/** Same rule as app.media_can: these modules open the media library (Space). */
const MEDIA_MODULES = ["project_studio", "funnels", "conversations", "automations", "social", "meta_ads"];

/**
 * The Dashboard tabs this person sees (docs/ONBOARDING-REVAMP.md §2). Onboarding and Project overview follow the
 * Client onboarding and Projects modules (the client has the first, the team the second).
 */
export function dashboardTabs(ctx: SubAccountContext): DashboardTabKey[] {
  const keys = visibleModules(ctx.level, ctx.modules).map((m) => m.key as string);
  const workspace = keys.includes("onboarding") || keys.includes("projects");
  const space = keys.includes("onboarding") || keys.some((k) => MEDIA_MODULES.includes(k));
  return ["dashboard", ...(workspace ? (["onboarding", "project"] as const) : []), ...(space ? (["space"] as const) : [])];
}

/** The client's own people see the client side (no Projects module); the agency team sees the team side. */
export const isClientView = (ctx: SubAccountContext) => ctx.level === "user" && !ctx.modules.includes("projects");
export const canOpenMedia = (ctx: SubAccountContext) => visibleModules(ctx.level, ctx.modules).some((m) => MEDIA_MODULES.includes(m.key));

/** The onboarding / project tabs: people with Client onboarding or Projects in this account; 404 otherwise. */
export async function requireWorkspace(subAccountId: string) {
  const ctx = await requireSubAccount(subAccountId);
  if (!dashboardTabs(ctx).includes("project")) notFound();
  return ctx;
}

/** Space: the team through the media library's modules, the client through Client onboarding; 404 otherwise. */
export async function requireSpace(subAccountId: string) {
  const ctx = await requireSubAccount(subAccountId);
  if (!dashboardTabs(ctx).includes("space")) notFound();
  return ctx;
}

/** The account's workspace (funnel type, project, onboarding), read once per request as the signed-in person. */
export const loadWorkspace = cache((subAccountId: string, projectId: string | null = null) => asUser((tx) => getClientWorkspace(tx, subAccountId, projectId)));
