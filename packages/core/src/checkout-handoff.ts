import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { cleanTracking, fillFromBrowser, type TrackingValues } from "./tracking";

/**
 * From a form to the checkout (docs/PAYMENTS.md "From a form to the checkout"). A funnel's form often sends people on to
 * a checkout on another address (the client's page domain → the app's /pay page), where none of the page's cookies
 * reach. The form's redirect carries a signed, short-lived hand-off (`asr_h`): the contact the form made or found. The
 * checkout prefills the buyer's details from it, links the order to that contact and stores the funnel's tracking (UTMs,
 * click ids, Meta's fbp / fbc) on the order, so the Purchase event matches the visit that led to it.
 */

export const HANDOFF_PARAM = "asr_h";
export const HANDOFF_HOURS = 6;

function key() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("checkout-handoff").digest();
}
const sign = (body: string) => createHmac("sha256", key()).update(body).digest("base64url").slice(0, 32);

/** `<contact id>.<expiry, base 36 seconds>.<signature>`. */
export function handoffToken(contactId: string, now = Date.now()): string {
  const body = `${contactId}.${Math.floor(now / 1000 + HANDOFF_HOURS * 3600).toString(36)}`;
  return `${body}.${sign(body)}`;
}

/** The contact a hand-off names, while it's unexpired and the signature checks out. */
export function verifyHandoffToken(token: unknown, now = Date.now()): string | null {
  if (typeof token !== "string" || token.length > 120) return null;
  const [id, exp, sig, ...rest] = token.split(".");
  if (!id || !exp || !sig || rest.length || !/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-z]{1,10}$/.test(exp)) return null;
  if (parseInt(exp, 36) * 1000 < now) return null;
  let expected: string;
  try {
    expected = sign(`${id}.${exp}`);
  } catch {
    return null;
  }
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? id.toLowerCase() : null;
}

const PAY_PATH = /^\/pay\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/?$/i;

/** A form's redirect with the hand-off added, when it goes to a checkout (/pay/<product>); other links as they are. */
export function withCheckoutHandoff(url: string, contactId: string | null | undefined, now = Date.now()): string {
  if (!contactId || !/^[0-9a-f-]{36}$/i.test(contactId)) return url;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return url;
  }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || !PAY_PATH.test(u.pathname)) return url;
  u.searchParams.set(HANDOFF_PARAM, handoffToken(contactId, now));
  return u.toString();
}

export type CheckoutHandoff = { contactId: string; name: string; email: string; phone: string; tracking: TrackingValues };

/**
 * The hand-off for a checkout (withService): the contact (only one in the product's client account) and the tracking of
 * their latest form response there in the last day. Null when the token is missing, expired, forged or for another account.
 */
export async function loadCheckoutHandoff(tx: UserTx, token: unknown, productId: string, now = Date.now()): Promise<CheckoutHandoff | null> {
  const contactId = verifyHandoffToken(token, now);
  if (!contactId || !/^[0-9a-f-]{36}$/i.test(productId)) return null;
  const [row] = await tx.execute<{ contact_id: string; name: string | null; email: string | null; phone: string | null; tracking: Record<string, unknown> | null }>(
    sql`select * from app.checkout_handoff(${contactId}::uuid, ${productId}::uuid)`,
  );
  if (!row) return null;
  return { contactId: row.contact_id, name: row.name ?? "", email: row.email ?? "", phone: row.phone ?? "", tracking: cleanTracking((row.tracking ?? {}) as TrackingValues) };
}

const digits = (s: string) => s.replace(/\D/g, "").slice(-10);

/** The buyer is the person the form was filled in for: same email, or same phone number (last ten digits). */
export function handoffMatches(h: Pick<CheckoutHandoff, "email" | "phone">, buyer: { email: string; phone?: string }): boolean {
  const email = buyer.email.trim().toLowerCase();
  if (email && h.email && email === h.email.trim().toLowerCase()) return true;
  const phone = digits(buyer.phone ?? "");
  return phone.length >= 8 && phone === digits(h.phone);
}

/**
 * The tracking an order keeps: the funnel's (from the form response) first, with the checkout request's browser, IP, page
 * and event id, which describe the purchase itself; gaps filled from the checkout's own visit.
 */
export function handoffTracking(h: CheckoutHandoff | null, request: TrackingValues): TrackingValues {
  if (!h || !Object.keys(h.tracking).length) return request;
  const funnel: TrackingValues = { ...h.tracking };
  for (const k of ["ip_address", "user_agent", "event_source_url", "event_id"] as const) {
    if (request[k]) funnel[k] = request[k];
    else delete funnel[k];
  }
  return fillFromBrowser(funnel, request);
}
