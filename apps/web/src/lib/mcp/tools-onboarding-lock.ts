import "server-only";
import { ALERT_EMAILS_MAX, attachIntakeQuestionFile, cleanAlertEmails, completeOnboarding, getAgencyAccess, getAgencyAlertEmails, getAgencyOnboardingVideo, getOnboardingLock, onboardingVideoTakesPoster, setAgencyAlertEmails, setAgencyOnboardingVideo, setOnboardingLock, UserFacingError } from "@asr/core";
import { z } from "zod";
import { requireModuleAccess } from "./access";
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
    "Whether a client account is locked until onboarding is complete: lock 'locked' keeps the client's own logins on the Onboarding tab, Team Chat and the Library (the agency team always sees everything) " +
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
      "Locking needs 'Edit client accounts' (or 'Create client accounts') at the agency; unlocking also works for the agency team's people who edit projects there. " +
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
    return { clientDeliverySetUp: v.started, videoUrl: v.url, posterUrl: v.posterUrl, posterShown: onboardingVideoTakesPoster(v.url), settingsUrl: `${ctx.origin}/agency/${agencyId}/client-delivery` };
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
      "video_url: a YouTube, Vimeo, Loom or Bunny link, a public Google Drive video, or the url of a video in the agency's own account's Library (pick_library_media); null or empty removes it. " +
      "poster_url (optional): an https image shown before a video file (Library or Google Drive) starts playing, e.g. an image from the agency's own account's Library; " +
      "YouTube, Vimeo, Loom and Bunny show their own thumbnail. Leave it out to keep the current poster; null or empty removes it.",
    { agency_id: z.uuid(), video_url: z.string().max(2000).nullable(), poster_url: z.string().max(2000).nullable().optional() },
    async ({ agency_id, video_url, poster_url }) => {
      await agencyVideo(agency_id);
      try {
        await ctx.as((tx) => setAgencyOnboardingVideo(tx, agency_id, video_url, poster_url));
      } catch (error) {
        if (error instanceof z.ZodError) throw new UserFacingError(error.issues.map((i) => i.message).join("; "));
        throw error;
      }
      return agencyVideo(agency_id);
    },
  );

  tool(
    "attach_onboarding_file",
    "Put a file on one of the agency's own file questions in the client's onboarding form (section_key and question_key from get_onboarding_form, where kind is 'file'). " +
      "Upload the file to the account's Library first (upload_media for images and videos, upload_library_file for PDF, Word, PowerPoint or Excel) and pass its id as file_id. " +
      "It must be a type the question takes (accept) and the question must have room (maxFiles). The form's completion and onboarding steps catch up. Remove it again with remove_onboarding_file.",
    { sub_account_id: z.uuid().optional(), file_id: z.uuid(), section_key: z.string().min(1).max(64), question_key: z.string().min(1).max(64) },
    async ({ sub_account_id, file_id, section_key, question_key }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "onboarding");
      const r = await ctx.as(async (tx) => {
        const res = await attachIntakeQuestionFile(tx, a.scope, { fileId: file_id, section: section_key, field: question_key });
        // A step it ticked may finish onboarding (a locked account then opens).
        if (res.ticked.length) await completeOnboarding(tx, a.scope.subAccountId);
        return res;
      });
      return {
        file: { id: r.file.id, section_key: r.file.section, question_key: r.file.field, name: r.file.name, mime: r.file.mime },
        completion: r.completion,
        stepsTicked: r.ticked,
        url: `${ctx.origin}/s/${a.scope.subAccountId}/dashboard/onboarding`,
      };
    },
  );

  // Agency settings → Alert emails (docs/ONBOARDING-REVAMP.md "Intake submitted alert").
  const alertEmails = async (agencyId: string) => {
    const access = await ctx.as((tx) => getAgencyAccess(tx, ctx.userId, agencyId));
    if (!access) throw new UserFacingError("You aren't in that agency.");
    const s = await ctx.as((tx) => getAgencyAlertEmails(tx, agencyId));
    return {
      emails: s.emails,
      alwaysSentTo: s.supportEmail ?? "the agency owners' sign-in emails",
      max: ALERT_EMAILS_MAX,
      settingsUrl: `${ctx.origin}/agency/${agencyId}/settings#alert-emails`,
    };
  };

  tool(
    "get_agency_alert_emails",
    "An agency's alert emails: extra addresses emailed when something needs the agency's attention, such as a client submitting their onboarding form. " +
      "Those emails always go to the agency's own address too (alwaysSentTo: its support email, else its owners). The team also gets these in the app's bell (list_my_alerts).",
    { agency_id: z.uuid() },
    async ({ agency_id }) => alertEmails(agency_id),
    { readOnly: true },
  );

  tool(
    "set_agency_alert_emails",
    `Change an agency's alert emails (Agency settings → Alert emails). Agency owners only. Pass emails to replace the whole list, or add / remove for single addresses (up to ${ALERT_EMAILS_MAX}; ` +
      "addresses are trimmed and lower-cased, repeats dropped). Returns the saved list.",
    {
      agency_id: z.uuid(),
      emails: z.array(z.string().max(254)).max(50).optional(),
      add: z.array(z.string().max(254)).max(50).optional(),
      remove: z.array(z.string().max(254)).max(50).optional(),
    },
    async ({ agency_id, emails, add, remove }) => {
      if (!emails && !add?.length && !remove?.length) throw new UserFacingError("Pass emails, add or remove.");
      const now = (await alertEmails(agency_id)).emails;
      const drop = new Set(cleanAlertEmails(remove ?? []));
      const next = [...(emails ?? now), ...(add ?? [])].filter((e) => !drop.has(e.trim().toLowerCase()));
      await ctx.as((tx) => setAgencyAlertEmails(tx, agency_id, next));
      return alertEmails(agency_id);
    },
  );
}
