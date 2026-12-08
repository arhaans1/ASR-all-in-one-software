import { prospectAudits, type UserTx } from "@asr/db";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { isPermissionDenied, UserFacingError } from "./errors";
import { checkWebhookUrl, type Lookup } from "./webhook-out";

/**
 * Prospecting (docs/PROSPECTING.md; GoHighLevel's prospecting tool). An agency types in the website of a business it
 * wants to win; the app reads the site's public home page (plus robots.txt and sitemap.xml) and scores what an agency
 * can fix: being found on Google, turning visitors into leads, tracking ads, and trust. The audit is saved for the
 * agency (agency members only, row-level security) and opens as a report to print or save as PDF for the prospect.
 *
 * Reading: public https addresses only (private and internal addresses are refused, and each redirect is checked
 * again, at most 5), 15 seconds and 2 MB for the page. Nothing from the site is stored but the results.
 */

export const AUDIT_CATEGORIES = {
  seo: "Found on Google",
  leads: "Turns visitors into leads",
  tracking: "Ad tracking",
  trust: "Trust",
} as const;
export type AuditCategory = keyof typeof AUDIT_CATEGORIES;

export type AuditCheck = { key: string; category: AuditCategory; label: string; pass: boolean; detail: string; fix: string; weight: number };
export type ProspectAuditResult = {
  url: string;
  finalUrl: string;
  title: string;
  /** Milliseconds until the home page's HTML had downloaded. */
  loadMs: number;
  /** Size of the home page's HTML. */
  bytes: number;
  checks: AuditCheck[];
  scores: Record<AuditCategory | "overall", number>;
  socials: string[];
};
export type ProspectAudit = { id: string; businessName: string; url: string; finalUrl: string; score: number; result: ProspectAuditResult; createdAt: Date; createdBy: string | null };

type Deps = { fetch?: typeof fetch; lookup?: Lookup; now?: () => number };
const PAGE_MAX_BYTES = 2_000_000;
const MAX_REDIRECTS = 5;
const UA = "Mozilla/5.0 (compatible; ASR-All-in-One-Audit/1.0)";

function host(url: string) {
  try {
    return new URL(url).hostname;
  } catch {
    return "that address";
  }
}

/** Downloads a public https address, following checked redirects. Null on a 4xx/5xx when `soft` (robots, sitemap). */
async function fetchPublic(raw: string, deps: Deps, opts: { accept: string; maxBytes: number; timeoutMs: number; soft?: boolean }): Promise<{ url: string; type: string; body: string } | null> {
  const f = deps.fetch ?? fetch;
  let url = raw;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const problem = await checkWebhookUrl(url, deps.lookup);
    if (problem) {
      if (opts.soft) return null;
      throw new UserFacingError(`${problem}: ${host(url)}`);
    }
    let res: Response;
    try {
      res = await f(url, { redirect: "manual", signal: AbortSignal.timeout(opts.timeoutMs), headers: { accept: opts.accept, "user-agent": UA } });
    } catch {
      if (opts.soft) return null;
      throw new UserFacingError(`Couldn't open https://${host(url)}. Check the address; the site may be down or may not work over https.`);
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
      url = new URL(res.headers.get("location")!, url).toString();
      continue;
    }
    if (!res.ok) {
      if (opts.soft) return null;
      throw new UserFacingError(`${host(url)} answered ${res.status}.`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.body?.getReader();
    for (let part = await reader?.read(); part && !part.done; part = await reader!.read()) {
      size += part.value.length;
      if (size > opts.maxBytes) {
        await reader!.cancel().catch(() => {});
        break; // keep what fits
      }
      chunks.push(part.value);
    }
    return { url, type: res.headers.get("content-type") ?? "", body: new TextDecoder().decode(Buffer.concat(chunks)) };
  }
  if (opts.soft) return null;
  throw new UserFacingError("That address redirects too many times.");
}

/** Normalises what was typed ("example.com", "http://…") to an https address. */
export function auditUrl(raw: string): string {
  let s = raw.trim();
  if (!s) throw new UserFacingError("Type the website's address.");
  if (/^http:\/\//i.test(s)) s = s.replace(/^http:/i, "https:");
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try {
    u = new URL(s);
  } catch {
    throw new UserFacingError("That isn't a web address.");
  }
  if (u.protocol !== "https:" || !u.hostname.includes(".")) throw new UserFacingError("That isn't a web address.");
  u.hash = "";
  return u.toString();
}

const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(2).find((x) => x !== undefined) ?? null;
const tags = (html: string, name: string) => [...html.matchAll(new RegExp(`<${name}\\b[^>]*>`, "gi"))].map((m) => m[0]);
const metaContent = (html: string, key: string, by: "name" | "property" = "name") =>
  tags(html, "meta").find((t) => (attr(t, by) ?? "").toLowerCase() === key)?.match(/content\s*=\s*("([^"]*)"|'([^']*)')/i)?.slice(2).find((x) => x !== undefined) ?? null;
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&nbsp;/g, " ");
const textOf = (html: string) =>
  decode(
    html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<(script|style|noscript|svg|template)\b[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]+>/g, " "),
  )
    .replace(/\s+/g, " ")
    .trim();

const CHAT_WIDGETS: [RegExp, string][] = [
  [/\/chat\.js["'][^>]*data-chat=|data-chat=["'][0-9a-f-]{36}["'][^>]*chat\.js/i, "ASR chat"],
  [/embed\.tawk\.to/i, "Tawk.to"],
  [/widget\.intercom\.io|intercomcdn\.com/i, "Intercom"],
  [/client\.crisp\.chat/i, "Crisp"],
  [/js\.driftt\.com/i, "Drift"],
  [/cdn\.livechatinc\.com/i, "LiveChat"],
  [/static\.zdassets\.com|zopim/i, "Zendesk"],
  [/wchat\.freshchat\.com|freshworks\.com\/.*widget/i, "Freshchat"],
  [/js\.hs-scripts\.com|js\.usemessages\.com/i, "HubSpot chat"],
  [/code\.tidio\.co/i, "Tidio"],
  [/widgets\.leadconnectorhq\.com|msgsndr\.com/i, "LeadConnector chat"],
  [/wati\.io|interakt\.ai|gallabox\.com|aisensy\.com/i, "WhatsApp chat widget"],
];
const BOOKING = /calendly\.com|cal\.com\/|youcanbook\.me|acuityscheduling\.com|zcal\.co|setmore\.com|simplybook|leadconnectorhq\.com\/widget\/booking|\/book\/[0-9a-z-]+|href=["'][^"']*\/(book|booking|appointment|schedule)[/"'?#]/i;
const SOCIALS: [RegExp, string][] = [
  [/href=["']https?:\/\/(www\.|m\.)?facebook\.com\/(?!sharer|dialog|tr\b|plugins)[^"']+/i, "Facebook"],
  [/href=["']https?:\/\/(www\.)?instagram\.com\/[^"']+/i, "Instagram"],
  [/href=["']https?:\/\/(www\.|in\.)?linkedin\.com\/(company|in)\/[^"']+/i, "LinkedIn"],
  [/href=["']https?:\/\/(www\.)?youtube\.com\/(@|c\/|channel\/|user\/)[^"']+/i, "YouTube"],
  [/href=["']https?:\/\/(www\.)?(twitter|x)\.com\/(?!intent|share)[^"']+/i, "X (Twitter)"],
];

/** The checks for one home page (exported for tests). `extras` are what was found besides the page itself. */
export function analyseHomePage(html: string, finalUrl: string, extras: { robots: boolean; sitemap: boolean; loadMs: number; bytes: number }): { title: string; checks: AuditCheck[]; socials: string[] } {
  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "").replace(/\s+/g, " ").trim();
  const description = decode(metaContent(html, "description") ?? "").trim();
  const h1s = tags(html, "h1").length;
  const imgs = tags(html, "img");
  const withAlt = imgs.filter((t) => (attr(t, "alt") ?? "").trim().length > 0).length;
  const links = tags(html, "link");
  const text = textOf(html);
  const lower = html.toLowerCase();
  const socials = SOCIALS.filter(([re]) => re.test(html)).map(([, name]) => name);
  const chat = CHAT_WIDGETS.find(([re]) => re.test(html))?.[1] ?? null;
  const hasForm = /<form\b/i.test(html) || /<iframe[^>]+src=["'][^"']*(\/f\/|forms?\.|typeform|jotform|google\.com\/forms|leadconnectorhq\.com\/widget\/form)/i.test(html) || /data-asr-form=/i.test(html);
  const tel = /href=["']tel:/i.test(html);
  const whatsapp = /href=["'][^"']*(wa\.me\/|api\.whatsapp\.com\/send|whatsapp:\/\/send|web\.whatsapp\.com\/send)/i.test(html);
  const email = /href=["']mailto:/i.test(html) || /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i.test(text);
  const phoneText = tel || /(\+?\d[\d\s-]{8,}\d)/.test(text);
  const pixel = /connect\.facebook\.net\/[^"']*\/fbevents\.js|fbq\(\s*["']init["']/i.test(html);
  const analytics = /googletagmanager\.com\/(gtag\/js|gtm\.js)|google-analytics\.com\/(analytics|ga)\.js|gtag\(\s*["']config["']\s*,\s*["']G-/i.test(html);
  const ads = /gtag\(\s*["']config["']\s*,\s*["']AW-|googleadservices\.com|[?&]id=AW-/i.test(html);
  const map = /google\.[a-z.]+\/maps|maps\.google\.|maps\.app\.goo\.gl|goo\.gl\/maps/i.test(html);
  const reviews = /testimonial|reviews?\b|what (our )?(clients|customers|patients|students) say|★|rated \d|google rating|trustpilot|elfsight/i.test(text) || /trustindex|elfsight|reviews-widget/i.test(lower);
  const privacy = /href=["'][^"']*privacy/i.test(html) || /privacy policy/i.test(text);
  const viewport = /width\s*=\s*device-width/i.test(metaContent(html, "viewport") ?? "");
  const canonical = links.some((t) => (attr(t, "rel") ?? "").toLowerCase() === "canonical" && attr(t, "href"));
  const ogImage = !!metaContent(html, "og:image", "property");
  const favicon = links.some((t) => /(^|\s)(shortcut )?icon(\s|$)|apple-touch-icon/i.test(attr(t, "rel") ?? ""));
  const lang = /<html\b[^>]*\blang\s*=\s*["']?[a-z]/i.test(html);
  const secs = (extras.loadMs / 1000).toFixed(1);
  const kb = Math.round(extras.bytes / 1024);

  const c = (key: string, category: AuditCategory, weight: number, label: string, pass: boolean, detail: string, fix: string): AuditCheck => ({ key, category, weight, label, pass, detail, fix });
  const checks: AuditCheck[] = [
    // Found on Google
    c("title", "seo", 6, "Page title", title.length >= 10 && title.length <= 65, title ? `"${title.slice(0, 90)}" (${title.length} characters)` : "No title", "Give the home page a clear title of 10-65 characters with the main service and city, e.g. \"Dental clinic in Pune | Smile Dental\"."),
    c("description", "seo", 6, "Search description", description.length >= 50 && description.length <= 160, description ? `${description.length} characters` : "Missing", "Write a 50-160 character description: what the business does, where, and why choose it. Google shows it under the title."),
    c("h1", "seo", 4, "One main heading", h1s === 1, h1s === 0 ? "No main heading (H1)" : h1s === 1 ? "One main heading" : `${h1s} main headings`, "Use exactly one main heading (H1) that says what the business does."),
    c("mobile", "seo", 6, "Works on phones", viewport, viewport ? "Set up for phone screens" : "Not set up for phone screens", "Make the site mobile-friendly: most visitors in India come from phones, and Google ranks mobile-friendly sites higher."),
    c("speed", "seo", 5, "Loads quickly", extras.loadMs <= 2500 && extras.bytes <= 1_500_000, `Home page took ${secs} s to download (${kb} KB)`, "Speed up the home page (lighter images, fewer scripts, faster hosting). Slow pages lose visitors and rankings."),
    c("sitemap", "seo", 3, "Sitemap", extras.sitemap, extras.sitemap ? "sitemap.xml found" : "No sitemap.xml", "Add a sitemap.xml and submit it in Google Search Console so every page gets found."),
    c("robots", "seo", 2, "robots.txt", extras.robots, extras.robots ? "robots.txt found" : "No robots.txt", "Add a robots.txt that lets search engines in and points to the sitemap."),
    c("alt", "seo", 3, "Image descriptions", imgs.length === 0 || withAlt / imgs.length >= 0.8, imgs.length ? `${withAlt} of ${imgs.length} images described` : "No images", "Describe images (alt text): it helps Google Images and people using screen readers."),
    c("share", "seo", 3, "Share preview", ogImage, ogImage ? "Has a share image" : "No share image", "Add a share image and title (Open Graph) so links on WhatsApp and Facebook show a proper preview."),
    c("canonical", "seo", 2, "Canonical address", canonical, canonical ? "Set" : "Not set", "Set a canonical address so Google doesn't split rankings between www and non-www versions."),
    c("favicon", "seo", 1, "Site icon", favicon, favicon ? "Has a site icon" : "No site icon", "Add a site icon (favicon) for browser tabs and Google results."),
    c("lang", "seo", 1, "Language set", lang, lang ? "Set" : "Not set", "Set the page language so browsers and search engines read it correctly."),
    // Turns visitors into leads
    c("form", "leads", 8, "Enquiry form", hasForm, hasForm ? "Has a form" : "No form on the home page", "Add a short enquiry form (name, phone, what they need) on the home page, sent straight to a CRM with an instant reply."),
    c("call", "leads", 6, "Tap to call", tel, tel ? "Phone number is tappable" : "No tap-to-call link", "Make the phone number a tap-to-call link so phone visitors can call in one tap."),
    c("whatsapp", "leads", 5, "WhatsApp button", whatsapp, whatsapp ? "Has a WhatsApp link" : "No WhatsApp link", "Add a \"Chat on WhatsApp\" button: in India it's where most customers prefer to talk."),
    c("chat", "leads", 6, "Website chat", !!chat, chat ? `${chat} found` : "No chat widget", "Add website chat (with AI replies after hours) so visitors can ask questions and leave their details any time."),
    c("booking", "leads", 5, "Online booking", BOOKING.test(html), BOOKING.test(html) ? "Has a booking link" : "No online booking", "Let customers book online: a booking calendar with reminders cuts no-shows and phone tag."),
    // Ad tracking
    c("pixel", "tracking", 6, "Meta Pixel", pixel, pixel ? "Meta Pixel found" : "No Meta Pixel", "Install the Meta Pixel (and Conversions API) so Facebook and Instagram ads can be measured and retargeted."),
    c("analytics", "tracking", 6, "Google Analytics", analytics, analytics ? "Google Analytics / Tag Manager found" : "No Google Analytics", "Install Google Analytics 4 to see where visitors come from and what they do."),
    c("ads", "tracking", 3, "Google Ads tracking", ads, ads ? "Google Ads tag found" : "No Google Ads tag", "Add Google Ads conversion tracking before spending on Google Ads."),
    // Trust
    c("contact", "trust", 3, "Contact details", email && phoneText, email && phoneText ? "Phone and email shown" : email ? "Email shown, no phone" : phoneText ? "Phone shown, no email" : "No phone or email shown", "Show the phone number and email on every page, in the header or footer."),
    c("map", "trust", 3, "Address and map", map, map ? "Map or Google Maps link found" : "No map", "Show the address with a Google Maps link or map, and keep the Google Business Profile up to date."),
    c("reviews", "trust", 4, "Reviews on the site", reviews, reviews ? "Reviews or testimonials found" : "No reviews or testimonials", "Show recent Google reviews or testimonials, and ask happy customers for reviews automatically after each visit."),
    c("social", "trust", 3, "Social profiles", socials.length >= 2, socials.length ? socials.join(", ") : "None linked", "Link the business's Instagram, Facebook and YouTube (at least two) so visitors can see it's active."),
    c("privacy", "trust", 2, "Privacy policy", privacy, privacy ? "Linked" : "Not found", "Add a privacy policy page: it's needed for Meta and Google ads and for collecting leads."),
  ];
  return { title, checks, socials };
}

/** Category scores and the overall score (0-100) from the checks' weights. */
export function auditScores(checks: AuditCheck[]): ProspectAuditResult["scores"] {
  const pct = (list: AuditCheck[]) => {
    const total = list.reduce((s, x) => s + x.weight, 0);
    return total ? Math.round((list.filter((x) => x.pass).reduce((s, x) => s + x.weight, 0) / total) * 100) : 0;
  };
  const by = (cat: AuditCategory) => pct(checks.filter((x) => x.category === cat));
  return { overall: pct(checks), seo: by("seo"), leads: by("leads"), tracking: by("tracking"), trust: by("trust") };
}

/** "Good" / "Needs work" / "Poor" for a score. */
export const auditGrade = (score: number) => (score >= 80 ? "Good" : score >= 50 ? "Needs work" : "Poor");

/** Reads the site and runs the checks. */
export async function auditWebsite(raw: string, deps: Deps = {}): Promise<ProspectAuditResult> {
  const now = deps.now ?? Date.now;
  const url = auditUrl(raw);
  const started = now();
  const page = await fetchPublic(url, deps, { accept: "text/html,application/xhtml+xml", maxBytes: PAGE_MAX_BYTES, timeoutMs: 15_000 });
  const loadMs = Math.max(0, now() - started);
  if (!page) throw new UserFacingError("Couldn't open that website.");
  if (!/text\/html|application\/xhtml/i.test(page.type)) throw new UserFacingError("That address isn't a web page.");
  const origin = new URL(page.url).origin;
  const [robots, sitemap] = await Promise.all([
    fetchPublic(`${origin}/robots.txt`, deps, { accept: "text/plain", maxBytes: 100_000, timeoutMs: 8_000, soft: true }),
    fetchPublic(`${origin}/sitemap.xml`, deps, { accept: "application/xml,text/xml", maxBytes: 200_000, timeoutMs: 8_000, soft: true }),
  ]);
  const hasRobots = !!robots && !/<html/i.test(robots.body) && /user-agent|sitemap|disallow|allow/i.test(robots.body);
  const robotsSitemap = /^\s*sitemap:\s*\S+/im.test(robots?.body ?? "");
  const hasSitemap = (!!sitemap && /<(urlset|sitemapindex)\b/i.test(sitemap.body)) || robotsSitemap;
  const bytes = Buffer.byteLength(page.body);
  const { title, checks, socials } = analyseHomePage(page.body, page.url, { robots: hasRobots, sitemap: hasSitemap, loadMs, bytes });
  return { url, finalUrl: page.url, title, loadMs, bytes, checks, scores: auditScores(checks), socials };
}

const auditInput = z.object({
  businessName: z.string().trim().min(1, "Type the business's name.").max(120, "Names can be up to 120 characters."),
  url: z.string().trim().min(1, "Type the website's address.").max(2000),
});

/** Runs an audit and saves it for the agency. Returns its id. */
export async function runProspectAudit(tx: UserTx, scope: { agencyId: string; userId: string }, input: z.input<typeof auditInput>, deps: Deps = {}): Promise<string> {
  const d = auditInput.parse(input);
  const result = await auditWebsite(d.url, deps);
  try {
    const [row] = await tx
      .insert(prospectAudits)
      .values({ agencyId: scope.agencyId, businessName: d.businessName, url: result.url, finalUrl: result.finalUrl, score: result.scores.overall, result: result as unknown as Record<string, unknown>, createdBy: scope.userId })
      .returning({ id: prospectAudits.id });
    return row!.id;
  } catch (error) {
    if (isPermissionDenied(error)) throw new UserFacingError("Only this agency's team can run audits here.");
    throw error;
  }
}

const toAudit = (r: typeof prospectAudits.$inferSelect): ProspectAudit => ({ id: r.id, businessName: r.businessName, url: r.url, finalUrl: r.finalUrl, score: r.score, result: r.result as unknown as ProspectAuditResult, createdAt: r.createdAt, createdBy: r.createdBy });

export async function listProspectAudits(tx: UserTx, agencyId: string, limit = 100): Promise<ProspectAudit[]> {
  const rows = await tx.select().from(prospectAudits).where(eq(prospectAudits.agencyId, agencyId)).orderBy(desc(prospectAudits.createdAt)).limit(limit);
  return rows.map(toAudit);
}

export async function getProspectAudit(tx: UserTx, id: string): Promise<(ProspectAudit & { agencyId: string }) | null> {
  if (!z.uuid().safeParse(id).success) return null;
  const [row] = await tx.select().from(prospectAudits).where(eq(prospectAudits.id, id));
  return row ? { ...toAudit(row), agencyId: row.agencyId } : null;
}

export async function deleteProspectAudit(tx: UserTx, agencyId: string, id: string): Promise<void> {
  if (!z.uuid().safeParse(id).success) throw new UserFacingError("That audit no longer exists.");
  const rows = await tx.delete(prospectAudits).where(and(eq(prospectAudits.agencyId, agencyId), eq(prospectAudits.id, id))).returning({ id: prospectAudits.id });
  if (!rows.length) throw new UserFacingError("Only the person who ran this audit, or an admin who manages the team, can delete it.");
}
