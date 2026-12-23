/**
 * What the buyer filled in on a checkout, kept in this tab for an hour: some payments leave the page (a gateway's payment
 * page, or Razorpay in Instagram's and Facebook's browsers), and coming back must not mean typing it all again.
 */
export type SavedDetails = {
  /** The form hand-off they came with (?asr_h): details from another form submission never come back. */
  from: string;
  name: string;
  email: string;
  phone: string;
  bump: boolean;
  coupon: string;
  quantity: number;
  /** The order they went to pay, once there is one. */
  orderId?: string;
};

const PREFIX = "asr_checkout_";
const key = (productId: string) => `${PREFIX}${productId}`;
const KEEP_MS = 3600_000;

/** On the pages host every account's pages share one origin, so nothing about a buyer is kept there (pages-host.ts). */
const onPagesHost = () => !!process.env.NEXT_PUBLIC_PAGES_ORIGIN && window.location.origin === process.env.NEXT_PUBLIC_PAGES_ORIGIN;

export function saveDetails(productId: string, d: SavedDetails) {
  if (onPagesHost()) return;
  try {
    sessionStorage.setItem(key(productId), JSON.stringify({ ...d, at: Date.now() }));
  } catch {
    // Private windows without storage: the form still works, it just isn't remembered.
  }
}

export function savedDetails(productId: string): SavedDetails | null {
  try {
    const d = JSON.parse(sessionStorage.getItem(key(productId)) ?? "null") as (SavedDetails & { at: number }) | null;
    if (!d || Date.now() - d.at > KEEP_MS) return null;
    const text = (v: unknown) => (typeof v === "string" ? v : "");
    return { from: text(d.from), name: text(d.name), email: text(d.email), phone: text(d.phone), bump: d.bump === true, coupon: text(d.coupon), quantity: Number(d.quantity) || 1, orderId: text(d.orderId) || undefined };
  } catch {
    return null;
  }
}

/** What to fill in again when the checkout opens: what they typed, unless that order was paid since (a new purchase starts empty). */
export async function detailsToRestore(productId: string, from: string): Promise<SavedDetails | null> {
  const s = savedDetails(productId);
  if (!s || s.from !== from) return null;
  if (!s.orderId) return s;
  try {
    const res = await fetch(`/api/pay/status/${s.orderId}`);
    if (!res.ok || ((await res.json()) as { paid?: boolean }).paid !== true) return s;
  } catch {
    return s;
  }
  forgetDetails();
  return null;
}

/** Paid: the next checkout starts empty again. */
export function forgetDetails() {
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith(PREFIX)) sessionStorage.removeItem(k);
  } catch {
    // Nothing was kept.
  }
}
