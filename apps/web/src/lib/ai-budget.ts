import "server-only";
import { budgetRecipients, sendPlatformEmail, type RecordedUsage } from "@asr/core";
import type { UserTx } from "@asr/db";
import { appUrl } from "./app-url";

/** Email the agency owners the first time a client account passes 80% of its monthly AI budget. */
export function budgetWarning(tx: UserTx, agencyId: string, subAccountId: string) {
  return async (r: RecordedUsage) => {
    const to = await budgetRecipients(tx, subAccountId);
    const link = `${await appUrl()}/agency/${agencyId}/ai`;
    for (const { email, account_name } of to) {
      await sendPlatformEmail({
        to: email,
        subject: `AI budget at 80%: ${account_name}`,
        text: `${account_name} has used $${r.spend.toFixed(2)} of its $${(r.cap ?? 0).toFixed(2)} monthly AI budget. New jobs stop at 100%.\n\nRaise or review the cap: ${link}`,
      });
    }
  };
}
