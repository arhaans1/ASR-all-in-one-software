import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";

/** What a public link points to (docs/CONVERSATIONS.md "Insert a link"). */
export type ShareLinkKind = "product" | "calendar" | "form" | "page" | "webinar";

export type ShareLink = { kind: ShareLinkKind; id: string; name: string; path: string };

/** At most this many links of each kind (newest first for pages, by name otherwise). */
export const SHARE_LINKS_PER_KIND = 50;

/**
 * The account's public links a person can drop into a message, like GoHighLevel's "payment link" and "calendar link"
 * buttons in the inbox: active products (checkout), active booking calendars, active forms, published pages and
 * published webinars (registration). Read as the person, so row-level security leaves out modules they can't open.
 * Paths are relative to the app's address (`/pay/<id>`, `/book/<id>`, `/f/<id>`, `/p/<account>/<slug>`, `/w/<id>`).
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
  `);
  return [...rows].map((r) => ({ kind: r.kind, id: r.id, name: r.name, path: shareLinkPath(r.kind, r.id, subAccountId, r.slug) }));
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
  }
}
