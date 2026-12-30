"use server";

import { payPayPalDue } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { headers } from "next/headers";
import { runAction, type ActionState } from "@/lib/actions";
import { inviteOnboardedOwner } from "@/lib/checkout-onboarding";
import { tooManyFor } from "@/lib/started-payment";

/** "Pay now" for a failed PayPal renewal: the signed link is checked again, then PayPal collects what's due. */
export async function payPayPalDueAction(token: string, _: ActionState): Promise<ActionState> {
  return runAction(async () => {
    if (tooManyFor("paypal-due", await headers(), 8)) return { error: "Too many attempts. Try again in a few minutes." };
    const r = await payPayPalDue((fn) => withService(getDatabase(), fn), token, inviteOnboardedOwner);
    return { message: r === "paid" ? "Paid, thank you. Your access is back." : "PayPal is processing your payment. Your access comes back as soon as it's confirmed, usually within a few minutes." };
  });
}
