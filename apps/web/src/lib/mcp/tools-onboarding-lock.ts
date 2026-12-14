import "server-only";
import { getOnboardingLock, setOnboardingLock, UserFacingError } from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

/**
 * Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock"): a managed client account can keep its client's own
 * logins on the Onboarding tab until onboarding is complete. Runs as the person under RLS; app.set_onboarding_lock
 * checks who may change it.
 */
export function onboardingLockTools(tool: ToolFn, ctx: McpCtx) {
  const state = async (subAccountId: string) => {
    const s = await ctx.as((tx) => getOnboardingLock(tx, subAccountId));
    if (!s) throw new UserFacingError("Client account not found.");
    return {
      lock: s.lock,
      lockable: s.lockable,
      lockedForClient: s.lock === "locked" && s.lockable,
      onboardingCompletedAt: s.completedAt,
      url: `${ctx.origin}/s/${subAccountId}/dashboard/onboarding`,
    };
  };

  tool(
    "get_onboarding_lock",
    "Whether a client account is locked until onboarding is complete: lock 'locked' keeps the client's own logins on the Onboarding tab (the agency team always sees everything) " +
      "until they submit the onboarding form with every required step done; 'open' doesn't. Also when the client finished onboarding. Managed client accounts only (lockable).",
    { sub_account_id: z.uuid().optional() },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      return state(a.scope.subAccountId);
    },
  );

  tool(
    "set_onboarding_lock",
    "Lock a managed client account until onboarding is complete (lock 'locked'), or open it (lock 'open', which also unlocks a locked account by hand). " +
      "Locking needs 'Create client accounts' at the agency; unlocking also works for the agency team's people who edit projects there. " +
      "The account opens by itself once the client submits the onboarding form with every required step done, and the team gets an alert. Ask the user first.",
    { sub_account_id: z.uuid().optional(), lock: z.enum(["open", "locked"]) },
    async ({ sub_account_id, lock }) => {
      const a = await ctx.account(sub_account_id);
      await ctx.as((tx) => setOnboardingLock(tx, a.scope.subAccountId, lock));
      return state(a.scope.subAccountId);
    },
  );
}
