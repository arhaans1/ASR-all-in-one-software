import "server-only";
import { getPublishedPage, mapGatedHrefs, nodeHrefs, resolveDomain, vslButtonHtml, vslGatedContent, vslGatedNodes, withheldVslContent, type PageContent } from "@asr/core";
import { treeCss } from "@asr/core/page-tree/style";
import { getDatabase, withAnon } from "@asr/db";
import type { VslReveal } from "@/components/page/vsl-watch";
import { isAppHost } from "@/lib/hosts";
import { loadPageCalendars, loadPageForms, loadPageReviews } from "@/lib/page-forms";
import { bookLink } from "@/lib/vsl-pass";

/**
 * Parts hidden until the video unlocks and the player's own button (docs/FUNNELS.md "Hide until the video unlocks",
 * "Your own Book button"). Every visitor-facing render of a section page goes through visitorContent: the whole page
 * only for a visitor whose video is unlocked (app.vsl_watch_open / app.vsl_watch said so), the withheld page for
 * everyone else (and every cached copy).
 */

type Opts = { subAccountId: string; clientDomain: boolean; contactId: string; host: string };

/** The page a visitor is shown: whole once their video is unlocked, else without the gated parts and the player's secrets. */
export const visitorContent = (content: PageContent, unlocked: boolean): PageContent => (unlocked ? content : withheldVslContent(content));

/**
 * The page for a buyer whose video is unlocked: the gated parts' links to the account's own pages become the buyer's
 * (the funnel's domain, their contact link, same tab: vslBookHref), as the player's button.
 */
export async function unlockedContent(content: PageContent, opts: Opts): Promise<PageContent> {
  const nodes = content.root ? vslGatedNodes(content.root) : [];
  if (!nodes.length) return content;
  const hrefs = nodeHrefs(nodes).filter((h) => !h.startsWith("#"));
  if (!hrefs.length) return content;
  const mapped = await Promise.all(hrefs.map(async (h) => [h, (await bookLink(h, opts)) ?? h] as const));
  return mapGatedHrefs(content, new Map(mapped.filter(([a, b]) => a !== b)));
}

/** The player's booking link and own button HTML for a buyer whose video is unlocked. */
export async function unlockedPlayer(content: PageContent, opts: Opts): Promise<{ bookHref: string | null; buttonHtml: string | null }> {
  const player = content.sections.find((s) => s.type === "vsl_watch");
  if (!player || player.type !== "vsl_watch") return { bookHref: null, buttonHtml: null };
  const bookHref = await bookLink(player.ctaHref, opts);
  return { bookHref, buttonHtml: vslButtonHtml(player.unlockButtonHtml, bookHref) };
}

/** Whether a request's host is one of the account's own site domains (/api/vsl/watch has no proxy mark for it). */
async function ownDomain(host: string, subAccountId: string): Promise<boolean> {
  if (!host || isAppHost(host)) return false;
  const d = await withAnon(getDatabase(), (tx) => resolveDomain(tx, host.replace(/:\d+$/, ""))).catch(() => null);
  return d?.purpose === "site" && d.subAccountId.toLowerCase() === subAccountId.toLowerCase();
}

/**
 * What /api/vsl/watch sends once a buyer's video unlocked: the published page's gated parts (with the page's tree style
 * sheet, and the forms, calendars and reviews they show), the buyer's booking link and the player's own button. Null
 * when the address isn't this page (the watch token was checked for `pageId`).
 */
export async function vslReveal(input: { pageId: string; subAccountId: string; slug: string; contactId: string; host: string }): Promise<VslReveal | null> {
  const page = await withAnon(getDatabase(), (tx) => getPublishedPage(tx, input.subAccountId, input.slug)).catch(() => null);
  if (!page || page.id !== input.pageId || page.content.html !== undefined) return null;
  const opts: Opts = { subAccountId: input.subAccountId, clientDomain: await ownDomain(input.host, input.subAccountId), contactId: input.contactId, host: input.host };
  const [content, player] = await Promise.all([unlockedContent(page.content, opts), unlockedPlayer(page.content, opts)]);
  const nodes = content.root ? vslGatedNodes(content.root) : [];
  const part = vslGatedContent(content, nodes);
  const [forms, calendars, reviews] = nodes.length
    ? await Promise.all([loadPageForms(input.subAccountId, part).catch(() => ({})), loadPageCalendars(input.subAccountId, part, [], page.afterBooking ?? null).catch(() => ({})), loadPageReviews(input.subAccountId, part).catch(() => null)])
    : [{}, {}, null];
  return { nodes, css: nodes.length && content.root ? treeCss(content.root) : "", forms, calendars, reviews, ...player };
}
