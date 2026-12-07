import { z } from "zod";
import type { AiClient } from "./ai";
import { UserFacingError } from "./errors";
import type { BrandContext } from "./page-ai";
import { checkWebhookUrl, type Lookup } from "./webhook-out";

/**
 * "Fill from website" for AI replies (docs/CONVERSATIONS.md "Fill from a website"; GoHighLevel's knowledge base web
 * crawler). The business's own public pages are read (the page given and up to 4 pages linked from it on the same
 * site, such as About, Services, Prices, Contact and FAQ), and the account's own AI condenses them into the business
 * details the AI replies use. The result lands in the settings box for the person to check and save: nothing is saved
 * by this, and nothing is stored from the pages.
 *
 * Reading: public https addresses only (private and internal addresses are refused, and each redirect is checked
 * again, at most 3), web pages only, 10 seconds and 1.5 MB per page.
 */

export const SITE_MAX_PAGES = 5;
const PAGE_MAX_BYTES = 1_500_000;
const PAGE_MAX_TEXT = 12_000;
const MAX_REDIRECTS = 3;
const KNOWLEDGE_MAX = 20_000;

export type SitePage = { url: string; title: string; text: string };
type Deps = { fetch?: typeof fetch; lookup?: Lookup };

/** Downloads one public web page (HTML only). Returns the final address and the HTML. */
export async function fetchPublicPage(raw: string, deps: Deps = {}): Promise<{ url: string; html: string }> {
  const f = deps.fetch ?? fetch;
  let url = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const problem = await checkWebhookUrl(url, deps.lookup);
    if (problem) throw new UserFacingError(`${problem}: ${safeHost(url)}`);
    let res: Response;
    try {
      res = await f(url, { redirect: "manual", signal: AbortSignal.timeout(10_000), headers: { accept: "text/html,application/xhtml+xml", "user-agent": "Mozilla/5.0 (compatible; ASR-All-in-One/1.0)" } });
    } catch {
      throw new UserFacingError(`Couldn't open ${safeHost(url)}.`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location")!, url).toString();
      continue;
    }
    if (!res.ok) throw new UserFacingError(`${safeHost(url)} answered ${res.status}.`);
    if (!/text\/html|application\/xhtml/i.test(res.headers.get("content-type") ?? "")) throw new UserFacingError("That address isn't a web page.");
    if (Number(res.headers.get("content-length") ?? 0) > PAGE_MAX_BYTES) throw new UserFacingError("That page is too large to read.");
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body?.getReader();
    for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
      size += part.value.length;
      if (size > PAGE_MAX_BYTES) {
        await reader!.cancel().catch(() => {});
        break; // Keep what fits: the start of a page carries most of what matters.
      }
      chunks.push(part.value);
    }
    return { url, html: new TextDecoder().decode(Buffer.concat(chunks)) };
  }
  throw new UserFacingError("That address redirects too many times.");
}

function safeHost(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return "that address";
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", ndash: "–", mdash: "—", hellip: "…", rupee: "₹", copy: "©" };
const decode = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });

/** A page's title and readable text: scripts, styles, menus' markup and hidden parts removed; one line per block. */
export function pageText(html: string): { title: string; text: string } {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|head)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/?(p|div|section|article|header|footer|main|aside|nav|li|ul|ol|tr|table|h[1-6]|blockquote|dd|dt|dl|figure|figcaption|address)\b[^>]*>/gi, "\n")
    .replace(/<(td|th)\b[^>]*>/gi, " | ")
    .replace(/<[^>]+>/g, " ");
  const lines = decode(body)
    .split("\n")
    .map((l) => l.replace(/[ \t ]+/g, " ").replace(/^\s*\|\s*/, "").trim())
    .filter((l) => l.length > 1);
  // Drop lines repeated on the page (menus, footers say the same thing twice).
  const seen = new Set<string>();
  const text = lines.filter((l) => (seen.has(l) ? false : (seen.add(l), true))).join("\n");
  return { title, text: text.slice(0, PAGE_MAX_TEXT) };
}

const USEFUL = /about|service|treatment|price|pricing|fee|package|plan|course|program|menu|product|contact|location|hour|timing|faq|question|team|doctor|offer/i;
const SKIP = /\.(pdf|jpe?g|png|gif|webp|svg|mp4|mp3|zip|docx?|xlsx?)(\?|#|$)|\/(wp-admin|wp-login|cart|checkout|account|login|signin|signup|privacy|terms|cookie)/i;

/** Links on the same site worth reading, the most useful-sounding first (About, Services, Prices, Contact, FAQ…). */
export function sameSiteLinks(html: string, base: string, max = SITE_MAX_PAGES - 1): string[] {
  const origin = new URL(base);
  const found: { url: string; score: number }[] = [];
  const seen = new Set([stripHash(base)]);
  for (const m of html.matchAll(/<a\b[^>]*href\s*=\s*["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    let u: URL;
    try {
      u = new URL(decode(m[1]!), base);
    } catch {
      continue;
    }
    if (u.protocol !== "https:" || u.hostname.replace(/^www\./, "") !== origin.hostname.replace(/^www\./, "") || SKIP.test(u.pathname)) continue;
    const key = stripHash(u.toString());
    if (seen.has(key)) continue;
    seen.add(key);
    const label = m[2]!.replace(/<[^>]+>/g, " ");
    found.push({ url: key, score: (USEFUL.test(u.pathname) ? 2 : 0) + (USEFUL.test(label) ? 1 : 0) });
  }
  return found
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, max)
    .map((x) => x.url);
}
const stripHash = (u: string) => u.replace(/#.*$/, "");

/** Reads the page given and up to 4 useful pages linked from it on the same site. Pages that fail are skipped. */
export async function readWebsite(raw: string, deps: Deps = {}): Promise<SitePage[]> {
  let start = raw.trim();
  if (!start) throw new UserFacingError("Give your website's address.");
  if (!/^[a-z]+:\/\//i.test(start)) start = `https://${start}`;
  try {
    start = new URL(start).toString();
  } catch {
    throw new UserFacingError("That isn't a web address.");
  }
  const first = await fetchPublicPage(start, deps);
  const pages: SitePage[] = [{ url: first.url, ...pageText(first.html) }];
  const rest = await Promise.all(
    sameSiteLinks(first.html, first.url).map(async (u) => {
      try {
        const p = await fetchPublicPage(u, deps);
        return { url: p.url, ...pageText(p.html) };
      } catch {
        return null;
      }
    }),
  );
  for (const p of rest) if (p && p.text && !pages.some((x) => x.url === p.url)) pages.push(p);
  if (!pages.some((p) => p.text.length > 40)) throw new UserFacingError("Couldn't find any text on that page. Is the site built with a page builder that loads text later? Type the details instead.");
  return pages;
}

const answerSchema = z.object({ details: z.string().max(KNOWLEDGE_MAX) });

/** The instructions the model gets (exported for tests). */
export function siteKnowledgePrompt(brand: BrandContext, pages: SitePage[], current: string) {
  const system = `You prepare the business details an AI assistant uses to answer customers of ${brand.businessName} on WhatsApp and website chat. The assistant may use only these facts, so they must be accurate and complete.

From the website pages you're given, write plain-text business details:
- Short headings on their own line, such as "Services and prices", "Hours", "Address and contact", "Booking", "Policies", "Common questions", then "- " lines under each.
- Keep exact facts: service and product names, prices with ₹ or the currency shown, timings, addresses, phone numbers, emails, links, offers with their end dates. Copy them exactly; never round, guess or add any.
- Leave out navigation, cookie notices, legal boilerplate, blog posts and anything not useful for answering a customer.
- Turn useful FAQ answers into short "Q: … A: …" lines.
- Write in the language the website is written in. Under 15,000 characters.${current.trim() ? "\n- Business details already exist. Keep everything in them (they may hold facts the website doesn't), fix nothing you can't confirm, and add what the website says that's missing. Where the website disagrees with them, keep theirs and add the website's version after it marked \"(website says: …)\"." : ""}`;
  const budget = Math.floor(36_000 / Math.max(1, pages.length));
  const prompt = `${current.trim() ? `Business details already written:\n${current.trim().slice(0, KNOWLEDGE_MAX)}\n\n` : ""}Website pages:\n\n${pages.map((p) => `### ${p.title || p.url}\n${p.url}\n${p.text.slice(0, budget)}`).join("\n\n")}`;
  return { system, prompt };
}

/** The business details from the website, ready for the settings box (not saved). */
export async function writeKnowledgeFromSite(ai: AiClient, brand: BrandContext, pages: SitePage[], current = "") {
  const { system, prompt } = siteKnowledgePrompt(brand, pages, current);
  const r = await ai.generate({ system, prompt, schema: answerSchema, name: "business_details" });
  const details = r.data.details.trim().slice(0, KNOWLEDGE_MAX);
  if (!details) throw new UserFacingError("The AI couldn't find business details on those pages. Type them instead.");
  return { details, usage: { inputTokens: r.inputTokens, outputTokens: r.outputTokens } };
}
