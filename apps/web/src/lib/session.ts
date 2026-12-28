import "server-only";
import {
  canSeeAgencySection,
  NO_AGENCY_SECTION,
  UserFacingError,
  type AgencySectionId,
  isSupportStaff,
  getAgencyAccess,
  getAgencyHubAccess,
  getSubAccountAccess,
  isModuleKey,
  isPlatformAdmin,
  onboardingLockAllows,
  onboardingHoldFor, onboardingLockHref,
  loadShellData,
  resolveImpersonation,
  visibleModules,
  type ImpersonationState,
  type AgencyAccess,
  type ModuleKey,
  type SubAccountAccess,
} from "@asr/core";
import { mfaRequired } from "@asr/core/two-factor";
import { getDatabase, withUser, type UserClaims, type UserTx } from "@asr/db";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { REQUEST_PATH_HEADER } from "./hosts";
import { safeNext } from "./safe-next";
import { getClaimsFast } from "./supabase/jwks";
import { createSupabaseServerClient } from "./supabase/server";

/** The "log in as" session cookie (the session id; the database decides whether it's live). */
export const IMPERSONATION_COOKIE = "asr_view_as";

// People without an authenticator app, remembered per session (not per person: a new sign-in right after adding an
// authenticator must still ask for the code) for a minute per server instance.
const noFactorCache = new Map<string, number>();

/**
 * Two-step sign-in (docs/ARCHITECTURE.md "Two-step sign-in"): a password-level session of someone with an authenticator
 * app confirms a code before anything is shown. Checked here, next to the database, rather than in the proxy, which runs
 * at the edge far from it.
 */
async function needsSecondStep(claims: UserClaims): Promise<boolean> {
  if (claims.aal === "aal2") return false;
  const key = `${claims.sub}:${claims.session_id ?? ""}`;
  const until = noFactorCache.get(key);
  if (until && until > Date.now()) return false;
  const required = await withUser(getDatabase(), claims, (tx) => mfaRequired(tx));
  if (!required) {
    if (noFactorCache.size > 10_000) noFactorCache.clear();
    noFactorCache.set(key, Date.now() + 60_000);
  }
  return required;
}

/** Verified claims of the person actually signed in, or a redirect to /login (or to the sign-in code). Cached per request. */
export const requireRealUser = cache(async (): Promise<UserClaims> => {
  const supabase = await createSupabaseServerClient();
  const { data } = await getClaimsFast(supabase.auth);
  const claims = data?.claims as UserClaims | undefined;
  if (!claims?.sub) redirect("/login");
  if (await needsSecondStep(claims)) {
    // Back to where they were going afterwards (an AI app's OAuth consent, say); the proxy names it.
    const next = safeNext((await headers()).get(REQUEST_PATH_HEADER));
    redirect(next === "/" ? "/auth/mfa" : `/auth/mfa?next=${encodeURIComponent(next)}`);
  }
  return claims;
});

/** The live "log in as" session of the signed-in person, if any (checked in the database every request). */
export const getImpersonation = cache(async (): Promise<ImpersonationState | null> => {
  const id = (await cookies()).get(IMPERSONATION_COOKIE)?.value;
  if (!id) return null;
  const real = await requireRealUser();
  return withUser(getDatabase(), real, (tx) => resolveImpersonation(tx, id));
});

/**
 * Who requests run as: the signed-in person, or, during "log in as", the person they're viewing as
 * (with the session id in the claims so the database checks it and records the real actor).
 */
export const requireUser = cache(async (): Promise<UserClaims> => {
  const real = await requireRealUser();
  const imp = await getImpersonation();
  return imp ? { ...real, sub: imp.targetUserId, email: imp.targetEmail ?? undefined, imp: imp.sessionId, user_metadata: { full_name: imp.targetName } } : real;
});

/** Run database work as the person actually signed in (starting or ending "log in as"). */
export async function asRealUser<T>(fn: (tx: UserTx, user: UserClaims) => Promise<T>): Promise<T> {
  const user = await requireRealUser();
  return withUser(getDatabase(), user, (tx) => fn(tx, user));
}

/**
 * The client account whose page (or server action) this request is, from the address the proxy names. Only a hint that makes
 * big accounts' reads faster (withUser's `pageAccount`); what the person may see is still decided by the database.
 */
const pageAccount = cache(async (): Promise<string | undefined> => {
  let path: string | null = null;
  try {
    path = (await headers()).get(REQUEST_PATH_HEADER);
  } catch {
    // No request around it (a test, a script): no hint.
  }
  return /^\/s\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[/?]|$)/i.exec(path ?? "")?.[1];
});

/**
 * Run database work as the signed-in user. Row-level security applies to everything inside,
 * so a query can never return another tenant's rows.
 */
export async function asUser<T>(fn: (tx: UserTx, user: UserClaims) => Promise<T>): Promise<T> {
  const user = await requireUser();
  return withUser(getDatabase(), user, (tx) => fn(tx, user), await pageAccount());
}

export type SubAccountContext = SubAccountAccess & { userId: string };

/** Loads the sub-account and the user's level in it; 404s if they can't open it. */
export const requireSubAccount = cache(async (subAccountId: string): Promise<SubAccountContext> => {
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) notFound();
  const access = await asUser((tx, user) => getSubAccountAccess(tx, user.sub, subAccountId));
  if (!access) notFound();
  // Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock"): the client's own people only reach the Onboarding
  // tab, Team Chat and the Library until onboarding is complete. The proxy names the page asked for (server actions post to their page); the
  // database refuses the rest of the account's data to them either way (app.can, 1208).
  if (access.onboardingLocked && !onboardingLockAllows((await headers()).get(REQUEST_PATH_HEADER) ?? "", subAccountId)) {
    redirect(onboardingLockHref(subAccountId));
  }
  const user = await requireUser();
  return { ...access, userId: user.sub };
});

/**
 * A page of one agency section (docs/HIERARCHY.md "Agency sections"): without its key, the agency's "You don't have
 * access" page instead. Server actions and route handlers use {@link assertAgencySection}.
 */
/** An agency page of one section (docs/HIERARCHY.md "Agency sections"): without it, the "You don't have access" page. */
export async function requireAgencySection(agencyId: string, section: AgencySectionId | AgencySectionId[]) {
  const ctx = await requireAgencyHub(agencyId);
  if (![section].flat().some((s) => canSeeAgencySection(ctx, s))) redirect(`/agency/${agencyId}/no-access`);
  return ctx;
}

/** The same for a section's server actions: they refuse with a message instead. Pass several when any of them will do. */
export async function assertAgencySection(agencyId: string, section: AgencySectionId | AgencySectionId[]) {
  const ctx = await requireAgencyHub(agencyId);
  if (![section].flat().some((s) => canSeeAgencySection(ctx, s))) throw new UserFacingError(NO_AGENCY_SECTION);
  return ctx;
}

/**
 * My profile and the person's own connections (calendars, Zoom, Google) while every account they're in is locked until
 * onboarding is complete (docs/ONBOARDING-REVAMP.md "Onboarding lock"): sent to Onboarding with the note instead.
 */
export async function requireNotOnboardingHeld(): Promise<void> {
  const held = await asUser((tx, user) => onboardingHoldFor(tx, user.sub));
  if (held) redirect(onboardingLockHref(held));
}

/** Like requireSubAccount, but also requires a module permission (hidden modules 404). */
export async function requireModule(subAccountId: string, module: ModuleKey): Promise<SubAccountContext> {
  const ctx = await requireSubAccount(subAccountId);
  // Locked by the plan: shown with an upgrade prompt. Hidden or not permitted: not found.
  if (ctx.features[module] === "locked") redirect(`/s/${subAccountId}/upgrade?feature=${module}`);
  const allowed = visibleModules(ctx.level, ctx.modules).some((m) => m.key === module);
  if (!isModuleKey(module) || !allowed) notFound();
  return ctx;
}

/** Modules that opened the media library before the Library (same list as app.media_can). */
const MEDIA_MODULES: string[] = ["project_studio", "funnels", "conversations", "automations", "social", "meta_ads"];

/**
 * The Library (docs/ONBOARDING-REVAMP.md §4), same rule as app.library_can: the media library's modules, the Media
 * permission (media.view), or Client onboarding (the client's people).
 */
export function canUseLibrary(ctx: SubAccountAccess): boolean {
  if (ctx.features.media === "hidden") return false;
  return visibleModules(ctx.level, ctx.modules).some((m) => MEDIA_MODULES.includes(m.key) || m.key === "onboarding") || ctx.permissions.includes("media.view");
}

export async function requireMediaLibrary(subAccountId: string): Promise<SubAccountContext> {
  const ctx = await requireSubAccount(subAccountId);
  if (!canUseLibrary(ctx)) notFound();
  return ctx;
}

/** Loads the agency and the user's role in it (owner, staff or platform admin); 404s otherwise. */
export const requireAgency = cache(async (agencyId: string): Promise<AgencyAccess & { userId: string }> => {
  if (!/^[0-9a-f-]{36}$/i.test(agencyId)) notFound();
  const user = await requireUser();
  const access = await asUser((tx) => getAgencyAccess(tx, user.sub, agencyId));
  if (!access) notFound();
  return { ...access, userId: user.sub };
});

/**
 * {@link requireAgency}, or for the agency's team assigned to some client accounts only, a Client Hub-only access
 * (`assigned`: canSeeAgencySection lets them open "chat" and nothing else; docs/COMM-HUB.md "Who sees which clients").
 * The agency's frame and the section checks use this; pages that call requireAgency directly stay agency-wide.
 */
export const requireAgencyHub = cache(async (agencyId: string): Promise<AgencyAccess & { userId: string }> => {
  if (!/^[0-9a-f-]{36}$/i.test(agencyId)) notFound();
  const user = await requireUser();
  const access = await asUser((tx) => getAgencyHubAccess(tx, user.sub, agencyId));
  if (!access) notFound();
  return { ...access, userId: user.sub };
});

/**
 * The app frame's data (workspace switcher, user menu, theme), once per request. Layouts call
 * {@link preloadShellData} first so it loads at the same time as their own access check.
 */
export const getShellData = cache(async () => {
  const user = await requireUser();
  return { user, ...(await asUser((tx) => loadShellData(tx, user.sub))) };
});

/** Start loading the app frame's data now (errors surface where it's used). */
export function preloadShellData(): void {
  getShellData().catch(() => undefined);
}

/**
 * Start a page's data load now, while its access check runs, and await it after the check:
 * `const data = startLoading(asUser(...)); const ctx = await requireModule(...); ... await data()`.
 * Row-level security applies to the early load as well, and nothing is shown before the check passes;
 * a failed load surfaces only when awaited, so the check's 404 or redirect still wins.
 */
export function startLoading<T>(load: Promise<T>): () => Promise<T> {
  load.catch(() => undefined);
  return () => load;
}

/**
 * Super-admin pages: the admin check and the page's data in one transaction (one transaction instead
 * of two); anyone else gets a 404 and the page's queries don't run.
 */
export async function asSuperAdmin<T>(fn: (tx: UserTx, user: UserClaims) => Promise<T>): Promise<T> {
  const result = await asUser(async (tx, user) => ((await isPlatformAdmin(tx)) ? { value: await fn(tx, user) } : null));
  if (!result) notFound();
  return result.value;
}

/**
 * Support pages (help articles, the support inbox; docs/SUPPORT.md): platform owners, admins and support staff
 * (app.is_support_staff). Anyone else gets a 404 and the page's queries don't run.
 */
export async function asSupportStaff<T>(fn: (tx: UserTx, user: UserClaims) => Promise<T>): Promise<T> {
  const result = await asUser(async (tx, user) => ((await isSupportStaff(tx)) ? { value: await fn(tx, user) } : null));
  if (!result) notFound();
  return result.value;
}

export const isSuperAdmin = cache(async (): Promise<boolean> => asUser((tx) => isPlatformAdmin(tx)));

export async function requireSuperAdmin(): Promise<void> {
  if (!(await isSuperAdmin())) notFound();
}

/** Can people create their own agency at sign-up? Off by default: agencies are created by the super admin. */
export function agencySignupAllowed(): boolean {
  return process.env.ALLOW_AGENCY_SIGNUP === "true";
}
