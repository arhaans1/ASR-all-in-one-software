import type { UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, timingSafeEqual } from "node:crypto";
import { asBuilderContent, readPageContent, type PageContent } from "./page-schema";

/**
 * Signed preview links (docs/FUNNELS.md "Preview links"). A team member (MCP get_preview_link) gets a link to a page's
 * saved draft that opens without signing in, for a limited time: drafts, and steps that are locked for visitors (a
 * Paid VSL watch page plays its video here without paying). `/preview/<account>/<page>?pt=<token>`; the token names
 * the page and its expiry and is signed with a key of its own, so it opens nothing else.
 */

export const PREVIEW_LINK_DEFAULT_HOURS = 24;
export const PREVIEW_LINK_MAX_HOURS = 168;

function linkKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("page-preview-link").digest();
}

const sign = (body: string) => createHmac("sha256", linkKey()).update(body).digest("base64url").slice(0, 32);

/** `<page id>.<expiry, base 36 seconds>.<signature>`, valid for `hours` (1 to 168). */
export function pagePreviewToken(pageId: string, hours = PREVIEW_LINK_DEFAULT_HOURS, now = Date.now()): { token: string; expiresAt: Date } {
  const h = Math.min(PREVIEW_LINK_MAX_HOURS, Math.max(1, Math.round(hours)));
  const exp = Math.floor(now / 1000 + h * 3600);
  const body = `${pageId.toLowerCase()}.${exp.toString(36)}`;
  return { token: `${body}.${sign(body)}`, expiresAt: new Date(exp * 1000) };
}

/** True while the token is for this page, unexpired and signed by us. */
export function verifyPagePreviewToken(token: string | null | undefined, pageId: string, now = Date.now()): boolean {
  if (!token || token.length > 120) return false;
  const [id, exp, sig, ...rest] = token.split(".");
  if (!id || !exp || !sig || rest.length || id !== pageId.toLowerCase() || !/^[0-9a-z]{1,10}$/.test(exp)) return false;
  if (parseInt(exp, 36) * 1000 < now) return false;
  const expected = sign(`${id}.${exp}`);
  return sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export const pagePreviewPath = (subAccountId: string, pageId: string, token: string) => `/preview/${subAccountId}/${pageId}?pt=${encodeURIComponent(token)}`;

export type PreviewPage = {
  id: string;
  subAccountId: string;
  title: string;
  slug: string;
  content: PageContent;
  publishedAt: Date | null;
  businessName: string;
  funnel: { name: string; settings: unknown } | null;
};

/** The page's saved draft for a checked preview link (withService: app.preview_page). Null: no such page here. */
export async function previewPage(tx: UserTx, subAccountId: string, pageId: string): Promise<PreviewPage | null> {
  if (!/^[0-9a-f-]{36}$/i.test(pageId) || !/^[0-9a-f-]{36}$/i.test(subAccountId)) return null;
  const [r] = await tx.execute<{
    id: string;
    sub_account_id: string;
    title: string;
    slug: string;
    content: unknown;
    published_at: string | Date | null;
    business_name: string;
    funnel_name: string | null;
    funnel_settings: unknown;
  }>(sql`select * from app.preview_page(${pageId}::uuid, ${subAccountId}::uuid)`);
  if (!r) return null;
  return {
    id: r.id,
    subAccountId: r.sub_account_id,
    title: r.title,
    slug: r.slug,
    // As the builder draws it (docs/FUNNELS.md "Same as the builder").
    content: asBuilderContent(readPageContent(r.content).content),
    publishedAt: r.published_at ? new Date(r.published_at) : null,
    businessName: r.business_name,
    funnel: r.funnel_name !== null ? { name: r.funnel_name, settings: r.funnel_settings ?? {} } : null,
  };
}
