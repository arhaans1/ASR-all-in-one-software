import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Thin clients for the client's own Razorpay / Stripe account (plain fetch, no SDKs). Money goes
 * straight to the client; we only create a hosted checkout and confirm it was paid.
 */

export type ProviderKey = "razorpay" | "stripe";
export type Credentials = { provider: ProviderKey; publicKey: string | null; secret: string };
export type CheckoutRequest = {
  orderId: string;
  amount: number;
  currency: string;
  productName: string;
  description: string | null;
  customer: { name: string; email: string; phone: string };
  returnUrl: string;
  cancelUrl: string;
};
export type CheckoutResult = { providerRef: string; url: string };

export class ProviderError extends Error {}

type Fetch = typeof fetch;

function form(data: Record<string, string | number | undefined>) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(data)) if (v !== undefined && v !== "") p.set(k, String(v));
  return p;
}

async function json(res: Response) {
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const err = body.error as { description?: string; message?: string } | undefined;
    throw new ProviderError(err?.description ?? err?.message ?? `Payment provider returned ${res.status}`);
  }
  return body;
}

const razorpayAuth = (c: Credentials) => `Basic ${Buffer.from(`${c.publicKey}:${c.secret}`).toString("base64")}`;

export async function createCheckout(c: Credentials, req: CheckoutRequest, f: Fetch = fetch): Promise<CheckoutResult> {
  if (c.provider === "razorpay") {
    const body = await json(
      await f("https://api.razorpay.com/v1/payment_links", {
        method: "POST",
        headers: { Authorization: razorpayAuth(c), "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: req.amount,
          currency: req.currency,
          description: req.productName.slice(0, 2048),
          reference_id: req.orderId.replace(/-/g, "").slice(0, 40),
          customer: { name: req.customer.name, email: req.customer.email, ...(req.customer.phone ? { contact: req.customer.phone } : {}) },
          notify: { sms: false, email: false },
          callback_url: req.returnUrl,
          callback_method: "get",
          notes: { order_id: req.orderId },
        }),
      }),
    );
    return { providerRef: String(body.id), url: String(body.short_url) };
  }
  const body = await json(
    await f("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${c.secret}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: form({
        mode: "payment",
        success_url: req.returnUrl,
        cancel_url: req.cancelUrl,
        customer_email: req.customer.email,
        client_reference_id: req.orderId,
        "metadata[order_id]": req.orderId,
        "line_items[0][quantity]": 1,
        "line_items[0][price_data][currency]": req.currency.toLowerCase(),
        "line_items[0][price_data][unit_amount]": req.amount,
        "line_items[0][price_data][product_data][name]": req.productName,
        "line_items[0][price_data][product_data][description]": req.description ?? undefined,
      }),
    }),
  );
  return { providerRef: String(body.id), url: String(body.url) };
}

/** Asks the provider whether a checkout was paid. Returns the payment id when it was. */
export async function checkPaid(c: Credentials, providerRef: string, f: Fetch = fetch): Promise<{ paid: boolean; paymentId: string | null }> {
  if (!/^[\w-]{4,200}$/.test(providerRef)) return { paid: false, paymentId: null };
  if (c.provider === "razorpay") {
    const body = await json(await f(`https://api.razorpay.com/v1/payment_links/${providerRef}`, { headers: { Authorization: razorpayAuth(c) } }));
    const payments = (body.payments as { payment_id?: string; status?: string }[] | null) ?? [];
    const captured = payments.find((p) => p.status === "captured");
    return { paid: body.status === "paid", paymentId: captured?.payment_id ?? null };
  }
  const body = await json(await f(`https://api.stripe.com/v1/checkout/sessions/${providerRef}`, { headers: { Authorization: `Bearer ${c.secret}` } }));
  return { paid: body.payment_status === "paid", paymentId: (body.payment_intent as string | null) ?? null };
}

/** Checks the keys work (used when a client connects their account). */
export async function verifyCredentials(c: Credentials, f: Fetch = fetch) {
  const res =
    c.provider === "razorpay"
      ? await f("https://api.razorpay.com/v1/payment_links?count=1", { headers: { Authorization: razorpayAuth(c) } })
      : await f("https://api.stripe.com/v1/balance", { headers: { Authorization: `Bearer ${c.secret}` } });
  if (res.status === 401 || res.status === 403) throw new ProviderError("The payment provider rejected these keys.");
  await json(res);
}

const safeEqual = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Razorpay webhook signature: hex HMAC-SHA256 of the raw body. */
export function verifyRazorpaySignature(secret: string, rawBody: string, headers: Headers) {
  const sig = headers.get("x-razorpay-signature") ?? "";
  if (!safeEqual(sig, createHmac("sha256", secret).update(rawBody).digest("hex"))) throw new ProviderError("Bad signature");
}

/** Stripe webhook signature: HMAC of "<t>.<body>", rejected when older than 5 minutes. */
export function verifyStripeSignature(secret: string, rawBody: string, headers: Headers, now = Date.now()) {
  const header = headers.get("stripe-signature") ?? "";
  const parts = Object.fromEntries(header.split(",").map((kv) => kv.split("=") as [string, string]));
  const t = Number(parts.t);
  const expected = createHmac("sha256", secret).update(`${parts.t}.${rawBody}`).digest("hex");
  const ok = header.split(",").some((kv) => kv.startsWith("v1=") && safeEqual(kv.slice(3), expected));
  if (!ok || !Number.isFinite(t) || Math.abs(now / 1000 - t) > 300) throw new ProviderError("Bad signature");
}

export type WebhookEvent = { kind: "paid"; providerRef: string; paymentId: string | null } | { kind: "ignored" };

/** Verifies a webhook's signature and extracts a "paid" event. Throws if the signature is wrong. */
export function parseWebhook(provider: ProviderKey, secret: string, rawBody: string, headers: Headers, now = Date.now()): WebhookEvent {
  if (provider === "razorpay") {
    verifyRazorpaySignature(secret, rawBody, headers);
    const body = JSON.parse(rawBody) as { event?: string; payload?: { payment_link?: { entity?: { id?: string } }; payment?: { entity?: { id?: string } } } };
    if (body.event !== "payment_link.paid") return { kind: "ignored" };
    const ref = body.payload?.payment_link?.entity?.id;
    return ref ? { kind: "paid", providerRef: ref, paymentId: body.payload?.payment?.entity?.id ?? null } : { kind: "ignored" };
  }
  verifyStripeSignature(secret, rawBody, headers, now);
  const body = JSON.parse(rawBody) as { type?: string; data?: { object?: { id?: string; payment_status?: string; payment_intent?: string } } };
  const obj = body.data?.object;
  if ((body.type === "checkout.session.completed" || body.type === "checkout.session.async_payment_succeeded") && obj?.payment_status === "paid" && obj.id) {
    return { kind: "paid", providerRef: obj.id, paymentId: obj.payment_intent ?? null };
  }
  return { kind: "ignored" };
}
