import { createHmac, timingSafeEqual } from "node:crypto";
import { sql } from "drizzle-orm";
import type { UserTx } from "@asr/db";
import { clientOrigins } from "./client-origin";
import { verifyThankYouRef } from "./meta-browser";
import { pageLiveHost } from "./next-step";

/**
 * Paid VSL call booking (docs/FUNNELS.md "Paid VSL call booking"): the watch page's locked video. Access comes from the
 * signed thank-you reference the checkout adds after a payment (?asr_ty=, a paid order for the funnel's product) or the
 * contact's own signed watch link (?v=, sent by the funnel's emails). The page counts seconds actually played while in
 * view and sends beats; app.vsl_watch caps them and unlocks the "Book your call" button.
 *
 * Either one is checked once: the page then sets a signed watch-pass cookie (httpOnly, this host and this page's path)
 * and sends the browser on to the address without the token, so later visits in the same browser open from the cookie.
 * The after-payment reference opens it for 24 hours after the payment (while the order is paid); ?v= links never expire.
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function mac(value: string, purpose = "paid-vsl-watch") {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  const key = createHmac("sha256", Buffer.from(raw, "base64")).update(purpose).digest();
  return createHmac("sha256", key).update(value).digest("base64url").slice(0, 22);
}

/** The contact's watch token for one page: "<contact id>.<signature>" (doesn't expire; it only opens this video). */
export const vslWatchToken = (pageId: string, contactId: string) => `${contactId}.${mac(`${pageId}:${contactId}`)}`;

export function verifyVslWatchToken(pageId: string, token: unknown): string | null {
  if (typeof token !== "string" || token.length > 80) return null;
  const [contactId, sig] = token.split(".");
  if (!contactId || !sig || !UUID.test(contactId) || !UUID.test(pageId)) return null;
  const want = mac(`${pageId}:${contactId}`);
  return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want)) ? contactId : null;
}

/** The query parameter carrying the watch token. */
export const VSL_WATCH_PARAM = "v";

/**
 * The contact's own link to a watch page: on the account's live domain when it has one (`host`, app.page_live_host:
 * https://<domain>/<slug>), else the app's address (/p/<account>/<slug>). The same token works on both.
 */
export const vslWatchLink = (origin: string, subAccountId: string, slug: string, pageId: string, contactId: string, host?: string | null) =>
  `${host ? `https://${host}/${slug}` : `${origin}/p/${subAccountId}/${slug}`}?${VSL_WATCH_PARAM}=${encodeURIComponent(vslWatchToken(pageId, contactId))}`;

// ── The watch pass (a cookie after the link was checked once) ───────────────────────────────

/** The watch-pass cookie: one per watch page path on a host (its Path is the page's address). */
export const VSL_PASS_COOKIE = "asr_vw";
/** How long a browser keeps the pass. */
export const VSL_PASS_DAYS = 90;
/** The after-payment reference (?asr_ty=) the watch page moved into a short-lived cookie, for the Purchase Pixel event. */
export const VSL_THANK_YOU_COOKIE = "asr_vty";
export const VSL_THANK_YOU_MINUTES = 15;

const passBody = (host: string, pageId: string, contactId: string, exp: string) => `${host.toLowerCase()}|${pageId.toLowerCase()}|${contactId.toLowerCase()}|${exp}`;

/** `<contact id>.<expiry, base 36 seconds>.<signature over host, page, contact and expiry>`. */
export function vslPassValue(host: string, pageId: string, contactId: string, now = Date.now()): string {
  const exp = Math.floor(now / 1000 + VSL_PASS_DAYS * 86_400).toString(36);
  return `${contactId.toLowerCase()}.${exp}.${mac(passBody(host, pageId, contactId, exp), "paid-vsl-pass")}`;
}

/** The contact a pass names, for this host and page, while it's unexpired and signed by us; else null. */
export function verifyVslPass(value: unknown, host: string, pageId: string, now = Date.now()): string | null {
  if (typeof value !== "string" || value.length > 120 || !host || !UUID.test(pageId)) return null;
  const [contactId, exp, sig, ...rest] = value.split(".");
  if (!contactId || !exp || !sig || rest.length || !UUID.test(contactId) || !/^[0-9a-z]{1,10}$/.test(exp)) return null;
  if (parseInt(exp, 36) * 1000 < now) return null;
  const want = mac(passBody(host, pageId, contactId, exp), "paid-vsl-pass");
  return sig.length === want.length && timingSafeEqual(Buffer.from(sig), Buffer.from(want)) ? contactId.toLowerCase() : null;
}

/** The pass cookie's attributes: host-only (no Domain), this page's path, httpOnly, Secure, SameSite=Lax. */
export function vslPassCookie(host: string, pageId: string, contactId: string, path: string, now = Date.now()) {
  return { name: VSL_PASS_COOKIE, value: vslPassValue(host, pageId, contactId, now), path, maxAge: VSL_PASS_DAYS * 86_400, httpOnly: true, secure: true, sameSite: "lax" as const };
}

export type VslWatchAccess = {
  /** How this visit got in: its watch link (?v=), the after-payment reference (?asr_ty=) or the watch-pass cookie. */
  source: "link" | "payment" | "pass";
  contactId: string;
  token: string;
  firstName: string;
  watched: number;
  position: number;
  unlockSeconds: number;
  unlocked: boolean;
};

type OpenRow = { contact_id: string; first_name: string; watched: number; position: number; unlock_seconds: number; unlocked: boolean };

/**
 * Who may watch this page's locked video (null: nobody, show the locked message). `watch`: the ?v= token; `thankYou`:
 * the ?asr_ty= reference after a payment (24 hours, while the order is paid); `pass`: the watch-pass cookie, checked
 * against `host`. Runs as app_service.
 */
export async function openVslWatch(
  run: Run,
  pageId: string,
  opts: { watch?: string | null; thankYou?: string | null; pass?: string | null; host?: string | null },
): Promise<VslWatchAccess | null> {
  if (!UUID.test(pageId)) return null;
  const linked = opts.watch ? verifyVslWatchToken(pageId, opts.watch) : null;
  const ref = !linked && opts.thankYou ? verifyThankYouRef(opts.thankYou) : null;
  const order = ref?.kind === "o" ? ref.id : null;
  const passed = !linked && !order && opts.pass && opts.host ? verifyVslPass(opts.pass, opts.host, pageId) : null;
  const contact = linked ?? passed;
  if (!contact && !order) return null;
  const [row] = await run((tx) => tx.execute<{ r: OpenRow | null }>(sql`select app.vsl_watch_open(${pageId}::uuid, ${contact}::uuid, ${order}::uuid) as r`));
  const r = row?.r;
  if (!r) return null;
  return {
    source: linked ? "link" : order ? "payment" : "pass",
    contactId: r.contact_id,
    token: vslWatchToken(pageId, r.contact_id),
    firstName: r.first_name,
    watched: r.watched,
    position: r.position,
    unlockSeconds: r.unlock_seconds,
    unlocked: r.unlocked,
  };
}

export type VslBeat = { watched: number; unlockSeconds: number; unlocked: boolean };

/** Records one beat from the watch page (seconds played since the last one, and the position). */
export async function recordVslWatch(run: Run, input: { pageId: unknown; token: unknown; seconds: unknown; position: unknown }): Promise<VslBeat | null> {
  const pageId = typeof input.pageId === "string" && UUID.test(input.pageId) ? input.pageId : null;
  const contact = pageId ? verifyVslWatchToken(pageId, input.token) : null;
  if (!pageId || !contact) return null;
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(86_400, Math.floor(v))) : 0);
  const [row] = await run((tx) =>
    tx.execute<{ r: { watched: number; unlock_seconds: number; unlocked: boolean } | null }>(
      sql`select app.vsl_watch(${pageId}::uuid, ${contact}::uuid, ${num(input.seconds)}::int, ${num(input.position)}::int) as r`,
    ),
  );
  const r = row?.r;
  return r ? { watched: r.watched, unlockSeconds: r.unlock_seconds, unlocked: r.unlocked } : null;
}

/**
 * {{funnel.watch_link}} for an automation run: the contact's link to the funnel's watch page ("" if it has none), on the
 * account's live domain when it has one (app.page_live_host), else the app's address.
 */
export async function workflowWatchLink(run: Run, enrollmentId: string, origin: string | null): Promise<string> {
  const [row] = await run((tx) => tx.execute<{ w: { page_id: string; slug: string; sub_account_id: string; contact_id: string } | null }>(sql`select app.workflow_vsl_watch(${enrollmentId}::uuid) as w`));
  const w = row?.w;
  if (!w) return "";
  // The page's own live domain, else any working site domain of the account (each serves all of its published pages).
  const host = await run(async (tx) => {
    const live = await pageLiveHost(tx, w.sub_account_id, w.slug);
    if (live) return live;
    const { pages } = await clientOrigins(tx, w.sub_account_id);
    return pages ? new URL(pages).hostname : null;
  }).catch(() => null);
  if (!host && !origin) return "";
  return vslWatchLink(origin ?? "", w.sub_account_id, w.slug, w.page_id, w.contact_id, host);
}
