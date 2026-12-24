"use server";

import { listProductsForEmail } from "@asr/core";
import { runDataAction, type DataResult } from "@/lib/actions";
import { audienceOrigin } from "@/lib/audience-origin";
import { asUser, requireSubAccount } from "@/lib/session";

export type EmailProduct = { id: string; name: string; description: string; price: string; url: string };

/**
 * The account's active products for the email designer's Product block, with their checkout links. Read as the person
 * (RLS), so people without Payments get none and type the details themselves.
 */
export async function emailProductsAction(subAccountId: string): Promise<DataResult<EmailProduct[]>> {
  return runDataAction(async () => {
    await requireSubAccount(subAccountId);
    const origin = await audienceOrigin(subAccountId);
    const rows = await asUser((tx) => listProductsForEmail(tx, subAccountId));
    return rows.map(({ path, ...r }) => ({ ...r, url: `${origin}${path}` }));
  }, "emailProducts");
}
