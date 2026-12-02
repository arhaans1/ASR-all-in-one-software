import "server-only";
import { INVITE_VALID_DAYS, invitationEmail, issueCheckoutInvite, sendPlatformEmail } from "@asr/core";
import type { UserTx } from "@asr/db";
import { appUrl } from "./app-url";

/**
 * After a paid checkout (inside the trusted service transaction): if the order created a client
 * account (a product tagged with a client plan), invite its owner once and email the link. An
 * email failure never fails the payment; the agency can resend from Client accounts.
 */
export function inviteOnboardedOwner(tx: UserTx) {
  return async (orderId: string) => {
    const invite = await issueCheckoutInvite(tx, orderId);
    if (!invite) return;
    try {
      const link = `${await appUrl()}/invite/${invite.token}`;
      await sendPlatformEmail(invitationEmail({ to: invite.email, link, teamName: invite.accountName, invitedBy: invite.agencyName, validDays: INVITE_VALID_DAYS }));
    } catch (error) {
      console.error("onboarding invite email failed", error);
    }
  };
}
