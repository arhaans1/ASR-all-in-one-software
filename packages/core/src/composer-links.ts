/**
 * "Insert link" in the inbox composer (docs/CONVERSATIONS.md "Insert a link"; GHL's calendar / payment / trigger link
 * buttons): the account's booking pages, forms, checkouts and webinars, and its trigger links signed for the
 * conversation's contact, so a click is tracked against them. Read as the signed-in person: what their role can't see
 * isn't offered.
 */
import { calendars, contacts, forms, products, triggerLinks, webinars, type UserTx } from "@asr/db";
import { and, asc, eq } from "drizzle-orm";
import { UserFacingError } from "./errors";
import { triggerLinkToken } from "./trigger-links";

export const COMPOSER_LINK_KINDS = {
  trigger_link: "Trigger links (tracked)",
  calendar: "Booking pages",
  form: "Forms",
  product: "Checkouts",
  webinar: "Webinars",
} as const;
export type ComposerLinkKind = keyof typeof COMPOSER_LINK_KINDS;
export type ComposerLinkChoice = { kind: ComposerLinkKind; id: string; name: string };

const LIMIT = 100;

/** What the composer offers, in the order of COMPOSER_LINK_KINDS (live items only). */
export async function composerLinkChoices(tx: UserTx, subAccountId: string): Promise<ComposerLinkChoice[]> {
  const [links, cals, fs, ps, ws] = [
    await tx.select({ id: triggerLinks.id, name: triggerLinks.name }).from(triggerLinks).where(eq(triggerLinks.subAccountId, subAccountId)).orderBy(asc(triggerLinks.name)).limit(LIMIT),
    await tx.select({ id: calendars.id, name: calendars.name }).from(calendars).where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.status, "active"))).orderBy(asc(calendars.name)).limit(LIMIT),
    await tx.select({ id: forms.id, name: forms.name }).from(forms).where(and(eq(forms.subAccountId, subAccountId), eq(forms.status, "active"))).orderBy(asc(forms.name)).limit(LIMIT),
    await tx.select({ id: products.id, name: products.name }).from(products).where(and(eq(products.subAccountId, subAccountId), eq(products.status, "active"))).orderBy(asc(products.name)).limit(LIMIT),
    await tx.select({ id: webinars.id, name: webinars.title }).from(webinars).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.status, "published"))).orderBy(asc(webinars.title)).limit(LIMIT),
  ];
  const tag = (kind: ComposerLinkKind) => (r: { id: string; name: string }): ComposerLinkChoice => ({ kind, id: r.id, name: r.name });
  return [...links.map(tag("trigger_link")), ...cals.map(tag("calendar")), ...fs.map(tag("form")), ...ps.map(tag("product")), ...ws.map(tag("webinar"))];
}

/**
 * The address to drop into the message. Booking pages, forms, checkouts and webinars are their public pages; a
 * trigger link is the contact's own tracked copy (/l/<token>), so the click is recorded on them and can start
 * "Trigger link clicked" automations.
 */
export async function composerLinkUrl(
  tx: UserTx,
  subAccountId: string,
  input: { kind: string; id: string; contactId: string | null },
  origin: string,
): Promise<string> {
  const base = origin.replace(/\/+$/, "");
  const one = async (rows: Promise<{ id: string }[]>) => (await rows)[0] ?? null;
  const gone = () => new UserFacingError("That link isn't available any more.");
  if (!/^[0-9a-f-]{36}$/i.test(input.id)) throw gone();
  switch (input.kind) {
    case "trigger_link": {
      const link = await one(tx.select({ id: triggerLinks.id }).from(triggerLinks).where(and(eq(triggerLinks.subAccountId, subAccountId), eq(triggerLinks.id, input.id))));
      if (!link) throw gone();
      // Only a contact in this account gets their own copy; otherwise the plain (untracked-person) link.
      const contact = input.contactId && /^[0-9a-f-]{36}$/i.test(input.contactId)
        ? await one(tx.select({ id: contacts.id }).from(contacts).where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.id, input.contactId))))
        : null;
      return `${base}/l/${triggerLinkToken(link.id, contact?.id ?? null)}`;
    }
    case "calendar":
      if (!(await one(tx.select({ id: calendars.id }).from(calendars).where(and(eq(calendars.subAccountId, subAccountId), eq(calendars.id, input.id), eq(calendars.status, "active")))))) throw gone();
      return `${base}/book/${input.id}`;
    case "form":
      if (!(await one(tx.select({ id: forms.id }).from(forms).where(and(eq(forms.subAccountId, subAccountId), eq(forms.id, input.id), eq(forms.status, "active")))))) throw gone();
      return `${base}/f/${input.id}`;
    case "product":
      if (!(await one(tx.select({ id: products.id }).from(products).where(and(eq(products.subAccountId, subAccountId), eq(products.id, input.id), eq(products.status, "active")))))) throw gone();
      return `${base}/pay/${input.id}`;
    case "webinar":
      if (!(await one(tx.select({ id: webinars.id }).from(webinars).where(and(eq(webinars.subAccountId, subAccountId), eq(webinars.id, input.id), eq(webinars.status, "published")))))) throw gone();
      return `${base}/w/${input.id}`;
    default:
      throw gone();
  }
}
