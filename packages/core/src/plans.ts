import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";

/**
 * Plans and their limits. Prices and payment come with Razorpay/Stripe billing; these limits
 * are what the app enforces today. null = unlimited. Metered limits are per calendar month.
 */
export const PLANS = {
  free: { label: "Free", subAccounts: 1, seats: 3, contacts: 1_000, email: 1_000, sms: 0, whatsapp: 0, ai_requests: 200 },
  starter: { label: "Starter", subAccounts: 5, seats: 15, contacts: 25_000, email: 25_000, sms: 2_000, whatsapp: 2_000, ai_requests: 2_000 },
  pro: { label: "Pro", subAccounts: 25, seats: 75, contacts: 250_000, email: 250_000, sms: 20_000, whatsapp: 20_000, ai_requests: 20_000 },
  unlimited: { label: "Unlimited", subAccounts: null, seats: null, contacts: null, email: null, sms: null, whatsapp: null, ai_requests: null },
} as const;

export type PlanKey = keyof typeof PLANS;
export const PLAN_KEYS = Object.keys(PLANS) as PlanKey[];
export type LimitKey = "subAccounts" | "seats" | "contacts";
export type MeterKey = "email" | "sms" | "whatsapp" | "ai_requests" | "ai_tokens";

export function planOf(plan: string | null | undefined) {
  return PLANS[(plan ?? "free") as PlanKey] ?? PLANS.free;
}

/**
 * The limit a queued message is checked against when it's queued. Email has none here: the plan's
 * email allowance counts built-in (Amazon SES) sends from email_usage and is checked when the email
 * is sent (a client's own SMTP server doesn't count). WhatsApp uses the monthly usage meter.
 */
export function queueLimit(plan: string | null | undefined, channel: string): number | null {
  return channel === "email" ? null : planOf(plan).whatsapp;
}

export type AgencyUsage = {
  plan: PlanKey;
  counts: { subAccounts: number; contacts: number; seats: number; pendingInvites: number };
  metered: Partial<Record<MeterKey, number>>;
  periodStart: Date;
};

/** Start of the current calendar month (UTC). */
export function periodStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

export async function getAgencyUsage(tx: UserTx, agencyId: string): Promise<AgencyUsage> {
  const since = periodStart();
  const rows = await tx.execute<{
    u: { plan: string; sub_accounts: number; contacts: number; seats: number; pending_invites: number; metered: Record<string, number> };
  }>(sql`select app.agency_usage(${agencyId}, ${since.toISOString()}::timestamptz) as u`);
  const u = rows[0]!.u;
  return {
    plan: (u.plan in PLANS ? u.plan : "free") as PlanKey,
    counts: { subAccounts: Number(u.sub_accounts), contacts: Number(u.contacts), seats: Number(u.seats), pendingInvites: Number(u.pending_invites) },
    metered: Object.fromEntries(Object.entries(u.metered).map(([k, v]) => [k, Number(v)])),
    periodStart: since,
  };
}

const LIMIT_MESSAGES: Record<LimitKey, (limit: number, plan: string) => string> = {
  subAccounts: (l, p) => `Your ${p} plan allows ${l} client ${l === 1 ? "account" : "accounts"}. Ask your platform admin to upgrade.`,
  seats: (l, p) => `Your ${p} plan allows ${l} team members (including pending invitations). Ask your platform admin to upgrade.`,
  contacts: (l, p) => `Your ${p} plan allows ${l.toLocaleString("en-IN")} contacts across all client accounts. Ask your platform admin to upgrade.`,
};

/** Throws a friendly error if adding `adding` more would go over the agency's plan limit. */
export async function assertWithinLimit(tx: UserTx, agencyId: string, kind: LimitKey, adding = 1) {
  const usage = await getAgencyUsage(tx, agencyId);
  const plan = planOf(usage.plan);
  const limit = plan[kind];
  if (limit === null) return;
  const current = kind === "seats" ? usage.counts.seats + usage.counts.pendingInvites : usage.counts[kind];
  if (current + adding > limit) throw new UserFacingError(LIMIT_MESSAGES[kind](limit, plan.label));
}

/** Throws if this month's metered usage would exceed the plan (used by messaging and AI). */
export async function assertWithinMeter(tx: UserTx, agencyId: string, meter: Exclude<MeterKey, "ai_tokens">, adding = 1) {
  const usage = await getAgencyUsage(tx, agencyId);
  const limit = planOf(usage.plan)[meter];
  if (limit !== null && (usage.metered[meter] ?? 0) + adding > limit) {
    throw new UserFacingError(`This month's ${meter.replace("_", " ")} limit (${limit.toLocaleString("en-IN")}) has been reached.`);
  }
}

export async function recordUsage(
  tx: UserTx,
  input: { agencyId: string; subAccountId?: string | null; meter: MeterKey; quantity?: number; metadata?: Record<string, unknown> },
) {
  await tx.execute(
    sql`select app.record_usage(${input.agencyId}, ${input.subAccountId ?? null}, ${input.meter}, ${input.quantity ?? 1}, ${JSON.stringify(input.metadata ?? {})}::jsonb)`,
  );
}

/** Super admin only (enforced in the database). */
export async function setAgencyPlan(tx: UserTx, agencyId: string, plan: string) {
  const p = z.enum(PLAN_KEYS as [PlanKey, ...PlanKey[]]).parse(plan);
  try {
    await tx.execute(sql`select app.set_agency_plan(${agencyId}, ${p})`);
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only the platform admin can change plans.");
    throw error;
  }
}
