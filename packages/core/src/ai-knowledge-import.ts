/**
 * "Add from a page" for AI replies' business details (docs/CONVERSATIONS.md "AI replies"): the readable text of one
 * of the account's own pages, or of a public web page, so the team doesn't have to retype services, prices, hours and
 * FAQs. The text is only offered back to the settings dialog; the person reviews it and saves it as business details.
 */
import { pages, type UserTx } from "@asr/db";
import { and, desc, eq } from "drizzle-orm";
import { UserFacingError } from "./errors";
import { checkWebhookUrl, type Lookup } from "./webhook-out";

/** Most text one import adds (business details hold 20,000 characters in all). */
export const KNOWLEDGE_IMPORT_MAX = 8000;
const MAX_HTML_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "'", lsquo: "'", rdquo: '"', ldquo: '"', ndash: "–", mdash: "—", hellip: "…", rupee: "₹", copy: "©" };
function decodeEntities(s: string) {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

/**
 * Tidies extracted text: trimmed lines; blank lines dropped (web pages) or at most one in a row (typed pages);
 * on web pages, a repeated line without digits (the menu again in the footer) only once.
 */
function tidy(lines: string[], web: boolean) {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of lines) {
    const line = raw.replace(/[ \t ]+/g, " ").trim();
    if (!line) {
      if (!web && out.length && out[out.length - 1] !== "") out.push("");
      continue;
    }
    const key = line.toLowerCase();
    if (web && line.length > 3 && !/\d/.test(line) && seen.has(key)) continue; // menus and footers, never prices or times
    seen.add(key);
    out.push(line);
  }
  return out.join("\n").trim();
}

/** The readable text of an HTML page: no scripts, styles or markup; headings, paragraphs and list items on their own lines. */
export function webPageText(html: string): { title: string; text: string } {
  const title = decodeEntities(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim();
  let body = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ?? html;
  body = body
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|template|iframe|head|form|select|button)\b[\s\S]*?<\/\1>/gi, " ")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<(br|hr)\b[^>]*>/gi, "\n")
    .replace(/<\/?(p|div|section|article|header|footer|main|aside|nav|h[1-6]|ul|ol|li|tr|table|blockquote|figure|figcaption|dl|dt|dd|address)\b[^>]*>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " | ")
    .replace(/<[^>]+>/g, "");
  return { title, text: tidy(decodeEntities(body).split("\n"), true) };
}

// Keys in a typed page's sections that never hold words worth knowing (ids, links, images, colours, settings), also
// as a camelCase ending (ctaHref, imageUrl, formId, accentColor).
const SKIP_KEY = /^(id|type|kind|key|variant|layout|style|theme|align|alignment|color|colour|background|bg|icon|image|images|src|href|url|link|video|embed|anchor|width|height|size|font|seo|tracking|pixel|code|html|css|class|classname)$/i;
const SKIP_SUFFIX = /[a-z](Href|Url|Urls|Src|Id|Ids|Color|Colour|Icon|Image|Images|Align|Style|Layout|Variant)$/;
// Stored pages don't keep key order (jsonb), so read each block's fields in reading order: headings before text.
const READING_ORDER = ["eyebrow", "label", "title", "heading", "name", "question", "subheading", "subtitle", "tagline", "price", "period", "description", "body", "text", "content", "answer", "quote", "author", "role", "items", "features", "plans", "ctaLabel"];
const rank = (k: string) => {
  const i = READING_ORDER.indexOf(k);
  return i < 0 ? READING_ORDER.length : i;
};
const LOOKS_LIKE_VALUE = /^(https?:\/\/|\/|#[0-9a-f]{3,8}$|[0-9a-f-]{36}$|data:)/i;

/** The words on a typed page (its sections' headlines, text, list items, FAQs, prices…), or a website page's HTML text. */
export function pageContentText(content: Record<string, unknown>): string {
  if (typeof content.html === "string") return webPageText(content.html).text;
  const lines: string[] = [];
  const walk = (value: unknown, key: string, depth: number) => {
    if (depth > 8 || SKIP_KEY.test(key) || SKIP_SUFFIX.test(key)) return;
    if (typeof value === "string") {
      const v = value.trim();
      if (v && !LOOKS_LIKE_VALUE.test(v)) lines.push(...(/[<>]/.test(v) ? webPageText(v).text : decodeEntities(v)).split("\n"));
    } else if (Array.isArray(value)) {
      for (const item of value) walk(item, "", depth + 1);
    } else if (value && typeof value === "object") {
      for (const [k, v] of Object.entries(value).sort((a, b) => rank(a[0]) - rank(b[0]))) walk(v, k, depth + 1);
      lines.push("");
    }
  };
  walk(content.sections ?? [], "", 0);
  return tidy(lines, false);
}

function capped(text: string) {
  if (text.length <= KNOWLEDGE_IMPORT_MAX) return { text, truncated: false };
  const cut = text.slice(0, KNOWLEDGE_IMPORT_MAX);
  const end = Math.max(cut.lastIndexOf("\n"), KNOWLEDGE_IMPORT_MAX - 200);
  return { text: cut.slice(0, end).trim(), truncated: true };
}

export type KnowledgeImport = { title: string; text: string; truncated: boolean };

/** The account's pages to pick from (published first), as the person can see them (RLS). */
export async function listKnowledgePages(tx: UserTx, subAccountId: string) {
  return tx
    .select({ id: pages.id, title: pages.title, slug: pages.slug, publishedAt: pages.publishedAt })
    .from(pages)
    .where(eq(pages.subAccountId, subAccountId))
    .orderBy(desc(pages.publishedAt), pages.title)
    .limit(200);
}

/** The text of one of the account's pages: what's published, else the draft. */
export async function knowledgeFromPage(tx: UserTx, subAccountId: string, pageId: string): Promise<KnowledgeImport> {
  const [page] = await tx
    .select({ title: pages.title, content: pages.content, published: pages.publishedContent })
    .from(pages)
    .where(and(eq(pages.subAccountId, subAccountId), eq(pages.id, pageId)));
  if (!page) throw new UserFacingError("Page not found.");
  const text = pageContentText((page.published ?? page.content) as Record<string, unknown>);
  if (!text) throw new UserFacingError("That page has no text yet.");
  return { title: page.title, ...capped(text) };
}

/** The text of a public web page (https only, public addresses only, re-checked on every redirect; 2 MB at most). */
export async function knowledgeFromUrl(raw: string, deps: { fetch?: typeof fetch; lookup?: Lookup } = {}): Promise<KnowledgeImport> {
  const f = deps.fetch ?? fetch;
  let url = raw.trim();
  if (url && !/^[a-z]+:\/\//i.test(url)) url = `https://${url}`;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const problem = await checkWebhookUrl(url, deps.lookup);
    if (problem) throw new UserFacingError(`${problem}.`);
    const host = new URL(url).hostname;
    let res: Response;
    try {
      res = await f(url, { redirect: "manual", signal: AbortSignal.timeout(15_000), headers: { accept: "text/html,text/plain;q=0.9", "user-agent": "Mozilla/5.0 (compatible; ASR-AI-replies/1.0)" } });
    } catch {
      throw new UserFacingError(`Couldn't open ${host}.`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location")!, url).toString();
      continue;
    }
    if (!res.ok) throw new UserFacingError(`${host} answered ${res.status}.`);
    const type = res.headers.get("content-type") ?? "";
    if (type && !/text\/(html|plain)|application\/xhtml/i.test(type)) throw new UserFacingError("That link isn't a web page.");
    if (Number(res.headers.get("content-length") ?? 0) > MAX_HTML_BYTES) throw new UserFacingError("That page is too big to read.");
    const reader = res.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
      size += part.value.length;
      if (size > MAX_HTML_BYTES) {
        await reader!.cancel().catch(() => {});
        break;
      }
      chunks.push(part.value);
    }
    const body = Buffer.concat(chunks).toString("utf8");
    const page = /text\/plain/i.test(type) ? { title: "", text: tidy(body.split("\n"), true) } : webPageText(body);
    if (!page.text) throw new UserFacingError("That page has no readable text (it may need JavaScript to show anything).");
    return { title: page.title || host, ...capped(page.text) };
  }
  throw new UserFacingError("That link redirects too many times.");
}
