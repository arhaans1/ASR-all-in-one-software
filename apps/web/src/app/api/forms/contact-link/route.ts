import { contactLinkFillsDetails, contactLinkPerson, verifyContactLinkToken } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

const CORS = { "access-control-allow-origin": "*", "cache-control": "private, no-store" } as const;
const SAME_SITE = { "cache-control": "private, no-store", "referrer-policy": "no-referrer" } as const;

/**
 * The visitor's name for a page reached from a form (docs/CUSTOM-PAGES.md "The visitor's name on the next page"):
 * `?t=` is the signed contact link (`asr_c`) the form's (or the payment's) redirect carried. Only the first and last name
 * come back, to any page.
 *
 * `&fill=1` (forms and booking forms on the account's own pages, same origin only: no CORS): also the email and phone,
 * so the form opens filled in for the person (docs/PAYMENTS.md "After paying: the next step"); only for a link made in
 * the last 48 hours (CONTACT_LINK_PREFILL_HOURS), so an old shared address no longer shows them.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("t");
  const fill = url.searchParams.get("fill") === "1";
  const headers = fill ? SAME_SITE : CORS;
  const link = verifyContactLinkToken(token);
  if (!link) return Response.json({ known: false }, { headers });
  const person = await withService(getDatabase(), (tx) => contactLinkPerson(tx, link.contactId, link.subAccountId)).catch(() => null);
  if (!person) return Response.json({ known: false }, { headers });
  const names = { known: true, firstName: person.firstName ?? "", lastName: person.lastName ?? "" };
  if (!fill || !contactLinkFillsDetails(token)) return Response.json(names, { headers });
  return Response.json({ ...names, email: person.email ?? "", phone: person.phone ?? "" }, { headers });
}
