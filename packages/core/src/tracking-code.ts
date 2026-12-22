import { funnels, metaDatasets, siteTrackingSettings, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { claritySnippet, CLARITY_PROJECT_ID } from "./clarity";
import { autoMetaSettingsSchema, cleanAutoEventNames, cleanAutoMetaSettings, isStandardMetaEvent } from "./meta-event-schema";
import { trackingCodeSchema } from "./page-schema";
import { CUSTOM_CODE_DENIED } from "./pages";
import { KNOWN_VISITOR_DAYS, KNOWN_VISITOR_KEY } from "./tracking";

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
  /** Automatic Meta events (T7): a missing switch is on when there's a dataset. */
  autoEvents: autoMetaSettingsSchema,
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
    .select({ metaDatasetId: siteTrackingSettings.metaDatasetId, headCode: siteTrackingSettings.headCode, bodyCode: siteTrackingSettings.bodyCode, autoEvents: siteTrackingSettings.autoEvents })
    .from(siteTrackingSettings)
    .where(eq(siteTrackingSettings.subAccountId, subAccountId));
  return { metaDatasetId: r?.metaDatasetId ?? "", headCode: r?.headCode ?? "", bodyCode: r?.bodyCode ?? "", autoEvents: cleanAutoMetaSettings(r?.autoEvents) };
}

/** Admins only. Changing the code also needs the custom-code permission (checked by the database). */
export async function saveSiteTracking(tx: UserTx, scope: { agencyId: string; subAccountId: string }, input: z.input<typeof trackingInput>) {
  const data = trackingInput.parse(input);
  await assertDataset(tx, scope.subAccountId, data.metaDatasetId);
  // Switches not sent (an older form): keep the saved ones.
  const values = { metaDatasetId: data.metaDatasetId || null, headCode: data.headCode, bodyCode: data.bodyCode, ...(input.autoEvents !== undefined ? { autoEvents: data.autoEvents } : {}) };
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

/** The site's own GA4 Measurement ID (Pages → Tracking), null when it uses the linked GA4 property's. */
export async function getSiteGa4MeasurementId(tx: UserTx, subAccountId: string): Promise<string | null> {
  const [r] = await tx.select({ id: siteTrackingSettings.ga4MeasurementId }).from(siteTrackingSettings).where(eq(siteTrackingSettings.subAccountId, subAccountId));
  return r?.id ?? null;
}

/**
 * Sets (or clears: blank) the site's GA4 Measurement ID, overriding the linked property's (docs/GOOGLE_ANALYTICS.md "Tag on
 * funnel pages"). A fixed tag, not custom code: admins (RLS), no funnels.custom_code needed.
 */
export async function setSiteGa4MeasurementId(tx: UserTx, scope: { agencyId: string; subAccountId: string }, value: string | null) {
  const id = (value ?? "").trim().toUpperCase();
  if (id && !GA4_ID.test(id)) throw new UserFacingError("A GA4 Measurement ID looks like G-XXXXXXXXXX (from Admin → Data streams in Google Analytics).");
  const adminOnly = "Only admins can change the site's tracking.";
  try {
    const rows = await tx.update(siteTrackingSettings).set({ ga4MeasurementId: id || null }).where(eq(siteTrackingSettings.subAccountId, scope.subAccountId)).returning({ id: siteTrackingSettings.id });
    if (rows[0]) return id || null;
    const [exists] = await tx.select({ id: siteTrackingSettings.id }).from(siteTrackingSettings).where(eq(siteTrackingSettings.subAccountId, scope.subAccountId));
    if (exists) throw new UserFacingError(adminOnly);
    await tx.insert(siteTrackingSettings).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, ga4MeasurementId: id || null });
    return id || null;
  } catch (error) {
    denied(error, adminOnly);
  }
}

/**
 * The default dataset for every published page (blank: none), alone: the Tracking page's "Make default" and MCP
 * set_default_meta_dataset. Funnels with their own dataset keep it. Admins only (RLS).
 */
export async function setDefaultMetaDataset(tx: UserTx, scope: { agencyId: string; subAccountId: string }, datasetId: string | null) {
  const id = datasetId ? z.string().uuid().parse(datasetId) : "";
  await assertDataset(tx, scope.subAccountId, id);
  const adminOnly = "Only admins can change the site's tracking.";
  try {
    const rows = await tx.update(siteTrackingSettings).set({ metaDatasetId: id || null }).where(eq(siteTrackingSettings.subAccountId, scope.subAccountId)).returning({ id: siteTrackingSettings.id });
    if (rows[0]) return;
    const [exists] = await tx.select({ id: siteTrackingSettings.id }).from(siteTrackingSettings).where(eq(siteTrackingSettings.subAccountId, scope.subAccountId));
    if (exists) throw new UserFacingError(adminOnly);
    await tx.insert(siteTrackingSettings).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, metaDatasetId: id || null });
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
      .set({ settings: sql`coalesce(${funnels.settings}, '{}'::jsonb) || ${JSON.stringify(input.autoEvents !== undefined ? data : { ...data, autoEvents: undefined })}::jsonb` })
      .where(and(eq(funnels.subAccountId, subAccountId), eq(funnels.id, z.string().uuid().parse(funnelId))))
      .returning({ id: funnels.id });
    if (!rows[0]) throw new UserFacingError(adminOnly);
  } catch (error) {
    denied(error, adminOnly);
  }
}

// ── Published pages (visitors) ───────────────────────────────────────────────────────

export type PublishedTracking = {
  pixelId: string | null;
  siteHead: string;
  siteBody: string;
  funnelHead: string;
  funnelBody: string;
  viewContent?: boolean;
  lead?: boolean;
  names?: Record<string, string>;
  /** The GA4 Measurement ID (G-…) whose gtag.js loads on the client's own domains (docs/GOOGLE_ANALYTICS.md). */
  ga4Id?: string | null;
  /** The Microsoft Clarity project whose script loads on the client's own domains (docs/CLARITY.md). */
  clarityId?: string | null;
};

/** What a published page loads besides its content (works signed out). Null when it isn't published. */
export async function publishedPageTracking(tx: UserTx, pageId: string): Promise<PublishedTracking | null> {
  if (!z.string().uuid().safeParse(pageId).success) return null;
  const [r] = await tx.execute<{ t: { pixel_id: string | null; site_head: string; site_body: string; funnel_head: string; funnel_body: string; view_content?: boolean; lead?: boolean; names?: unknown; ga4_id?: string | null; clarity_id?: string | null } | null }>(
    sql`select app.published_page_tracking(${pageId}::uuid) as t`,
  );
  const t = r?.t;
  if (!t) return null;
  return {
    pixelId: t.pixel_id,
    siteHead: t.site_head,
    siteBody: t.site_body,
    funnelHead: t.funnel_head,
    funnelBody: t.funnel_body,
    viewContent: t.view_content === true,
    lead: t.lead !== false,
    names: cleanAutoEventNames(t.names),
    ...(typeof t.ga4_id === "string" && GA4_ID.test(t.ga4_id) ? { ga4Id: t.ga4_id } : {}),
    ...(typeof t.clarity_id === "string" && CLARITY_PROJECT_ID.test(t.clarity_id) ? { clarityId: t.clarity_id } : {}),
  };
}

/** A browser event after the Pixel loads (thank-you page Purchase, ViewContent): same name and event id as the server's, so Meta counts it once. */
export type BrowserPixelEvent = {
  eventName: string;
  eventId?: string | null;
  value?: number | null;
  currency?: string | null;
  /** The buyer's hashed details (thank-you page after a payment): Pixel advanced matching with the server event's person. */
  matching?: Record<string, string> | null;
};

/** Only Meta's advanced-matching keys with SHA-256 hashes get into the page. */
function safeMatching(events: BrowserPixelEvent[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of events)
    for (const [k, v] of Object.entries(e.matching ?? {})) if (/^(em|ph|fn|ln|ct|st|zp|country|external_id)$/.test(k) && /^[0-9a-f]{64}$/.test(v)) out[k] = v;
  return out;
}

/** fbq call for one event: standard names with track, others with trackCustom. Only safe values get through. */
export function pixelEventCall(e: BrowserPixelEvent): string {
  if (!/^[A-Za-z][A-Za-z0-9_]{0,39}$/.test(e.eventName)) return "";
  const data: Record<string, unknown> = {};
  if (typeof e.value === "number" && Number.isFinite(e.value) && e.value >= 0) data.value = Math.round(e.value * 100) / 100;
  if (e.currency && /^[A-Za-z]{3}$/.test(e.currency)) data.currency = e.currency.toUpperCase();
  const opts = e.eventId && /^[A-Za-z0-9_.:-]{1,200}$/.test(e.eventId) ? `,{eventID:${JSON.stringify(e.eventId)}}` : "";
  return `fbq('${isStandardMetaEvent(e.eventName) ? "track" : "trackCustom"}',${JSON.stringify(e.eventName)},${JSON.stringify(data)}${opts});`;
}

/** The stored advanced-matching hashes (tracking.ts KNOWN_VISITOR_KEY), checked again: 64-character hashes only, at most 90 days old. */
const KNOWN_VISITOR_READ =
  `(function(){try{var o=JSON.parse(localStorage.getItem('${KNOWN_VISITOR_KEY}')||'null'),r={};if(!o||!o.am||Date.now()-o.at>${KNOWN_VISITOR_DAYS * 86_400_000})return {};` +
  "for(var k in o.am)if(/^(em|ph|fn|ln|ct|st|zp|country|external_id)$/.test(k)&&/^[0-9a-f]{64}$/.test(o.am[k]))r[k]=o.am[k];return r}catch(e){return {}}})()";

/** One event id per Pixel event (E), and the queue the page tracker relays to the server (Q: [name, id, time]). */
const PIXEL_IDS =
  "var E=function(){try{return crypto.randomUUID()}catch(e){return 'e'+Date.now().toString(36)+Math.random().toString(36).slice(2,12)}},Q=window.asrPixelEvents=window.asrPixelEvents||[];";

/** The Meta Pixel base code for a dataset, with a PageView (and ViewContent / extra events when asked). Only digits get through as the id. */
export function pixelSnippet(pixelId: string, options: { viewContent?: boolean; events?: BrowserPixelEvent[] } = {}): string {
  if (!/^[0-9]{5,20}$/.test(pixelId)) return "";
  // PageView and ViewContent get an event id each; the page tracker sends the same ones to the Conversions API
  // (asrPixelEvents, relayed once the Pixel has set _fbp), so Meta counts each once with the server's details.
  const extra = [options.viewContent ? "var vc=E();Q.push(['ViewContent',vc,Date.now()]);fbq('track','ViewContent',{},{eventID:vc});" : "", ...(options.events ?? []).map(pixelEventCall)].join("");
  const known = safeMatching(options.events ?? []);
  const init = Object.keys(known).length ? `Object.assign(${KNOWN_VISITOR_READ},${JSON.stringify(known)})` : KNOWN_VISITOR_READ;
  return [
    "<!-- Meta Pixel -->",
    "<script>",
    "!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};",
    "if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;",
    "t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');",
    // Advanced matching for a visitor who sent a form on this site (asrTracking.identify kept the hashes in this
    // browser): the same person and external_id as the server's events. Read here, so edge-cached pages stay the same.
    `(window.asrPixels=window.asrPixels||[]).push('${pixelId}');fbq('init','${pixelId}',${init});${PIXEL_IDS}var pv=E();Q.push(['PageView',pv,Date.now()]);fbq('track','PageView',{},{eventID:pv});${extra}`,
    "</script>",
    `<noscript><img height="1" width="1" style="display:none" alt="" src="https://www.facebook.com/tr?id=${pixelId}&amp;ev=PageView&amp;noscript=1"/></noscript>`,
    "<!-- End Meta Pixel -->",
  ].join("\n");
}

export type TrackingParts = { head: string; body: string };

/** A GA4 Measurement ID (web data stream). */
export const GA4_ID = /^G-[A-Z0-9]{4,20}$/;

/**
 * Google's fixed gtag.js snippet for a GA4 Measurement ID (docs/GOOGLE_ANALYTICS.md "Tag on funnel pages"). Not custom
 * code: only a well-formed G-… id gets in, so it needs no funnels.custom_code permission.
 */
export function ga4Snippet(measurementId: string): string {
  if (!GA4_ID.test(measurementId)) return "";
  return [
    "<!-- Google tag (gtag.js) -->",
    `<script async src="https://www.googletagmanager.com/gtag/js?id=${measurementId}"></script>`,
    `<script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}gtag('js',new Date());gtag('config','${measurementId}');</script>`,
  ].join("\n");
}

/**
 * Puts the levels together: the Pixel first, then the GA4 tag and the Microsoft Clarity script, then site, funnel and page
 * code. The GA4 tag and Clarity load only on the client's own verified domains (`ga4` / `clarity`, on unless `pixelOnly`),
 * and not twice when the head code already loads them.
 */
export function buildTrackingParts(
  t: PublishedTracking | null,
  page: { headCode?: string; bodyCode?: string } = {},
  events: BrowserPixelEvent[] = [],
  opts: { pixelOnly?: boolean; ga4?: boolean; clarity?: boolean } = {},
): TrackingParts {
  const join = (parts: (string | undefined | null)[]) => parts.map((p) => (p ?? "").trim()).filter(Boolean).join("\n");
  // On the app's own addresses (/p/…, where people are signed in) only Meta's Pixel loads, never head / body code or GA4.
  if (opts.pixelOnly) return { head: t?.pixelId ? pixelSnippet(t.pixelId, { viewContent: t.viewContent, events }) : "", body: "" };
  const ga4Id = (opts.ga4 ?? true) && t?.ga4Id && GA4_ID.test(t.ga4Id) ? t.ga4Id : null;
  const heads = [t?.siteHead, t?.funnelHead, page.headCode];
  const tagged = ga4Id && heads.some((c) => (c ?? "").includes(`gtag/js?id=${ga4Id}`));
  const clarityId = (opts.clarity ?? true) && t?.clarityId && CLARITY_PROJECT_ID.test(t.clarityId) ? t.clarityId : null;
  // Pasted Clarity code for the same project (in either form of Microsoft's snippet) already loads it.
  const clarityPasted = clarityId && heads.some((c) => (c ?? "").includes(`clarity.ms/tag/${clarityId}`) || (c ?? "").includes(`"clarity", "script", "${clarityId}"`) || (c ?? "").includes(`"clarity","script","${clarityId}"`));
  return {
    head: join([
      t?.pixelId ? pixelSnippet(t.pixelId, { viewContent: t.viewContent, events }) : "",
      ga4Id && !tagged ? ga4Snippet(ga4Id) : "",
      clarityId && !clarityPasted ? claritySnippet(clarityId) : "",
      t?.siteHead,
      t?.funnelHead,
      page.headCode,
    ]),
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

/** Whether the signed-in person may add or change head / body code here ("Custom code on pages (head/body scripts)", on by default; a role can have it turned off). */
export async function canEditCustomCode(tx: UserTx, subAccountId: string): Promise<boolean> {
  const [r] = await tx.execute<{ ok: boolean | null }>(sql`select app.can(${subAccountId}::uuid, 'funnels.custom_code') as ok`);
  return r?.ok === true;
}
