import { type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { guarded } from "./permissions";

/**
 * SaaS mode (docs/HIERARCHY.md "SaaS mode"): an agency sells client accounts from its own workspace.
 * A product there that "sells a client plan" creates the account when it's paid (one-time) or when
 * its subscription goes live; a failed payment pauses the account after the grace period, and a
 * cancelled subscription pauses it straight away.
 */

export type SaasProduct = {
  id: string;
  name: string;
  amount: number;
  currency: string;
  billing: "one_time" | "subscription" | "instalments";
  billing_interval: string | null;
  billing_interval_count: number | null;
  instalment_count: number | null;
  trial_days: number | null;
  status: string;
  sub_account_id: string;
  sub_account_name: string;
  plan_name: string | null;
  /** Client accounts this product's subscriptions pay for, live now. */
  live_accounts: number;
};

/** The agency's own workspaces, the products there that sell client plans, and the grace period. */
export async function saasOverview(tx: UserTx, agencyId: string) {
  const workspaces = await tx.execute<{ id: string; name: string }>(sql`
    select id, name from public.sub_accounts where agency_id = ${agencyId}::uuid and kind = 'internal' order by name`);
  const products = await tx.execute<SaasProduct>(sql`
    select p.id, p.name, p.amount, p.currency, p.billing, p.billing_interval, p.billing_interval_count, p.instalment_count, p.trial_days, p.status,
      p.sub_account_id, s.name as sub_account_name, pl.name as plan_name,
      (select count(*)::int from public.sub_accounts c join public.subscriptions x on x.id = c.billing_subscription_id
        where x.product_id = p.id and (c.billing_paused_at is null or c.billing_paused_at > now())) as live_accounts
    from public.products p
    join public.sub_accounts s on s.id = p.sub_account_id and s.kind = 'internal'
    left join public.plans pl on pl.id = p.saas_plan_id
    where p.agency_id = ${agencyId}::uuid and p.saas_plan_id is not null
    order by p.status, p.created_at desc`);
  const [a] = await tx.execute<{ client_grace_days: number }>(sql`select client_grace_days from public.agencies where id = ${agencyId}::uuid`);
  return { workspaces, products, graceDays: a?.client_grace_days ?? 0 };
}

export const graceDaysInput = z.coerce.number().int("Whole days only").min(0, "0 to 60 days").max(60, "0 to 60 days");

/** Client plans permission: days a client account keeps working after a failed payment. */
export const setClientGraceDays = (tx: UserTx, agencyId: string, days: unknown) => {
  const d = graceDaysInput.parse(days);
  return guarded(async () => void (await tx.execute(sql`select app.set_client_grace_days(${agencyId}::uuid, ${d})`)));
};

/** Client plans permission: pause a client account by hand (its own people lose access), or bring it back. */
export const setClientPaused = (tx: UserTx, subAccountId: string, paused: boolean) =>
  guarded(async () => void (await tx.execute(sql`select app.set_client_paused(${subAccountId}::uuid, ${paused})`)));

export const PAUSE_REASONS = {
  payment_failed: "Payment failed",
  cancelled: "Subscription ended",
  manual: "Paused by you",
} as const;
