import "server-only";
import { INVITE_VALID_DAYS, invitationEmail, issueCheckoutInvite, issueSubscriptionInvite, sendPlatformEmail } from "@asr/core";
import type { UserTx } from "@asr/db";
import { appUrl } from "./app-url";

/**
 * After a paid checkout or a subscription going live (inside the trusted service transaction): if it
 * created a client account (a product tagged with a client plan), invite its owner once and email the
 * link. An email failure never fails the payment; the agency can resend from Client accounts.
 */
export function inviteOnboardedOwner(tx: UserTx) {
  return async (ref: string, kind: "order" | "subscription" = "order") => {
    const invite = kind === "subscription" ? await issueSubscriptionInvite(tx, ref) : await issueCheckoutInvite(tx, ref);
    if (!invite) return;
    try {
      const link = `${await appUrl()}/invite/${invite.token}`;
      await sendPlatformEmail(invitationEmail({ to: invite.email, link, teamName: invite.accountName, invitedBy: invite.agencyName, validDays: INVITE_VALID_DAYS }));
    } catch (error) {
      console.error("onboarding invite email failed", error);
    }
  };
}
