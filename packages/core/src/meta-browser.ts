import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { BrowserPixelEvent } from "./tracking-code";

/**
 * Signed references the browser carries for Meta events (T7), so it can never choose the dataset
 * or invent a payment:
 * - the page token in window.asrTracking (custom events relayed to the Conversions API resolve the
 *   dataset from the page), and
 * - the thank-you reference added to a product's thank-you address after a payment (the page fires
 *   the browser Purchase / Subscribe / StartTrial with the same event id as the server's).
 */

type Runner = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function key(purpose: string) {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update(purpose).digest();
}
const mac = (purpose: string, value: string) => createHmac("sha256", key(purpose)).update(value).digest("base64url").slice(0, 22);
function same(a: string, b: string) {
  return a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** The token a published page's tracker carries: "<page id>.<signature>". */
export const pageEventToken = (pageId: string) => `${pageId}.${mac("meta-page-event", pageId)}`;
export function verifyPageEventToken(token: unknown): string | null {
  if (typeof token !== "string" || token.length > 80) return null;
  const [id, sig] = token.split(".");
  if (!id || !sig || !UUID.test(id)) return null;
  return same(sig, mac("meta-page-event", id)) ? id : null;
}

/** The query parameter a thank-you page reads after a payment. */
export const THANK_YOU_PARAM = "asr_ty";

/** "o.<order id>.<sig>" or "s.<subscription id>.<sig>". */
export const thankYouRef = (kind: "o" | "s", id: string) => `${kind}.${id}.${mac("meta-thank-you", `${kind}.${id}`)}`;
export function verifyThankYouRef(ref: unknown): { kind: "o" | "s"; id: string } | null {
  if (typeof ref !== "string" || ref.length > 90) return null;
  const [kind, id, sig] = ref.split(".");
  if ((kind !== "o" && kind !== "s") || !id || !sig || !UUID.test(id)) return null;
  return same(sig, mac("meta-thank-you", `${kind}.${id}`)) ? { kind, id } : null;
}

/** Adds the thank-you reference to a product's thank-you address (http(s) only; anything else unchanged). */
export function withThankYouRef(url: string, ref: string): string {
  try {
    const u = new URL(url);
    if (u.protocol !== "https:" && u.protocol !== "http:") return url;
    u.searchParams.set(THANK_YOU_PARAM, ref);
    return u.toString();
  } catch {
    return url;
  }
}

/**
 * The browser event a thank-you page fires for a verified reference: only for a payment of the
 * page's own client account in the last two days, with the server event's name and id.
 */
export async function thankYouPixelEvent(run: Runner, ref: unknown, pageSubAccountId: string): Promise<BrowserPixelEvent | null> {
  const v = verifyThankYouRef(ref);
  if (!v) return null;
  const [row] = await run((tx) =>
    tx.execute<{ e: { sub_account_id: string; event_name: string; event_id: string; amount: number | null; currency: string | null } | null }>(sql`select app.meta_thankyou_event(${v.kind}, ${v.id}::uuid) as e`),
  );
  const e = row?.e;
  if (!e || e.sub_account_id !== pageSubAccountId) return null;
  return { eventName: e.event_name, eventId: e.event_id, value: typeof e.amount === "number" ? e.amount / 100 : null, currency: e.currency };
}
