import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { resolveDomain } from "./domains";
import { appOrigin } from "./trigger-links";

/**
 * Contact links (docs/CUSTOM-PAGES.md "The visitor's name on the next page"). After a form, the page it sends people to
 * gets `asr_c=<token>` in its address: the contact's id, the account and an expiry, signed with a key of its own. The
 * token never holds the person's details. With it the next page can show their first name (`/api/forms/contact-link`), and a
 * booking form books them without asking for their email or phone again (the server looks them up). Only pages of the
 * same account get it: the app's own addresses and the account's connected domains, never outside sites.
 */

export const CONTACT_LINK_PARAM = "asr_c";
const DAYS = 30;

function linkKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("contact-link").digest();
}
const sign = (body: string) => createHmac("sha256", linkKey()).update(body).digest("base64url").slice(0, 27);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** `<account id>.<contact id>.<expiry, base 36 seconds>.<signature>`. */
export function contactLinkToken(contactId: string, subAccountId: string, now = Date.now()): string {
  const exp = Math.floor(now / 1000 + DAYS * 86_400).toString(36);
  const body = `${subAccountId.toLowerCase()}.${contactId.toLowerCase()}.${exp}`;
  return `${body}.${sign(body)}`;
}

/** The account and contact the token names, while it's unexpired and signed by us; else null. */
export function verifyContactLinkToken(token: unknown, now = Date.now()): { subAccountId: string; contactId: string } | null {
  if (typeof token !== "string" || token.length > 160) return null;
  const [sub, id, exp, sig, ...rest] = token.split(".");
  if (!sub || !id || !exp || !sig || rest.length || !UUID.test(sub) || !UUID.test(id) || !/^[0-9a-z]{1,10}$/.test(exp)) return null;
  if (parseInt(exp, 36) * 1000 < now) return null;
  try {
    const expected = sign(`${sub}.${id}.${exp}`);
    return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected)) ? { subAccountId: sub, contactId: id } : null;
  } catch {
    return null;
  }
}

/** How long after the link was made the next pages may fill in the person's email and phone (their name: always). */
export const CONTACT_LINK_PREFILL_HOURS = 48;

/** True while a checked token is fresh enough to fill in the person's email and phone on the next pages' forms. */
export function contactLinkFillsDetails(token: unknown, now = Date.now()): boolean {
  if (!verifyContactLinkToken(token, now)) return false;
  const exp = parseInt(String(token).split(".")[2]!, 36) * 1000;
  return exp - DAYS * 86_400_000 + CONTACT_LINK_PREFILL_HOURS * 3_600_000 >= now;
}

/**
 * The address with the contact's token added, when it's a page of this account (relative, on the app, or on one of the
 * account's connected domains: withAnon, app.resolve_domain). Anything else, or any failure, returns it unchanged.
 */
export async function withContactLink(tx: UserTx, url: string | null, contactId: string | null, subAccountId: string): Promise<string | null> {
  if (!url || !contactId) return url;
  try {
    if (!(await isAccountPage(tx, url, subAccountId))) return url;
    const u = new URL(url, "https://app.invalid");
    u.searchParams.set(CONTACT_LINK_PARAM, contactLinkToken(contactId, subAccountId));
    return url.startsWith("/") ? `${u.pathname}${u.search}${u.hash}` : u.toString();
  } catch {
    return url;
  }
}

/** True for a relative address, one on the app, or one on the account's connected domains (withAnon or withService). */
export async function isAccountPage(tx: UserTx, url: string, subAccountId: string): Promise<boolean> {
  if (url.startsWith("/") && !url.startsWith("//")) return true;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return false;
  const app = appOrigin();
  if (app && u.origin === new URL(app).origin) return true;
  return tx.transaction(async (sp) => (await resolveDomain(sp, u.hostname))?.subAccountId === subAccountId).catch(() => false);
}

export type ContactLinkPerson = { firstName: string | null; lastName: string | null; email: string | null; phone: string | null };

/** The contact behind a checked token (withService: app.contact_link_contact). Server only: never send email or phone back. */
export async function contactLinkPerson(tx: UserTx, contactId: string, subAccountId: string): Promise<ContactLinkPerson | null> {
  const [r] = await tx.execute<{ first_name: string | null; last_name: string | null; email: string | null; phone: string | null }>(
    sql`select * from app.contact_link_contact(${contactId}::uuid, ${subAccountId}::uuid)`,
  );
  return r ? { firstName: r.first_name, lastName: r.last_name, email: r.email, phone: r.phone } : null;
}
