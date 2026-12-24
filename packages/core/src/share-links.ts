import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { bookingLinkFor } from "./booking-prefill";
import { clientPageUrl, type ClientOrigins } from "./client-origin";
import { triggerLinkToken } from "./trigger-links";

/** What a public link points to (docs/CONVERSATIONS.md "Insert a link"). */
export type ShareLinkKind = "product" | "calendar" | "form" | "page" | "webinar" | "trigger_link";

export type ShareLink = { kind: ShareLinkKind; id: string; name: string; path: string };

/** At most this many links of each kind (newest first for pages, by name otherwise). */
export const SHARE_LINKS_PER_KIND = 50;

/**
 * The account's public links a person can drop into a message, like GoHighLevel's "payment link" and "calendar link"
 * buttons in the inbox: active products (checkout), active booking calendars, active forms, published pages and
 * published webinars (registration), plus trigger links (tracked: see `shareLinksForContact`). Read as the person, so row-level security leaves out modules they can't open.
 * Paths are relative (see `shareLinkUrl` for the full address: `/pay/<id>`, `/book/<id>`, `/f/<id>`, `/p/<account>/<slug>`, `/w/<id>`,
 * `/l/<token>`).
 */
export async function listShareLinks(tx: UserTx, subAccountId: string): Promise<ShareLink[]> {
  const n = SHARE_LINKS_PER_KIND;
  const rows = await tx.execute<{ kind: ShareLinkKind; id: string; name: string; slug: string | null }>(sql`
    (select 'product' as kind, id, name, null as slug from public.products
      where sub_account_id = ${subAccountId} and status = 'active' order by name limit ${n})
    union all
    (select 'calendar', id, name, null from public.calendars
      where sub_account_id = ${subAccountId} and status = 'active' order by name limit ${n})
    union all
    (select 'form', id, name, null from public.forms
      where sub_account_id = ${subAccountId} and status = 'active' order by name limit ${n})
    union all
    (select 'page', id, title, slug from public.pages
      where sub_account_id = ${subAccountId} and published_content is not null order by published_at desc nulls last limit ${n})
    union all
    (select 'webinar', id, title, null from public.webinars
      where sub_account_id = ${subAccountId} and status = 'published' order by title limit ${n})
    union all
    (select 'trigger_link', id, name, null from public.trigger_links
      where sub_account_id = ${subAccountId} order by name limit ${n})
  `);
  return [...rows].map((r) => ({ kind: r.kind, id: r.id, name: r.name, path: shareLinkPath(r.kind, r.id, subAccountId, r.slug) }));
}

/** A share link's full address, on the client's own working domain when it has one (client-origin.ts). */
export function shareLinkUrl(l: Pick<ShareLink, "kind" | "path">, origins: ClientOrigins, subAccountId: string): string {
  return l.kind === "page" ? clientPageUrl(origins, subAccountId, l.path.slice(l.path.lastIndexOf("/") + 1)) : `${origins.links ?? ""}${l.path}`;
}

export function shareLinkPath(kind: ShareLinkKind, id: string, subAccountId: string, slug?: string | null): string {
  switch (kind) {
    case "product":
      return `/pay/${id}`;
    case "calendar":
      return `/book/${id}`;
    case "form":
      return `/f/${id}`;
    case "page":
      return `/p/${subAccountId}/${slug ?? ""}`;
    case "webinar":
      return `/w/${id}`;
    case "trigger_link":
      return `/l/${triggerLinkToken(id, null)}`;
  }
}

/**
 * The links for one conversation: each trigger link becomes the contact's own signed copy (`/l/<token>`, like
 * `{{trigger_link.<slug>}}` in automations), so their click is recorded on them and can start "Trigger link clicked"
 * automations. Without a contact (or for the other kinds) the path is unchanged.
 */
export function shareLinksForContact(links: ShareLink[], contactId: string | null | undefined, details?: ContactLinkDetails | null): ShareLink[] {
  if (!contactId) return links;
  const fill = details ? contactBookingDetails(details) : null;
  return links.map((l) =>
    l.kind === "trigger_link"
      ? { ...l, path: `/l/${triggerLinkToken(l.id, contactId)}` }
      : l.kind === "calendar" && fill
        ? { ...l, path: bookingLinkFor(l.path, fill) }
        : l,
  );
}

/** The conversation's contact as getConversation reads it: `name` falls back to the email, phone or "Unknown". */
export type ContactLinkDetails = { name?: string | null; email?: string | null; phone?: string | null; waGroupJid?: string | null };

/**
 * Booking links in a contact's conversation fill in their name, email and phone (docs/CALENDARS.md "Fill in the
 * visitor's details"), so they don't type them again. A WhatsApp group gets none, and a name that is only the
 * fallback (their email or phone, or "Unknown") is left out.
 */
export function contactBookingDetails(c: ContactLinkDetails): { name: string | null; email: string | null; phone: string | null } | null {
  if (c.waGroupJid) return null;
  const name = c.name?.trim() && c.name.trim() !== "Unknown" && c.name !== c.email && c.name !== c.phone ? c.name.trim() : null;
  const out = { name, email: c.email?.trim() || null, phone: c.phone?.trim() || null };
  return out.name || out.email || out.phone ? out : null;
}
