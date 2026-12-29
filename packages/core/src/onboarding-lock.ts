import { projects, projectTasks, subAccounts, type UserTx } from "@asr/db";
import { and, eq, inArray, notInArray, sql } from "drizzle-orm";
import { syncIntakeSteps } from "./client-intake";
import { INTAKE_UPLOADS } from "./client-intake-form";
import { getClientWorkspace } from "./client-workspace";
import { guarded } from "./permissions";
import { FINISHED_PROJECT_STATUSES } from "./project-templates";

/**
 * Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock"): a managed client account can keep its client's own
 * logins on the Onboarding tab, Team Chat and the Library until onboarding is complete. The database enforces it
 * (app.can refuses every permission but Client onboarding's to them, 1208; that one also opens the Library,
 * app.library_can); the app sends every other page of the account to the Onboarding tab with
 * {@link ONBOARDING_LOCK_NOTE}. The agency's team always sees everything.
 */

export type OnboardingLock = "open" | "locked";
export const ONBOARDING_LOCK_NOTE = "Complete your onboarding first to continue.";

/** Where a locked client is sent: the Onboarding tab, with the note. */
export const onboardingLockHref = (subAccountId: string) => `/s/${subAccountId}/dashboard/onboarding?locked=1`;

/**
 * Whether a locked client may open this path of the account: the Onboarding tab (and its old address), Team Chat
 * (docs/COMM-HUB.md) and the Library's one page (`/media`, whose folders are in the query; nothing under it) only.
 * Docs, sheets and Help wait too. Paths outside the account's pages (API routes, other places) aren't the page guard's to judge; the database
 * still refuses their data, and My profile has its own check ({@link onboardingHoldFor}).
 */
export function onboardingLockAllows(path: string, subAccountId: string): boolean {
  const p = path.split(/[?#]/)[0]!.replace(/\/+$/, "");
  const base = `/s/${subAccountId}`;
  if (p !== base && !p.startsWith(`${base}/`)) return true;
  const rest = p.slice(base.length);
  if (rest === "/media") return true;
  return ["/dashboard/onboarding", "/onboarding", "/team-chat"].some((a) => rest === a || rest.startsWith(`${a}/`));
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
 * "Edit client accounts" (or "Create client accounts", for a new account); opening also works for the team's people who edit projects there (app.set_onboarding_lock).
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

/**
 * The client account's workspace for the Dashboard tabs. When reading it caught steps up (the files were already in
 * the Library), onboarding finishes too if that completed it, so a locked account opens without a re-upload.
 */
export async function loadClientWorkspace(tx: UserTx, subAccountId: string, projectId?: string | null, readerId?: string | null) {
  const ws = await getClientWorkspace(tx, subAccountId, projectId, readerId);
  if (ws.caughtUp.length && ws.intake.status === "submitted" && ws.onboardingDone) {
    await tx.transaction((sp) => completeOnboarding(sp, subAccountId)).catch((error: unknown) => console.error("completeOnboarding after catch-up failed", (error as Error)?.message));
  }
  return ws;
}

const UPLOAD_STEPS = [...new Set(Object.values(INTAKE_UPLOADS).map((u) => u.step))];

/**
 * After a file is added to or moved in the Library (the app or MCP): when the account still has an onboarding file
 * step to do (logo, photos, testimonials), the steps catch up with the Library and onboarding finishes if that
 * completed it. One small read otherwise. Never fails the Library change itself.
 */
export async function syncOnboardingFiles(tx: UserTx, subAccountId: string): Promise<{ ticked: string[]; unlocked: boolean }> {
  try {
    return await tx.transaction(async (sp) => {
      const [open] = await sp
        .select({ id: projectTasks.id })
        .from(projectTasks)
        .innerJoin(projects, eq(projects.id, projectTasks.projectId))
        .where(and(eq(projectTasks.subAccountId, subAccountId), eq(projectTasks.owner, "client"), eq(projectTasks.done, false), inArray(projectTasks.taskKey, UPLOAD_STEPS), notInArray(projects.status, [...FINISHED_PROJECT_STATUSES])))
        .limit(1);
      if (!open) return { ticked: [], unlocked: false };
      const ticked = await syncIntakeSteps(sp, subAccountId);
      if (!ticked.length) return { ticked, unlocked: false };
      const { unlocked } = await sp.transaction((inner) => completeOnboarding(inner, subAccountId)).catch(() => ({ unlocked: false }));
      return { ticked, unlocked };
    });
  } catch (error) {
    console.error("onboarding file sync failed", (error as Error)?.message);
    return { ticked: [], unlocked: false };
  }
}

/**
 * Whether this person is held by onboarding locks everywhere they work, and if so the account to send them to: no
 * agency-wide membership, not platform staff, and every client account they're in is locked until onboarding is
 * complete. Then My profile (its sections and the calendar, Zoom and Google connections) waits too, so the client has
 * nothing to do but onboarding (docs/ONBOARDING-REVAMP.md "Onboarding lock"). Someone who also works in an open account
 * or an agency keeps My profile. Their own rows (RLS).
 */
export async function onboardingHoldFor(tx: UserTx, userId: string): Promise<string | null> {
  const [row] = await tx.execute<{ agency_wide: boolean | null; platform: boolean; accounts: number; locked: number; first: string | null }>(sql`
    select bool_or(m.sub_account_id is null) as agency_wide,
      app.is_platform_admin() as platform,
      (count(s.id))::int as accounts,
      (count(s.id) filter (where s.onboarding_lock = 'locked' and s.kind = 'client' and s.management = 'managed'))::int as locked,
      (array_agg(s.id order by s.created_at) filter (where s.onboarding_lock = 'locked' and s.kind = 'client' and s.management = 'managed'))[1]::text as first
    from public.memberships m
    left join public.sub_accounts s on s.id = m.sub_account_id and s.deleted_at is null
    where m.user_id = ${userId} and m.status = 'active'`);
  if (!row || row.agency_wide || row.platform || row.accounts === 0 || row.locked < row.accounts) return null;
  return row.first;
}
