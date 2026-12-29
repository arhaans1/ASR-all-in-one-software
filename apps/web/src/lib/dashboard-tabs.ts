import "server-only";
import { loadClientWorkspace, seesClientSide, visibleModules } from "@asr/core";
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

/** The client's own people (owners and admins too) see the client side; the agency team sees the team side. */
export const isClientView = (ctx: SubAccountContext) => seesClientSide(ctx);

/** The onboarding / project tabs: people with Client onboarding or Projects in this account; 404 otherwise. */
export async function requireWorkspace(subAccountId: string) {
  const ctx = await requireSubAccount(subAccountId);
  if (!dashboardTabs(ctx).includes("project")) notFound();
  return ctx;
}

/**
 * The account's workspace (funnel type, project, onboarding), read once per request as the signed-in person. Steps the
 * Library already covers (files the team put straight into Logos, Coach Images, ...) are ticked on the way.
 */
export const loadWorkspace = cache((subAccountId: string, projectId: string | null = null) => asUser((tx, user) => loadClientWorkspace(tx, subAccountId, projectId, user.sub)));
