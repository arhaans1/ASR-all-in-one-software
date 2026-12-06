import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { change, type RevenueRange } from "./revenue-range";
import { revenueReport, revenueReportParallel, type RevenueScope } from "./revenue";
import type { ReportRunner } from "./reports";
import type { PAUSE_REASONS } from "./saas";

/**
 * The agency's own SaaS income: what it earns selling client accounts from its own (internal)
 * workspace, through products that sell a client plan. Read with the viewer's own permissions, so
 * an agency member without access to the internal workspace's payments sees zero sales (the client
 * account counts come from sub_accounts, which every agency member can see).
 */

const n = (v: unknown) => Number(v ?? 0);
const ts = (d: Date) => d.toISOString();

/** Orders and plans of products that sell a client plan, in the agency's own workspace. */
export function saasScope(agencyId: string): RevenueScope {
  const own = (alias: "o" | "x") =>
    sql.raw(`exists (select 1 from sub_accounts i where i.id = ${alias}.sub_account_id and i.kind = 'internal') and exists (select 1 from products p where p.id = ${alias}.product_id and p.saas_plan_id is not null)`);
  return { orders: sql`o.agency_id = ${agencyId} and ${own("o")}`, plans: sql`x.agency_id = ${agencyId} and ${own("x")}` };
}

export async function agencySaasRevenue(tx: UserTx, agencyId: string, range: RevenueRange, now = new Date()) {
  const revenue = await revenueReport(tx, saasScope(agencyId), range, now);
  return { ...revenue, ...(await clientAccounts(tx, agencyId, range, now)) };
}

/** The same report, the client account numbers and the revenue's independent parts side by side (each as the signed-in person, with RLS). */
export async function agencySaasRevenueParallel(run: ReportRunner, agencyId: string, range: RevenueRange, now = new Date()) {
  const [revenue, accounts] = await Promise.all([revenueReportParallel(run, saasScope(agencyId), range, now), run((tx) => clientAccounts(tx, agencyId, range, now))]);
  return { ...revenue, ...accounts };
}

/** Client accounts: counts, sold through a checkout, by plan, and paused ones. */
async function clientAccounts(tx: UserTx, agencyId: string, range: RevenueRange, now: Date) {
  const inRange = (col: string, from: Date, to: Date) => sql`${sql.raw(col)} >= ${ts(from)}::timestamptz and ${sql.raw(col)} < ${ts(to)}::timestamptz`;
  const [a] = await tx.execute<Record<string, unknown>>(sql`
    select count(*) as clients,
      count(*) filter (where ${inRange("created_at", range.from, range.to)}) as new_clients,
      count(*) filter (where ${inRange("created_at", range.previous.from, range.previous.to)}) as prev_new_clients,
      count(*) filter (where billing_paused_at <= ${ts(now)}::timestamptz) as paused,
      count(*) filter (where billing_paused_at > ${ts(now)}::timestamptz) as in_grace,
      count(*) filter (where billing_subscription_id is not null) as on_subscription,
      count(*) filter (where status = 'suspended') as suspended
    from sub_accounts where agency_id = ${agencyId} and kind = 'client' and deleted_at is null`); // archived ones are in the trash
  const [sold] = await tx.execute<Record<string, unknown>>(sql`
    select count(*) filter (where ${inRange("created_at", range.from, range.to)}) as sold,
      count(*) filter (where ${inRange("created_at", range.previous.from, range.previous.to)}) as prev_sold
    from client_onboardings where agency_id = ${agencyId} and source = 'checkout' and status = 'created'`);
  const byPlan = await tx.execute<{ name: string; accounts: unknown; paused: unknown }>(sql`
    select coalesce(p.name, 'No plan') as name, count(*) as accounts, count(*) filter (where s.billing_paused_at <= ${ts(now)}::timestamptz) as paused
    from sub_accounts s left join plans p on p.id = s.plan_id
    where s.agency_id = ${agencyId} and s.kind = 'client' and s.deleted_at is null group by 1 order by 2 desc, 1 limit 50`);
  const paused = await tx.execute<{ id: string; name: string; reason: string | null; at: string; plan: string | null }>(sql`
    select s.id, s.name, s.billing_pause_reason as reason, s.billing_paused_at as at, p.name as plan
    from sub_accounts s left join plans p on p.id = s.plan_id
    where s.agency_id = ${agencyId} and s.kind = 'client' and s.deleted_at is null and s.billing_paused_at is not null
    order by s.billing_paused_at desc limit 200`);
  const clientsSold = n(sold?.sold);
  return {
    clients: {
      total: n(a?.clients),
      new: n(a?.new_clients),
      previousNew: n(a?.prev_new_clients),
      sold: clientsSold,
      previousSold: n(sold?.prev_sold),
      soldChange: change(clientsSold, n(sold?.prev_sold)),
      paused: n(a?.paused),
      inGrace: n(a?.in_grace),
      onSubscription: n(a?.on_subscription),
      suspended: n(a?.suspended),
    },
    byPlan: byPlan.map((r) => ({ name: r.name, accounts: n(r.accounts), paused: n(r.paused) })),
    paused: paused.map((r) => ({
      subAccountId: r.id,
      name: r.name,
      reason: (r.reason as keyof typeof PAUSE_REASONS | null) ?? null,
      at: new Date(r.at),
      upcoming: new Date(r.at) > now,
      plan: r.plan,
    })),
  };
}
export type AgencySaasRevenue = Awaited<ReturnType<typeof agencySaasRevenue>>;
