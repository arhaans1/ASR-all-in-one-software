import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { UserFacingError } from "./errors";
import { gatewayCredentials, paymentWebhookUrl, payuStartUrl, popupUrls } from "./gateway-credentials";
import { checkoutBrand, fallbackUrl, resumePopup, retryRef, startPayment, type PopupRequest } from "./payment-popups";
import type { CheckoutPopup } from "./payment-provider-base";
import { paypalOrderState } from "./paypal";
import {
  checkPaid,
  confirmSavedCardPayment,
  createCheckout,
  createSavedCardPayment,
  ProviderError,
  stripeSavedCard,
  type Credentials,
  type ProviderKey,
} from "./payment-providers";

/**
 * After-payment offers (docs/PAYMENTS.md "Upsells and downsells"). Once a one-time order is paid, the
 * buyer sees the product's upsell; "No thanks" shows the downsell; then the main thank-you page. The
 * links carry a signed reference to the paid order, so nobody can open an offer for someone else's
 * order. Stripe charges the card kept at checkout (one click, off-session); Razorpay (and Stripe when
 * the card needs the buyer) opens a checkout already filled in with the buyer's details.
 */

export type OfferStep = "upsell" | "downsell";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How long a pending offer's checkout page is reused before a new one is made. */
const CHECKOUT_REUSE_MS = 23 * 3600_000;

function key() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("funnel-offer").digest();
}
const mac = (value: string) => createHmac("sha256", key()).update(value).digest("base64url").slice(0, 22);

/** "<paid order id>.<u|d>.<signature>" */
export const offerToken = (orderId: string, step: OfferStep) => `${orderId}.${step[0]}.${mac(`${orderId}.${step}`)}`;

export function verifyOfferToken(token: unknown): { orderId: string; step: OfferStep } | null {
  if (typeof token !== "string" || token.length > 80) return null;
  const [orderId, s, sig] = token.split(".");
  const step: OfferStep | null = s === "u" ? "upsell" : s === "d" ? "downsell" : null;
  if (!orderId || !UUID.test(orderId) || !step || !sig) return null;
  const want = mac(`${orderId}.${step}`);
  return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want)) ? { orderId, step } : null;
}

/** The main order's thank-you (its product's message or redirect), with no more offers. */
export const offersDoneUrl = (parentOrderId: string) => `/pay/return?order=${parentOrderId}&offers=done`;

/** "No thanks": the downsell after an upsell (when there is one), else the thank-you page. */
export const declineOfferUrl = (parentOrderId: string, step: OfferStep, hasDownsell: boolean) =>
  step === "upsell" && hasDownsell ? `/pay/offer/${offerToken(parentOrderId, "downsell")}` : offersDoneUrl(parentOrderId);

type OfferRow = {
  sub_account_id: string;
  business_name: string;
  branding: { primaryColor?: string; logoUrl?: string } | null;
  step: OfferStep;
  expired: boolean;
  parent: { id: string; product_name: string; provider: ProviderKey; provider_ref: string; customer: { name?: string; email?: string; phone?: string }; has_downsell: boolean };
  offer: { product_id: string; name: string; headline: string | null; description: string | null; amount: number; currency: string };
  existing: { id: string; status: string; checkout_url: string | null; provider_ref: string; created_at: string } | null;
};

async function offerRow(tx: UserTx, parentOrderId: string, step: OfferStep): Promise<OfferRow | null> {
  const [r] = await tx.execute<{ v: OfferRow | null }>(sql`select app.get_offer(${parentOrderId}::uuid, ${step}) as v`);
  return r?.v ?? null;
}

export type OfferPage = {
  step: OfferStep;
  businessName: string;
  primaryColor: string | null;
  logoUrl: string | null;
  headline: string;
  description: string | null;
  productName: string;
  amount: number;
  currency: string;
  boughtProductName: string;
  /** Already bought (a refresh after paying): just go on. */
  accepted: boolean;
  expired: boolean;
  /** "Yes" posts here; "No thanks" and "continue" go to `declineUrl`. */
  acceptUrl: string;
  declineUrl: string;
  /** Stripe with the card kept at checkout: the button says it's charged straight away. */
  oneClick: boolean;
};

/** What the offer page shows, or null when the link is wrong or the order has no such offer. */
export async function getOfferPage(tx: UserTx, token: string): Promise<OfferPage | null> {
  const v = verifyOfferToken(token);
  if (!v) return null;
  const o = await offerRow(tx, v.orderId, v.step);
  if (!o) return null;
  const color = o.branding?.primaryColor && /^#[0-9a-f]{6}$/i.test(o.branding.primaryColor) ? o.branding.primaryColor : null;
  const logo = o.branding?.logoUrl && /^https:\/\//.test(o.branding.logoUrl) ? o.branding.logoUrl : null;
  return {
    step: o.step,
    businessName: o.business_name,
    primaryColor: color,
    logoUrl: logo,
    headline: o.offer.headline || (o.step === "upsell" ? `Wait! Add ${o.offer.name} to your order` : `Before you go: ${o.offer.name}`),
    description: o.offer.description,
    productName: o.offer.name,
    amount: o.offer.amount,
    currency: o.offer.currency,
    boughtProductName: o.parent.product_name,
    accepted: o.existing?.status === "paid" || o.existing?.status === "refunded",
    expired: o.expired,
    acceptUrl: `/api/pay/offer/${token}`,
    declineUrl: declineOfferUrl(o.parent.id, o.step, o.parent.has_downsell),
    oneClick: o.parent.provider === "stripe" && o.parent.provider_ref.startsWith("cs_"),
  };
}

type Secrets = { sub_account_id: string; encrypted_secret: string | null; public_key: string | null };

/**
 * The buyer said yes. Returns where to send them: the return page (paid, or already bought), or the
 * provider's checkout. The order is recorded (pending) before any money moves, and is marked paid only
 * on the provider's word.
 */
export async function acceptOffer(tx: UserTx, token: string, origin: string, f: typeof fetch = fetch, opts: { popup?: boolean } = {}): Promise<{ url: string; orderId?: string; popup?: CheckoutPopup | null }> {
  const v = verifyOfferToken(token);
  if (!v) throw new UserFacingError("This offer link isn't valid.");
  const o = await offerRow(tx, v.orderId, v.step);
  if (!o) throw new UserFacingError("This offer isn't available any more.");
  const ret = (id: string) => `${origin}/pay/return?order=${id}`;
  if (o.existing && (o.existing.status === "paid" || o.existing.status === "refunded")) return { url: ret(o.existing.id) };
  if (o.expired) throw new UserFacingError("This offer has expired.");
  const [acct] = await tx.execute<Secrets>(sql`select sub_account_id, encrypted_secret, public_key from app.get_order(${o.parent.id})`);
  if (!acct?.encrypted_secret) throw new UserFacingError("This offer can't be bought right now.");
  const creds: Credentials = await gatewayCredentials(tx, acct.sub_account_id, { provider: o.parent.provider, public_key: acct.public_key, encrypted_secret: acct.encrypted_secret });
  const markPaid = (ref: string, paymentId: string | null) => tx.execute(sql`select app.mark_order_paid(${o.sub_account_id}, ${creds.provider}, ${ref}, ${paymentId})`);

  const request = async (orderId: string): Promise<PopupRequest> => {
    const c = o.parent.customer;
    return {
      orderId,
      amount: o.offer.amount,
      currency: o.offer.currency,
      productName: o.offer.name,
      description: null,
      customer: { name: c.name || "Customer", email: c.email || "", phone: c.phone || "" },
      returnUrl: ret(orderId),
      cancelUrl: `${origin}/pay/offer/${token}`,
      notifyUrl: paymentWebhookUrl(origin, creds.provider, o.sub_account_id),
      startUrl: payuStartUrl(origin, orderId),
      ...popupUrls(origin, orderId),
      brand: await checkoutBrand(tx, o.sub_account_id),
    };
  };

  // Said yes before and left the checkout open: paid since? Else the same checkout page again.
  if (o.existing?.status === "pending") {
    const [d] = await tx.execute<{ ref: string | null }>(sql`select app.order_payment_details(${o.existing.id}::uuid) ->> 'fallbackRef' as ref`);
    const [was] = await tx.execute<{ amount: number; currency: string }>(sql`select amount, currency from app.get_order(${o.existing.id}::uuid)`);
    const expected = was ? { orderId: o.existing.id, ...was } : undefined;
    for (const ref of [o.existing.provider_ref, d?.ref]) {
      const res = ref ? await checkPaid(creds, ref, f, expected).catch(() => null) : null;
      if (!ref || !res?.paid) continue;
      await markPaid(ref, res.paymentId);
      return { url: ret(o.existing.id) };
    }
    if (o.existing.checkout_url && Date.now() - new Date(o.existing.created_at).getTime() < CHECKOUT_REUSE_MS) {
      const again = await request(o.existing.id);
      const ref = await retryRef(tx, creds, o.existing.id, o.existing.provider_ref, f, again);
      const popup = opts.popup ? await resumePopup(creds, ref, again, f).catch(() => null) : null;
      // PayPal's own page lapses: asked for again when it's opened (orderFallback).
      return { url: creds.provider === "paypal" ? fallbackUrl(origin, o.existing.id) : o.existing.checkout_url, orderId: o.existing.id, popup };
    }
  }

  // PayPal still reviews the payment (an eCheck can take days): another one would charge the buyer twice.
  if (creds.provider === "paypal" && o.existing?.status === "pending" && (await paypalOrderState(creds, o.existing.provider_ref, f).catch(() => null))?.state === "done") return { url: ret(o.existing.id) };

  const orderId = o.existing?.id ?? randomUUID();
  const record = (ref: string, url: string | null) =>
    tx.execute(sql`select app.create_offer_order(${orderId}, ${o.parent.id}, ${o.step}, ${ref}, ${url}, ${o.offer.amount})`).catch((error) => {
      const cause = (error as { cause?: { code?: string; message?: string } }).cause;
      if ((cause?.code === "22023" || cause?.code === "P0002") && cause.message) throw new UserFacingError(cause.message.charAt(0).toUpperCase() + cause.message.slice(1) + ".");
      throw error;
    });

  try {
    // Stripe: charge the card kept at checkout, without the buyer typing anything.
    if (creds.provider === "stripe" && !o.existing) {
      const card = await stripeSavedCard(creds, o.parent.provider_ref, f).catch(() => null);
      if (card) {
        const pi = await createSavedCardPayment(creds, { card, amount: o.offer.amount, currency: o.offer.currency, description: o.offer.name, orderId }, f);
        await record(pi, null);
        const charged = await confirmSavedCardPayment(creds, pi, card, f);
        if (charged.ok) {
          await markPaid(pi, pi);
          return { url: ret(orderId) };
        }
        // The card needs the buyer (3-D Secure) or was declined: a normal checkout below instead.
      }
    }
    const checkout = await startPayment(creds, await request(orderId), { popup: opts.popup === true, fallback: fallbackUrl(origin, orderId) }, f);
    await record(checkout.providerRef, checkout.url);
    return { url: checkout.url, orderId, popup: checkout.popup };
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    if (error instanceof ProviderError) throw new UserFacingError(`Payment couldn't start: ${error.message}`);
    console.error("offer checkout failed", error);
    throw new UserFacingError("Payment couldn't start. Please try again in a minute.");
  }
}

type OfferState = { parent_order_id: string | null; step: OfferStep | null; has_downsell: boolean; first_offer: OfferStep | null };

/**
 * Where the return page sends the buyer after an order, before the product's own thank-you:
 * - a paid main order with offers: the first offer that's still on (unless `offersDone`);
 * - a paid offer: the main order's thank-you;
 * - an offer that isn't paid (yet): stays, with `continueUrl` for "No thanks, continue".
 */
export async function afterOrderOffers(tx: UserTx, orderId: string, paid: boolean, offersDone: boolean): Promise<{ redirect: string | null; continueUrl: string | null }> {
  const none = { redirect: null, continueUrl: null };
  if (!UUID.test(orderId)) return none;
  const [r] = await tx.execute<{ s: OfferState | null }>(sql`select app.order_offer_state(${orderId}::uuid) as s`);
  const s = r?.s;
  if (!s) return none;
  if (s.parent_order_id && s.step) {
    return paid ? { redirect: offersDoneUrl(s.parent_order_id), continueUrl: null } : { redirect: null, continueUrl: declineOfferUrl(s.parent_order_id, s.step, s.has_downsell) };
  }
  if (!paid || offersDone || !s.first_offer) return none;
  for (const step of s.first_offer === "upsell" ? (["upsell", "downsell"] as const) : (["downsell"] as const)) {
    const o = await offerRow(tx, orderId, step);
    if (o && !o.expired) return { redirect: `/pay/offer/${offerToken(orderId, step)}`, continueUrl: null };
  }
  return none;
}

/** Whether a product's checkout should keep the card for a one-click offer (Stripe). */
export async function productHasOffers(tx: UserTx, productId: string): Promise<boolean> {
  const [r] = await tx.execute<{ v: boolean }>(sql`select app.product_has_offers(${productId}::uuid) as v`);
  return r?.v === true;
}
