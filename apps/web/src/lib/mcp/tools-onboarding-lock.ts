import "server-only";
import { getAgencyAccess, getAgencyOnboardingVideo, getOnboardingLock, setAgencyOnboardingVideo, setOnboardingLock, UserFacingError } from "@asr/core";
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

  // Onboarding video (docs/ONBOARDING-REVAMP.md "Onboarding video"): the agency's explainer for locked accounts.
  const agencyVideo = async (agencyId: string) => {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access) throw new UserFacingError("You aren't in that agency.");
    const v = await ctx.as((tx) => getAgencyOnboardingVideo(tx, agencyId));
    return { clientDeliverySetUp: v.started, videoUrl: v.url, settingsUrl: `${ctx.origin}/agency/${agencyId}/client-delivery` };
  };

  tool(
    "get_onboarding_video",
    "An agency's onboarding video: the explainer that plays over the app (blurred behind) the first time a client signs in to an account locked until onboarding is complete, " +
      "with a 'Continue to onboarding' button under it. Null videoUrl: no video (they go straight to the onboarding form).",
    { agency_id: z.uuid() },
    async ({ agency_id }) => agencyVideo(agency_id),
    { readOnly: true },
  );

  tool(
    "set_onboarding_video",
    "Set or clear an agency's onboarding video (Agency → Client delivery → Onboarding video; needs 'Client delivery setup' and client delivery started). " +
      "video_url: a YouTube, Vimeo, Loom or Bunny link, a public Google Drive video, or the url of a video in the agency's own account's Library (pick_library_media); null or empty removes it.",
    { agency_id: z.uuid(), video_url: z.string().max(2000).nullable() },
    async ({ agency_id, video_url }) => {
      await agencyVideo(agency_id);
      try {
        await ctx.as((tx) => setAgencyOnboardingVideo(tx, agency_id, video_url));
      } catch (error) {
        if (error instanceof z.ZodError) throw new UserFacingError(error.issues.map((i) => i.message).join("; "));
        throw error;
      }
      return agencyVideo(agency_id);
    },
  );
}
