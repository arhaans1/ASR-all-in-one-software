import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { UserFacingError } from "./errors";
import { gatewayCredentials, paymentWebhookUrl, payuStartUrl, popupUrls } from "./gateway-credentials";
import { productHasOffers } from "./offers";
import { checkoutBrand, expireStripeSession, fallbackUrl, resumePopup, retryRef, type PopupRequest } from "./payment-popups";
import { paypalOrderState } from "./paypal";
import { createCheckout } from "./payment-providers";
import { ProviderError, type CheckoutBrand, type CheckoutPopup, type Credentials } from "./payment-provider-base";
import { confirmOrder, firstPaidRef, portalBack, type AfterPaid, type OrderRow } from "./payments";

/**
 * A pending order's payment after it was started (docs/PAYMENTS.md "Checkout pop-ups"): its own page (/pay/order/<id>,
 * which opens the pop-up), the gateway's payment page as the fallback, and the jobs tick's checks that count payments
 * whose buyer closed the tab. All with the trusted service connection (`withService`).
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** How long an unpaid order can still be paid from its own page or fallback link. */
const ORDER_OPEN_MS = 24 * 3600_000;
/** A document's unpaid payment is offered again for a week (`app.document_checkout`). */
const DOCUMENT_OPEN_MS = 7 * ORDER_OPEN_MS;

type Details = {
  customer: { name?: string; email?: string; phone?: string } | null;
  title: string;
  productId: string | null;
  documentId: string | null;
  fallbackRef: string | null;
  checkoutUrl: string | null;
  subscription: boolean;
  createdAt: string;
};

type Loaded = { order: OrderRow; details: Details; creds: Credentials | null };

async function load(tx: UserTx, orderId: string): Promise<Loaded | null> {
  if (!UUID.test(orderId)) return null;
  const [order] = await tx.execute<OrderRow>(sql`select * from app.get_order(${orderId}::uuid)`);
  if (!order) return null;
  const [d] = await tx.execute<{ d: Details | null }>(sql`select app.order_payment_details(${orderId}::uuid) as d`);
  if (!d?.d) return null;
  const creds = order.encrypted_secret ? await gatewayCredentials(tx, order.sub_account_id, { provider: order.provider, public_key: order.public_key, encrypted_secret: order.encrypted_secret }) : null;
  return { order, details: d.d, creds };
}

const payable = ({ order, details, creds }: Loaded) =>
  order.status === "pending" && !!creds && !details.subscription && Date.now() - new Date(details.createdAt).getTime() < (details.documentId ? DOCUMENT_OPEN_MS : ORDER_OPEN_MS);

async function requestFor(tx: UserTx, { order, details }: Loaded, origin: string, back: string | null, cancelUrl?: string | null): Promise<PopupRequest> {
  const base = origin.replace(/\/+$/, "");
  const c = details.customer ?? {};
  return {
    orderId: order.id,
    amount: order.amount,
    currency: order.currency,
    productName: details.title,
    description: null,
    customer: { name: c.name || "Customer", email: c.email || "", phone: c.phone || "" },
    returnUrl: `${base}/pay/return?order=${order.id}${back ? `&back=${encodeURIComponent(back)}` : ""}`,
    cancelUrl: cancelUrl ?? (details.productId ? `${base}/pay/${details.productId}` : `${base}/pay/return?order=${order.id}&failed=1`),
    notifyUrl: paymentWebhookUrl(base, order.provider, order.sub_account_id),
    startUrl: payuStartUrl(base, order.id, back),
    ...popupUrls(base, order.id, back),
    brand: await checkoutBrand(tx, order.sub_account_id, order.business_name),
  };
}

export type OpenOrder = { status: string; subAccountId: string; title: string; amount: number; currency: string; brand: CheckoutBrand; url: string | null; popup: CheckoutPopup | null };

/**
 * An order for its own payment page: what it's for and, while it can be paid, its pop-up and fallback. Null for an unknown
 * order. Like the gateways' payment pages, it needs only the order's id (a random uuid).
 */
export async function openOrder(tx: UserTx, orderId: string, origin: string, back?: string | null, f: typeof fetch = fetch): Promise<OpenOrder | null> {
  const o = await load(tx, orderId);
  if (!o) return null;
  const b = portalBack(back);
  const req = await requestFor(tx, o, origin, b);
  const open = payable(o);
  const reopen = async () => resumePopup(o.creds!, await retryRef(tx, o.creds!, orderId, o.order.provider_ref, f, req), req, f);
  const popup = open ? await reopen().catch(() => null) : null;
  return { status: o.order.status, subAccountId: o.order.sub_account_id, title: o.details.title, amount: o.order.amount, currency: o.order.currency, brand: req.brand, url: open ? fallbackUrl(origin, orderId, b) : null, popup };
}

/** The client account an order belongs to (null: unknown), to check where its buyer may be sent back to. */
export async function orderAccount(tx: UserTx, orderId: string): Promise<string | null> {
  if (!UUID.test(orderId)) return null;
  const [o] = await tx.execute<{ sub_account_id: string }>(sql`select sub_account_id from app.get_order(${orderId}::uuid)`);
  return o?.sub_account_id ?? null;
}

/** Whether an order is already recorded as paid (or was refunded since). The gateway isn't asked. */
export async function orderIsPaid(tx: UserTx, orderId: string): Promise<boolean> {
  if (!UUID.test(orderId)) return false;
  const [o] = await tx.execute<{ status: string }>(sql`select status from app.get_order(${orderId}::uuid)`);
  return o?.status === "paid" || o?.status === "refunded";
}

const ownFallback = (url: string | null) => !!url && url.includes("/api/pay/fallback/");

/**
 * The gateway's own payment page for an order whose pop-up couldn't be used: made once, kept on the order (either one
 * being paid pays the order). A payment that already went through is recorded and goes to the return page instead.
 * Null: the order is unknown or too old to pay.
 */
export async function orderFallback(
  tx: UserTx,
  orderId: string,
  origin: string,
  opts: { back?: string | null; cancelUrl?: string | null; afterPaid?: AfterPaid } = {},
  f: typeof fetch = fetch,
): Promise<string | null> {
  const confirmed = await confirmOrder(tx, orderId, f, opts.afterPaid);
  if (!confirmed) return null;
  const back = portalBack(opts.back);
  const done = `${origin.replace(/\/+$/, "")}/pay/return?order=${orderId}${back ? `&back=${encodeURIComponent(back)}` : ""}`;
  if (confirmed.status !== "pending") return done;
  const o = await load(tx, orderId);
  if (!o || !payable(o)) return null;
  const { order, details } = o;
  const creds = o.creds!;
  if (order.provider === "paypal") {
    // The same PayPal order as the pop-up's, so only one of them can be paid; made again when it lapsed.
    const paypal = await requestFor(tx, o, origin, back, opts.cancelUrl);
    try {
      const page = await paypalOrderState(creds, await retryRef(tx, creds, orderId, order.provider_ref, f, paypal), f);
      return page.state === "open" ? page.url : done;
    } catch (error) {
      console.error("paypal page unavailable", (error as { name?: string })?.name ?? "error");
      throw new UserFacingError("Payment couldn't start. Please try again in a minute.");
    }
  }
  // A payment page from before pop-ups, or made here already.
  if (details.checkoutUrl && !ownFallback(details.checkoutUrl)) return details.checkoutUrl;
  const req = await requestFor(tx, o, origin, back, opts.cancelUrl);
  if (order.provider === "payu") {
    await retryRef(tx, creds, orderId, order.provider_ref, f);
    return req.startUrl!;
  }
  if (order.provider === "instamojo") {
    const popup = await resumePopup(creds, order.provider_ref, req, f).catch(() => null);
    return popup?.gateway === "instamojo" ? popup.url : null;
  }
  const saveCard = order.provider === "stripe" && !back && !!details.productId && (await productHasOffers(tx, details.productId));
  let page;
  try {
    page = await createCheckout(creds, { ...req, saveCard }, f);
  } catch (error) {
    if (error instanceof ProviderError) throw new UserFacingError(`Payment couldn't start: ${error.message}`);
    console.error("payment provider unreachable", (error as { name?: string })?.name ?? "error");
    throw new UserFacingError("Payment couldn't start. Please try again in a minute.");
  }
  const [r] = await tx.execute<{ url: string | null }>(sql`select app.order_set_fallback(${orderId}::uuid, ${page.providerRef}, ${page.url}) as url`);
  if (order.provider === "stripe") await expireStripeSession(creds, order.provider_ref, f);
  return r?.url ?? done;
}

/**
 * The jobs tick: asks the gateways about recent pending orders, so a payment counts when the buyer closed the tab and no
 * webhook came (e.g. an account that hasn't added the new Razorpay events yet). The gateway is asked outside any
 * transaction; recording is the same idempotent step as everywhere else.
 */
export async function runPaymentChecks(
  run: <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>,
  afterPaid: (tx: UserTx) => AfterPaid,
  opts: { limit?: number; deadline?: number } = {},
  f: typeof fetch = fetch,
): Promise<{ checked: number; paid: number }> {
  const ids = (await run((tx) => tx.execute<{ id: string }>(sql`select id from app.orders_to_check(${opts.limit ?? 10}) as id`))).map((r) => r.id);
  // A gateway that hangs can't hold the tick up.
  const timed: typeof fetch = (input, init) => f(input, { ...init, signal: AbortSignal.timeout(8000) });
  let paid = 0;
  let checked = 0;
  for (let i = 0; i < ids.length; i += 5) {
    if (opts.deadline && Date.now() > opts.deadline) break;
    const done = await Promise.all(
      ids.slice(i, i + 5).map(async (id) => {
        try {
          const o = await run((tx) => load(tx, id));
          if (!o?.creds || o.order.status !== "pending") return false;
          const res = await firstPaidRef(o.creds, [o.order.provider_ref, o.details.fallbackRef].filter((r): r is string => !!r), timed, { orderId: o.order.id, amount: o.order.amount, currency: o.order.currency });
          if (!res) return false;
          await run(async (tx) => {
            const [m] = await tx.execute<{ id: string | null }>(sql`select app.mark_order_paid(${o.order.sub_account_id}, ${o.order.provider}, ${res.ref}, ${res.paymentId}) as id`);
            if (m?.id) await afterPaid(tx)(m.id);
          });
          return true;
        } catch (error) {
          console.error("payment check failed", (error as { name?: string })?.name ?? "error");
          return false;
        }
      }),
    );
    checked += done.length;
    paid += done.filter(Boolean).length;
  }
  return { checked, paid };
}
