// The person a page already knows (docs/PAYMENTS.md "After paying: the next step"). After a form or a payment, the next
// page's address carries a signed contact link (`asr_c`, contact-links.ts): never the person's details. The page's
// tracker keeps it for the tab (sessionStorage, this site only), so forms and booking forms on that page and the pages
// after it open filled in: the name always, the email and phone while the link is fresh (48 hours), asked from the
// same-origin /api/forms/contact-link?fill=1. Browser-safe, no node imports.
import { pageParams } from "./form-prefill";

/** The query parameter and the tab's storage key (contact-links.ts CONTACT_LINK_PARAM). */
export const KNOWN_CONTACT_PARAM = "asr_c";
const TOKEN = /^[0-9A-Za-z._-]{40,200}$/;

/** This visit's contact link: the address's (or, in a pop-up or embed, the page around it), else the tab's kept one. */
export function knownContactToken(location: { search: string; hash: string }): string | null {
  const fromPage = pageParams(location).get(KNOWN_CONTACT_PARAM);
  if (fromPage && TOKEN.test(fromPage)) {
    try {
      sessionStorage.setItem(KNOWN_CONTACT_PARAM, fromPage);
    } catch {
      /* storage off: the address still has it */
    }
    return fromPage;
  }
  try {
    const kept = sessionStorage.getItem(KNOWN_CONTACT_PARAM);
    return kept && TOKEN.test(kept) ? kept : null;
  } catch {
    return null;
  }
}

/** The window event when this visit gets a pass to the booking page (a form with the AI answer check was passed). */
export const LEAD_PASS_EVENT = "asr:pass";

/** Keeps the pass for the tab and tells a calendar on this same page, which opens with it (docs/CALENDARS.md). */
export function keepLeadPass(token: string) {
  if (!TOKEN.test(token)) return;
  try {
    sessionStorage.setItem(KNOWN_CONTACT_PARAM, token);
  } catch {
    /* storage off: the event still opens this page's calendar */
  }
  const w = globalThis as unknown as { dispatchEvent?: (e: unknown) => void; CustomEvent: new (type: string, init: { detail: string }) => unknown };
  w.dispatchEvent?.(new w.CustomEvent(LEAD_PASS_EVENT, { detail: token }));
}

export type KnownContact = { firstName: string; lastName: string; email: string; phone: string };

/** The person behind a contact link (same origin; null when it isn't valid any more). */
export async function fetchKnownContact(token: string, f: typeof fetch = fetch): Promise<KnownContact | null> {
  try {
    const res = await f(`/api/forms/contact-link?t=${encodeURIComponent(token)}&fill=1`, { credentials: "same-origin" });
    if (!res.ok) return null;
    const d = (await res.json()) as Partial<Record<keyof KnownContact, unknown>> & { known?: boolean };
    if (!d.known) return null;
    const s = (v: unknown) => (typeof v === "string" ? v.slice(0, 254) : "");
    return { firstName: s(d.firstName), lastName: s(d.lastName), email: s(d.email), phone: s(d.phone) };
  } catch {
    return null;
  }
}

/** The person as link parameters a form or booking form fills in from (form-prefill.ts, booking-prefill.ts). */
export function knownContactParams(k: KnownContact): URLSearchParams {
  const q = new URLSearchParams();
  const name = [k.firstName, k.lastName].map((x) => x.trim()).filter(Boolean).join(" ");
  if (k.firstName.trim()) q.set("first_name", k.firstName.trim());
  if (k.lastName.trim()) q.set("last_name", k.lastName.trim());
  if (name) q.set("name", name);
  if (k.email.trim()) q.set("email", k.email.trim());
  if (k.phone.trim()) q.set("phone", k.phone.trim());
  return q;
}
