import { funnels, metaDatasets, siteTrackingSettings, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { trackingCodeSchema } from "./page-schema";
import { CUSTOM_CODE_DENIED } from "./pages";

/**
 * Tracking on published pages: the Meta Pixel of the chosen dataset and head / body code (Clarity,
 * Google tags and the like) at three levels: the whole site, a funnel, one page. Code only runs on
 * the client's own verified domain (docs/FUNNELS.md "Tracking"); on the app's address it's left out.
 */

const datasetIdSchema = z.union([z.literal(""), z.string().uuid()]);

export const trackingInput = z.object({
  metaDatasetId: datasetIdSchema.default(""),
  headCode: trackingCodeSchema.default(""),
  bodyCode: trackingCodeSchema.default(""),
});
export type TrackingSettings = z.infer<typeof trackingInput>;

async function assertDataset(tx: UserTx, subAccountId: string, id: string) {
  if (!id) return;
  const [d] = await tx.select({ id: metaDatasets.id }).from(metaDatasets).where(and(eq(metaDatasets.subAccountId, subAccountId), eq(metaDatasets.id, id)));
  if (!d) throw new UserFacingError("That Meta dataset no longer exists. Pick another one.");
}

function denied(error: unknown, adminOnly: string): never {
  if (isPermissionDenied(error)) {
    const msg = String((error as { cause?: { message?: string } })?.cause?.message ?? (error as Error)?.message ?? "");
    throw new UserFacingError(msg.includes("custom code") ? CUSTOM_CODE_DENIED : adminOnly);
  }
  throw error;
}

// ── Site-wide ────────────────────────────────────────────────────────────────────────

export async function getSiteTracking(tx: UserTx, subAccountId: string): Promise<TrackingSettings> {
  const [r] = await tx
    .select({ metaDatasetId: siteTrackingSettings.metaDatasetId, headCode: siteTrackingSettings.headCode, bodyCode: siteTrackingSettings.bodyCode })
    .from(siteTrackingSettings)
    .where(eq(siteTrackingSettings.subAccountId, subAccountId));
  return { metaDatasetId: r?.metaDatasetId ?? "", headCode: r?.headCode ?? "", bodyCode: r?.bodyCode ?? "" };
}

/** Admins only. Changing the code also needs the custom-code permission (checked by the database). */
export async function saveSiteTracking(tx: UserTx, scope: { agencyId: string; subAccountId: string }, input: z.input<typeof trackingInput>) {
  const data = trackingInput.parse(input);
  await assertDataset(tx, scope.subAccountId, data.metaDatasetId);
  const values = { metaDatasetId: data.metaDatasetId || null, headCode: data.headCode, bodyCode: data.bodyCode };
  const adminOnly = "Only admins can change the site's tracking.";
  try {
    // Update first: an upsert would check the code as if it were new.
    const rows = await tx.update(siteTrackingSettings).set(values).where(eq(siteTrackingSettings.subAccountId, scope.subAccountId)).returning({ id: siteTrackingSettings.id });
    if (rows[0]) return;
    const [exists] = await tx.select({ id: siteTrackingSettings.id }).from(siteTrackingSettings).where(eq(siteTrackingSettings.subAccountId, scope.subAccountId));
    if (exists) throw new UserFacingError(adminOnly);
    await tx.insert(siteTrackingSettings).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ...values });
  } catch (error) {
    denied(error, adminOnly);
  }
}

// ── Funnel ───────────────────────────────────────────────────────────────────────────

/** A funnel's dataset (blank: the site's) and its head / body code. */
export async function saveFunnelTracking(tx: UserTx, subAccountId: string, funnelId: string, input: z.input<typeof trackingInput>) {
  const data = trackingInput.parse(input);
  await assertDataset(tx, subAccountId, data.metaDatasetId);
  const adminOnly = "Only admins can change a funnel's tracking.";
  try {
    const rows = await tx
      .update(funnels)
      .set({ settings: sql`coalesce(${funnels.settings}, '{}'::jsonb) || ${JSON.stringify(data)}::jsonb` })
      .where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, z.string().uuid().parse(funnelId))))
      .returning({ id: funnels.id });
    if (!rows[0]) throw new UserFacingError(adminOnly);
  } catch (error) {
    denied(error, adminOnly);
  }
}

// ── Published pages (visitors) ───────────────────────────────────────────────────────

export type PublishedTracking = { pixelId: string | null; siteHead: string; siteBody: string; funnelHead: string; funnelBody: string };

/** What a published page loads besides its content (works signed out). Null when it isn't published. */
export async function publishedPageTracking(tx: UserTx, pageId: string): Promise<PublishedTracking | null> {
  if (!z.string().uuid().safeParse(pageId).success) return null;
  const [r] = await tx.execute<{ t: { pixel_id: string | null; site_head: string; site_body: string; funnel_head: string; funnel_body: string } | null }>(
    sql`select app.published_page_tracking(${pageId}::uuid) as t`,
  );
  const t = r?.t;
  if (!t) return null;
  return { pixelId: t.pixel_id, siteHead: t.site_head, siteBody: t.site_body, funnelHead: t.funnel_head, funnelBody: t.funnel_body };
}

/** The Meta Pixel base code for a dataset, with a PageView. Only digits get through as the id. */
export function pixelSnippet(pixelId: string): string {
  if (!/^[0-9]{5,20}$/.test(pixelId)) return "";
  return [
    "<!-- Meta Pixel -->",
    "<script>",
    "!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};",
    "if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;",
    "t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');",
    `fbq('init','${pixelId}');fbq('track','PageView');`,
    "</script>",
    `<noscript><img height="1" width="1" style="display:none" alt="" src="https://www.facebook.com/tr?id=${pixelId}&amp;ev=PageView&amp;noscript=1"/></noscript>`,
    "<!-- End Meta Pixel -->",
  ].join("\n");
}

export type TrackingParts = { head: string; body: string };

/** Puts the levels together: the Pixel first, then site, funnel and page code. */
export function buildTrackingParts(t: PublishedTracking | null, page: { headCode?: string; bodyCode?: string } = {}): TrackingParts {
  const join = (parts: (string | undefined | null)[]) => parts.map((p) => (p ?? "").trim()).filter(Boolean).join("\n");
  return {
    head: join([t?.pixelId ? pixelSnippet(t.pixelId) : "", t?.siteHead, t?.funnelHead, page.headCode]),
    body: join([t?.siteBody, t?.funnelBody, page.bodyCode]),
  };
}

/** Adds the code to a full HTML document: head code before </head>, body code before </body>. */
export function injectTrackingIntoHtml(html: string, parts: TrackingParts): string {
  let out = html;
  if (parts.head) {
    const headEnd = out.search(/<\/head\s*>/i);
    if (headEnd >= 0) out = out.slice(0, headEnd) + parts.head + "\n" + out.slice(headEnd);
    else {
      const bodyStart = out.match(/<body\b[^>]*>/i);
      if (bodyStart && bodyStart.index !== undefined) {
        const at = bodyStart.index + bodyStart[0].length;
        out = out.slice(0, at) + "\n" + parts.head + out.slice(at);
      } else out = parts.head + "\n" + out;
    }
  }
  if (parts.body) {
    const bodyEnd = out.toLowerCase().lastIndexOf("</body");
    out = bodyEnd >= 0 ? out.slice(0, bodyEnd) + parts.body + "\n" + out.slice(bodyEnd) : out + "\n" + parts.body;
  }
  return out;
}

/** Whether the signed-in person may add or change head / body code here (the superadmin-gated "Custom JS/CSS on pages"). */
export async function canEditCustomCode(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [r] = await tx.execute<{ ok: boolean | null }>(sql`select app.can(${subAccountId}::uuid, 'funnels.custom_code') as ok`);
  return r?.ok === true;
}
