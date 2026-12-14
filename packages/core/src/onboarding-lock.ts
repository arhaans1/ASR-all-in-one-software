import { subAccounts, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { getClientWorkspace } from "./client-workspace";
import { guarded } from "./permissions";

/**
 * Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock"): a managed client account can keep its client's own
 * logins on the Onboarding tab until onboarding is complete. The database enforces it (app.can refuses every
 * permission but Client onboarding's to them, 1208); the app sends every other page of the account to the Onboarding
 * tab with {@link ONBOARDING_LOCK_NOTE}. The agency's team always sees everything.
 */

export type OnboardingLock = "open" | "locked";
export const ONBOARDING_LOCK_NOTE = "Complete your onboarding first to continue.";

/** Where a locked client is sent: the Onboarding tab, with the note. */
export const onboardingLockHref = (subAccountId: string) => `/s/${subAccountId}/dashboard/onboarding?locked=1`;

/**
 * Whether a locked client may open this path of the account: the Onboarding tab (and its old address) and Help. Paths
 * outside the account's pages (API routes, other places) aren't the page guard's to judge; the database still refuses
 * their data.
 */
export function onboardingLockAllows(path: string, subAccountId: string): boolean {
  const p = path.split(/[?#]/)[0]!.replace(/\/+$/, "");
  const base = `/s/${subAccountId}`;
  if (p !== base && !p.startsWith(`${base}/`)) return true;
  const rest = p.slice(base.length);
  return ["/dashboard/onboarding", "/onboarding", "/help"].some((a) => rest === a || rest.startsWith(`${a}/`));
}

export type OnboardingLockState = {
  lock: OnboardingLock;
  /** When the client first finished onboarding (intake submitted, every required step done), if they have. */
  completedAt: string | null;
  /** Only managed client accounts can be locked. */
  lockable: boolean;
};

/** The account's lock setting (anyone who can open the account reads its row; RLS). */
export async function getOnboardingLock(tx: UserTx, subAccountId: string): Promise<OnboardingLockState | null> {
  const [row] = await tx
    .select({ lock: subAccounts.onboardingLock, completedAt: subAccounts.onboardingCompletedAt, kind: subAccounts.kind, management: subAccounts.management })
    .from(subAccounts)
    .where(eq(subAccounts.id, subAccountId));
  if (!row) return null;
  return { lock: row.lock as OnboardingLock, completedAt: row.completedAt?.toISOString() ?? null, lockable: row.kind === "client" && row.management === "managed" };
}

/**
 * The agency's team locks the account until onboarding is complete, or opens it (unlocks by hand). Locking needs
 * "Create client accounts"; opening also works for the team's people who edit projects there (app.set_onboarding_lock).
 */
export async function setOnboardingLock(tx: UserTx, subAccountId: string, lock: OnboardingLock): Promise<void> {
  await guarded(() => tx.execute(sql`select app.set_onboarding_lock(${subAccountId}::uuid, ${lock})`));
}

/**
 * Called after the client submits the onboarding form or ticks a step: once the intake is submitted and every
 * required step on the checklist is done, the account opens (if it was locked), the completion is kept and the team
 * is alerted (app.complete_onboarding, which checks the intake and the project's onboarding tasks again). Nothing
 * happens before that, or again after it.
 */
export async function completeOnboarding(tx: UserTx, subAccountId: string): Promise<{ complete: boolean; unlocked: boolean }> {
  const ws = await getClientWorkspace(tx, subAccountId);
  if (ws.intake.status !== "submitted" || !ws.onboardingDone) return { complete: false, unlocked: false };
  const [row] = await guarded(() => tx.execute<{ r: { complete: boolean; unlocked: boolean } }>(sql`select app.complete_onboarding(${subAccountId}::uuid) as r`));
  return row?.r ?? { complete: false, unlocked: false };
}
