import "server-only";
import type { CheckoutPopup } from "@asr/core";
import type { StartedPayment } from "./checkout-popup";
import { clientDomainAccount, requestHost } from "./hosts";
import { configuredAppHosts, isPagesHost } from "./pages-origin";

/** What a page that can open pop-ups gets for a started payment (lib/checkout-popup.ts `pay`). */
export function startedPayment(r: { orderId?: string; url: string; popup?: CheckoutPopup | null }, origin: string, back?: string | null): StartedPayment {
  if (!r.popup || !r.orderId) return { url: r.url, ...(r.orderId ? { orderId: r.orderId } : {}) };
  const b = back ? `back=${encodeURIComponent(back)}` : "";
  return {
    orderId: r.orderId,
    url: r.url,
    popup: r.popup,
    returnUrl: `${origin}/pay/return?order=${r.orderId}${b ? `&${b}` : ""}`,
    pageUrl: `${origin}/pay/order/${r.orderId}${b ? `?${b}` : ""}`,
  };
}

/**
 * A page a buyer may be sent back to after a payment that didn't go through: the address this request came to, the app,
 * the pages host, or the order's own client account's domain. Null for anything else.
 */
export async function buyerPage(raw: unknown, subAccountId: string | null, headers: Headers): Promise<string | null> {
  if (typeof raw !== "string" || raw.length > 2000 || !/^https?:\/\//i.test(raw) || !URL.canParse(raw)) return null;
  const u = new URL(raw);
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase();
  const own = host === requestHost(headers) || configuredAppHosts().includes(host) || isPagesHost(host);
  if (!own && (u.protocol !== "https:" || !subAccountId || (await clientDomainAccount(host).catch(() => null)) !== subAccountId)) return null;
  return u.toString();
}

/** Limits how often one visitor can ask about an order (in this server's memory). */
const hits = new Map<string, number[]>();
export function tooManyFor(key: string, headers: Headers, max: number): boolean {
  const ip = (headers.get("x-forwarded-for") ?? "").split(",")[0]!.trim() || "unknown";
  const now = Date.now();
  const recent = (hits.get(`${key}:${ip}`) ?? []).filter((t) => now - t < 600_000);
  recent.push(now);
  if (hits.size > 5000) hits.clear();
  hits.set(`${key}:${ip}`, recent);
  return recent.length > max;
}
