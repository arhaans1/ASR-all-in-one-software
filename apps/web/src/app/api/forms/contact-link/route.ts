import { contactLinkPerson, verifyContactLinkToken } from "@asr/core";
import { getDatabase, withService } from "@asr/db";

export const dynamic = "force-dynamic";

const CORS = { "access-control-allow-origin": "*", "cache-control": "private, no-store" } as const;

/**
 * The visitor's name for a page reached from a form (docs/CUSTOM-PAGES.md "The visitor's name on the next page"):
 * `?t=` is the signed contact link (`asr_c`) the form's redirect carried. Only the first and last name come back;
 * never the email or phone.
 */
export async function GET(request: Request) {
  const link = verifyContactLinkToken(new URL(request.url).searchParams.get("t"));
  if (!link) return Response.json({ known: false }, { headers: CORS });
  const person = await withService(getDatabase(), (tx) => contactLinkPerson(tx, link.contactId, link.subAccountId)).catch(() => null);
  if (!person) return Response.json({ known: false }, { headers: CORS });
  return Response.json({ known: true, firstName: person.firstName ?? "", lastName: person.lastName ?? "" }, { headers: CORS });
}
