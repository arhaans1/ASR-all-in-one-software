import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { UserFacingError } from "./errors";
import { guarded } from "./permissions";
import { priceLabel, type Billing } from "./payments";

/**
 * Paying for an existing client account (docs/HIERARCHY.md "Paying for an existing account"). A product that sells a
 * client plan creates a new client account when it's paid. A link with a signed `?for=` token instead ties the checkout
 * to one existing client account of the same agency: the server checks the token on the page and again when the payment
 * starts, the database checks the account (the agency's own, kind client, no live plan subscription), and the paid
 * order or subscription puts that account on the plan (app.saas_attach_plan) without creating another or inviting anyone.
 *
 * The token is `<account id>.<expiry, base 36 seconds>.<signature>`, the signature covering the product too, so a link
 * for one plan can't be reused for another product or account.
 */

export const PLAN_FOR_PARAM = "for";
/** How long a payment link works: long enough to send by email or WhatsApp and pay later. */
export const PLAN_LINK_DAYS = 30;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function key() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("saas-plan-for").digest();
}
const sign = (productId: string, body: string) => createHmac("sha256", key()).update(`${productId.toLowerCase()}|${body}`).digest("base64url").slice(0, 32);

/** The signed `?for=` token for paying `productId` for the existing client account `subAccountId`. */
export function planForToken(productId: string, subAccountId: string, now = Date.now()): string {
  if (!UUID.test(productId) || !UUID.test(subAccountId)) throw new Error("invalid id");
  const body = `${subAccountId.toLowerCase()}.${Math.floor(now / 1000 + PLAN_LINK_DAYS * 86_400).toString(36)}`;
  return `${body}.${sign(productId, body)}`;
}

/** The account a `?for=` token names for this product, while it's unexpired and the signature checks out. */
export function verifyPlanForToken(token: unknown, productId: string, now = Date.now()): string | null {
  if (typeof token !== "string" || token.length > 120 || !UUID.test(productId)) return null;
  const [id, exp, sig, ...rest] = token.split(".");
  if (!id || !exp || !sig || rest.length || !UUID.test(id) || !/^[0-9a-z]{1,10}$/.test(exp)) return null;
  if (parseInt(exp, 36) * 1000 < now) return null;
  let expected: string;
  try {
    expected = sign(productId, `${id}.${exp}`);
  } catch {
    return null;
  }
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id.toLowerCase() : null;
}

/** The checkout address that pays `productId` for the existing client account `subAccountId`. */
export function planPaymentLink(origin: string, productId: string, subAccountId: string, now = Date.now()): string {
  return `${origin.replace(/\/+$/, "")}/pay/${productId}?${PLAN_FOR_PARAM}=${encodeURIComponent(planForToken(productId, subAccountId, now))}`;
}

export type PlanCheckoutTarget = {
  subAccountId: string;
  accountName: string;
  /** The plan this product sells, and the account's plan now. */
  planName: string | null;
  currentPlanName: string | null;
  ownerName: string | null;
  ownerEmail: string | null;
  /** Why the account can't take this plan now (null: it can). */
  problem: string | null;
};

/**
 * The account a checkout's `?for=` token is for (withService). Null when there's no token or the product doesn't sell a
 * client plan; `{ invalid }` for a token that's forged, expired, for another product or for an account that can't take it.
 */
export async function loadPlanCheckoutTarget(tx: UserTx, productId: string, token: unknown, now = Date.now()): Promise<PlanCheckoutTarget | { invalid: string } | null> {
  if (token === undefined || token === null || token === "") return null;
  const id = verifyPlanForToken(token, productId, now);
  if (!id) return { invalid: "This payment link isn't valid or has expired. Ask for a new one." };
  const [row] = await tx.execute<{ t: Record<string, string | null> | null }>(sql`select app.saas_checkout_target(${productId}::uuid, ${id}::uuid) as t`);
  const t = row?.t;
  if (!t) return { invalid: "This payment link isn't valid for this product." };
  if (!t.sub_account_id) return { invalid: sentence(t.problem ?? "This payment link isn't valid.") };
  return {
    subAccountId: t.sub_account_id,
    accountName: t.name ?? "",
    planName: t.plan_name ?? null,
    currentPlanName: t.current_plan_name ?? null,
    ownerName: t.owner_name ?? null,
    ownerEmail: t.owner_email ?? null,
    problem: t.problem ? sentence(t.problem) : null,
  };
}

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1) + (s.endsWith(".") ? "" : ".");

/** startCheckout's check before the provider is asked: the account the token names, or a message the buyer sees. */
export async function requirePlanCheckoutTarget(tx: UserTx, productId: string, token: unknown): Promise<string | null> {
  const t = await loadPlanCheckoutTarget(tx, productId, token);
  if (!t) return null;
  if ("invalid" in t) throw new UserFacingError(t.invalid);
  if (t.problem) throw new UserFacingError(t.problem);
  return t.subAccountId;
}

export type ClientPlanOption = { productId: string; name: string; planName: string; price: string; amount: number; currency: string; billing: Billing["billing"] };

export type PlanOptions = {
  kind: "client" | "internal";
  planName: string | null;
  pausedAt: string | null;
  pauseReason: "payment_failed" | "cancelled" | "manual" | null;
  /** The live plan subscription paying for the account (active or past due), if any. */
  subscription: { id: string; status: string; productName: string; price: string; currentPeriodEnd: string | null } | null;
  /** The agency's client plan products on sale. */
  products: ClientPlanOption[];
};

type OptionsRow = {
  kind: "client" | "internal";
  plan_name?: string | null;
  paused_at?: string | null;
  pause_reason?: PlanOptions["pauseReason"];
  subscription?: { id: string; status: string; product_name: string; amount: number; currency: string; interval: "week" | "month" | "year"; interval_count: number; current_period_end: string | null } | null;
  products: { id: string; name: string; amount: number; currency: string; billing: Billing["billing"]; interval: Billing["interval"]; interval_count: number | null; instalment_count: number | null; plan_name: string }[];
};

/**
 * Signed in, as the person (agency: Client plans permission; the account's own people: Billing): the account's plan, its
 * plan subscription and the agency's client plan products it can pay for.
 */
export async function saasPlanOptions(tx: UserTx, subAccountId: string): Promise<PlanOptions> {
  const [row] = await guarded(() => tx.execute<{ o: OptionsRow }>(sql`select app.saas_plan_options(${subAccountId}::uuid) as o`));
  const o = row!.o;
  return {
    kind: o.kind,
    planName: o.plan_name ?? null,
    pausedAt: o.paused_at ?? null,
    pauseReason: o.pause_reason ?? null,
    subscription: o.subscription
      ? {
          id: o.subscription.id,
          status: o.subscription.status,
          productName: o.subscription.product_name,
          price: priceLabel(o.subscription.amount, o.subscription.currency, { billing: "subscription", interval: o.subscription.interval, intervalCount: o.subscription.interval_count, instalmentCount: null }),
          currentPeriodEnd: o.subscription.current_period_end,
        }
      : null,
    products: (o.products ?? []).map((p) => ({
      productId: p.id,
      name: p.name,
      planName: p.plan_name,
      amount: p.amount,
      currency: p.currency,
      billing: p.billing,
      price: priceLabel(p.amount, p.currency, { billing: p.billing, interval: p.interval, intervalCount: p.interval_count, instalmentCount: p.instalment_count }),
    })),
  };
}

/**
 * The signed payment link for one of the agency's client plan products, tied to this existing client account. Only after
 * the person's own read of the account's plan options passed (app.saas_plan_options), and only for a product listed there.
 */
export async function saasPlanPaymentLink(tx: UserTx, subAccountId: string, productId: string, origin: string, now = Date.now()): Promise<string> {
  if (!UUID.test(subAccountId) || !UUID.test(productId)) throw new UserFacingError("Pick one of your client plans.");
  const o = await saasPlanOptions(tx, subAccountId);
  if (o.kind !== "client") throw new UserFacingError("Only client accounts can pay for a client plan.");
  if (!o.products.some((p) => p.productId === productId.toLowerCase())) throw new UserFacingError("Pick one of your client plans that's on sale.");
  if (o.subscription) throw new UserFacingError("This account already has a plan subscription. Change or cancel that one instead of starting a second.");
  return planPaymentLink(origin, productId.toLowerCase(), subAccountId.toLowerCase(), now);
}
