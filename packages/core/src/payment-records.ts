import { orders, refunds, subscriptions, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";

/**
 * One order, subscription or refund of a client account, read through RLS (null when it isn't in that account or
 * the person can't see it). Used before the id-only database steps (cancel, plan change, invoice, credit note) so a
 * tool acting in one account can't reach a record of another account the person also has.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function getOrderInAccount(tx: UserTx, subAccountId: string, orderId: string) {
  if (!UUID.test(orderId)) return null;
  const [r] = await tx.select().from(orders).where(and(eq(orders.subAccountId, subAccountId), eq(orders.id, orderId)));
  return r ?? null;
}

export async function getSubscriptionInAccount(tx: UserTx, subAccountId: string, subscriptionId: string) {
  if (!UUID.test(subscriptionId)) return null;
  const [r] = await tx.select().from(subscriptions).where(and(eq(subscriptions.subAccountId, subAccountId), eq(subscriptions.id, subscriptionId)));
  return r ?? null;
}

export async function getRefundInAccount(tx: UserTx, subAccountId: string, refundId: string) {
  if (!UUID.test(refundId)) return null;
  const [r] = await tx.select().from(refunds).where(and(eq(refunds.subAccountId, subAccountId), eq(refunds.id, refundId)));
  return r ?? null;
}
