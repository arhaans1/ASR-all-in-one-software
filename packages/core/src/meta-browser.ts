import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { contactLinkPerson } from "./contact-links";
import { buildUserData, type CapiIdentity } from "./meta-capi";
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
    tx.execute<{ e: { sub_account_id: string; contact_id?: string | null; event_name: string; event_id: string; amount: number | null; currency: string | null } | null }>(
      sql`select app.meta_thankyou_event(${v.kind}, ${v.id}::uuid) as e`,
    ),
  );
  const e = row?.e;
  if (!e || e.sub_account_id !== pageSubAccountId) return null;
  // The buyer, hashed, for the Pixel's advanced matching (same person and external_id as the server's event).
  const buyer = e.contact_id ? await knownVisitor(run, e.contact_id, e.sub_account_id).catch(() => null) : null;
  return { eventName: e.event_name, eventId: e.event_id, value: typeof e.amount === "number" ? e.amount / 100 : null, currency: e.currency, matching: buyer?.am ?? null };
}

// ── Known visitors: Pixel advanced matching and relayed events (docs/FUNNELS.md "Meta events") ─────

/** How long a browser keeps a visitor's key and hashed details after a form. */
export const VISITOR_KEY_DAYS = 90;

/**
 * The key a browser keeps after a form so its later relayed events (asrTracking.event) carry the same person as the
 * server's: `<account id>.<contact id>.<expiry, base 36 seconds>.<signature>`. It names no details; the server looks
 * the contact up, and only for the page's own account.
 */
export function visitorKey(contactId: string, subAccountId: string, now = Date.now()): string {
  const exp = Math.floor(now / 1000 + VISITOR_KEY_DAYS * 86_400).toString(36);
  const body = `${subAccountId.toLowerCase()}.${contactId.toLowerCase()}.${exp}`;
  return `${body}.${mac("meta-visitor", body)}`;
}

export function verifyVisitorKey(token: unknown, now = Date.now()): { subAccountId: string; contactId: string } | null {
  if (typeof token !== "string" || token.length > 160) return null;
  const [sub, id, exp, sig, ...rest] = token.split(".");
  if (!sub || !id || !exp || !sig || rest.length || !UUID.test(sub) || !UUID.test(id) || !/^[0-9a-z]{1,10}$/.test(exp)) return null;
  if (parseInt(exp, 36) * 1000 < now) return null;
  return same(sig, mac("meta-visitor", `${sub}.${id}.${exp}`)) ? { subAccountId: sub.toLowerCase(), contactId: id.toLowerCase() } : null;
}

/** Advanced matching for the browser Pixel: SHA-256 hashes only (and the two-letter country), never the details. */
export type BrowserMatching = Partial<Record<"em" | "ph" | "fn" | "ln" | "ct" | "st" | "zp" | "country" | "external_id", string>>;
const MATCH_KEYS = ["em", "ph", "fn", "ln", "ct", "st", "zp", "country", "external_id"] as const;

/** The browser's copy of the user_data the server sends: the same normalised hashes (one value each), external_id included. */
export function browserMatchingFrom(userData: Record<string, unknown>): BrowserMatching {
  const out: BrowserMatching = {};
  for (const k of MATCH_KEYS) {
    const v = userData[k];
    const one = Array.isArray(v) ? v[0] : v;
    if (typeof one === "string" && /^[0-9a-f]{64}$/.test(one)) out[k] = one;
  }
  return out;
}

/**
 * After a form: the hashed details for the page's Pixel (advanced matching) and the visitor's key, for the contact the
 * submission saved (withService: app.contact_link_contact, the account's own contact only). Null when there's none.
 */
export async function knownVisitor(run: Runner, contactId: string | null, subAccountId: string | null): Promise<{ am: BrowserMatching; ak: string } | null> {
  if (!contactId || !subAccountId || !UUID.test(contactId) || !UUID.test(subAccountId)) return null;
  const person = await run((tx) => contactLinkPerson(tx, contactId, subAccountId));
  if (!person) return null;
  const { userData } = buildUserData({ email: person.email, phone: person.phone, firstName: person.firstName, lastName: person.lastName, externalId: contactId.toLowerCase() });
  return { am: browserMatchingFrom(userData), ak: visitorKey(contactId, subAccountId) };
}

/** The person a relayed event is about, from the browser's visitor key: only a contact of the page's own account. */
export async function visitorIdentity(run: Runner, key: unknown, pageSubAccountId: string): Promise<CapiIdentity | null> {
  const v = verifyVisitorKey(key);
  if (!v || v.subAccountId !== pageSubAccountId.toLowerCase()) return null;
  const person = await run((tx) => contactLinkPerson(tx, v.contactId, v.subAccountId)).catch(() => null);
  if (!person) return null;
  return { email: person.email, phone: person.phone, firstName: person.firstName, lastName: person.lastName, externalId: v.contactId };
}

/**
 * The Meta event a form submission's Pixel fires (docs/FORMS.md "Meta event"), the same as the server's automatic
 * event: the form's own event, or null for the person's repeat Lead in the same funnel (app.meta_form_event_name).
 * undefined when the submission isn't found (the caller keeps the form's setting).
 */
export async function metaFormEvent(run: Runner, formId: string, eventId: string | undefined): Promise<string | null | undefined> {
  if (!UUID.test(formId) || !eventId) return undefined;
  const [row] = await run((tx) => tx.execute<{ e: { event: string | null } | null }>(sql`select app.meta_form_event(${formId}::uuid, ${eventId}) as e`));
  return row?.e ? row.e.event : undefined;
}

/** knownVisitor for a booking the visitor just made (the booking page's reply): its contact, made in the last 10 minutes. */
export async function knownVisitorForAppointment(run: Runner, appointmentId: string): Promise<{ am: BrowserMatching; ak: string } | null> {
  if (!UUID.test(appointmentId)) return null;
  const [row] = await run((tx) => tx.execute<{ a: { contact_id: string; sub_account_id: string } | null }>(sql`select app.meta_appointment_contact(${appointmentId}::uuid) as a`));
  return row?.a ? knownVisitor(run, row.a.contact_id, row.a.sub_account_id) : null;
}

/** knownVisitor for a webinar registration the visitor just made (the registration page's reply), by its browser event id. */
export async function knownVisitorForRegistration(run: Runner, webinarId: string, eventId: unknown): Promise<{ am: BrowserMatching; ak: string } | null> {
  if (!UUID.test(webinarId) || typeof eventId !== "string" || !eventId) return null;
  const [row] = await run((tx) => tx.execute<{ a: { contact_id: string; sub_account_id: string } | null }>(sql`select app.meta_registration_contact(${webinarId}::uuid, ${eventId}) as a`));
  return row?.a ? knownVisitor(run, row.a.contact_id, row.a.sub_account_id) : null;
}

/**
 * The webinar registration page's Pixel (docs/WEBINARS.md "Meta Pixel on the registration page"): the dataset that gets
 * the automatic CompleteRegistration and that event's name, so the page fires the same event with the same id. Null when
 * the webinar sends no Meta events.
 */
export async function webinarMetaPixel(run: Runner, webinarId: string): Promise<{ pixelId: string; event: string } | null> {
  if (!UUID.test(webinarId)) return null;
  const [row] = await run((tx) => tx.execute<{ p: { pixel_id: string; event: string } | null }>(sql`select app.webinar_meta_pixel(${webinarId}::uuid) as p`));
  const p = row?.p;
  return p && /^[0-9]{5,20}$/.test(p.pixel_id) && /^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(p.event) ? { pixelId: p.pixel_id, event: p.event } : null;
}

/** knownVisitor for a website page's form: only when the page sends Meta events (it has a dataset, so a Pixel). */
export async function knownVisitorForPage(run: Runner, pageId: string, contactId: string | null): Promise<{ am: BrowserMatching; ak: string } | null> {
  if (!contactId || !UUID.test(pageId)) return null;
  const [row] = await run((tx) => tx.execute<{ t: { sub_account_id: string; dataset_id: string | null } | null }>(sql`select app.meta_relay_target(${pageId}::uuid) as t`));
  return row?.t?.dataset_id ? knownVisitor(run, contactId, row.t.sub_account_id) : null;
}

