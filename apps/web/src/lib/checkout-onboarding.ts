import "server-only";
import { INVITE_VALID_DAYS, invitationEmail, invitationEmailBrand, issueCheckoutInvite, issueSubscriptionInvite, sendPlatformEmail, syncPaidBooking } from "@asr/core";
import type { UserTx } from "@asr/db";
import { appUrl } from "./app-url";

/**
 * After a paid checkout or a subscription going live (inside the trusted service transaction): if it
 * created a client account (a product tagged with a client plan), invite its owner once and email the
 * link, on the agency's own app domain once it's live. An email failure never fails the payment; the agency
 * can resend from Client accounts. A paid booking the order confirmed gets its Google / Outlook event and
 * Meet or Zoom link.
 */
export function inviteOnboardedOwner(tx: UserTx) {
  return async (ref: string, kind: "order" | "subscription" = "order") => {
    if (kind === "order") await syncPaidBooking(tx, ref);
    const invite = kind === "subscription" ? await issueSubscriptionInvite(tx, ref) : await issueCheckoutInvite(tx, ref);
    if (!invite) return;
    try {
      const link = `${invite.appOrigin ?? (await appUrl())}/invite/${invite.token}`;
      // In a savepoint: the payment's transaction is kept whatever happens here.
      const brand = await tx.transaction((sp) => invitationEmailBrand(sp as unknown as UserTx, invite.token)).catch(() => null);
      await sendPlatformEmail(
        invitationEmail({ to: invite.email, link, agencyName: invite.agencyName, accountName: invite.accountName, invitedBy: null, validDays: INVITE_VALID_DAYS, brand }),
      );
    } catch (error) {
      console.error("onboarding invite email failed", error);
    }
  };
}
