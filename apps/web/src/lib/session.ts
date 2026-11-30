import "server-only";
import { getSubAccountAccess, isModuleKey, visibleModules, type ModuleKey, type SubAccountAccess } from "@asr/core";
import { getDatabase, withUser, type UserClaims, type UserTx } from "@asr/db";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { createSupabaseServerClient } from "./supabase/server";

/** Verified claims of the signed-in user, or a redirect to /login. Cached per request. */
export const requireUser = cache(async (): Promise<UserClaims> => {
  const supabase = await createSupabaseServerClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) redirect("/login");
  return claims as UserClaims;
});

/**
 * Run database work as the signed-in user. Row-level security applies to everything inside,
 * so a query can never return another tenant's rows.
 */
export async function asUser<T>(fn: (tx: UserTx, user: UserClaims) => Promise<T>): Promise<T> {
  const user = await requireUser();
  return withUser(getDatabase(), user, (tx) => fn(tx, user));
}

export type SubAccountContext = SubAccountAccess & { userId: string };

/** Loads the sub-account and the user's level in it; 404s if they can't open it. */
export const requireSubAccount = cache(async (subAccountId: string): Promise<SubAccountContext> => {
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) notFound();
  const access = await asUser((tx, user) => getSubAccountAccess(tx, user.sub, subAccountId));
  if (!access) notFound();
  const user = await requireUser();
  return { ...access, userId: user.sub };
});

/** Like requireSubAccount, but also requires a module permission (hidden modules 404). */
export async function requireModule(subAccountId: string, module: ModuleKey): Promise<SubAccountContext> {
  const ctx = await requireSubAccount(subAccountId);
  const allowed = visibleModules(ctx.level, ctx.modules).some((m) => m.key === module);
  if (!isModuleKey(module) || !allowed) notFound();
  return ctx;
}
