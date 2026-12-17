import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPrivateAddress, type Lookup } from "./webhook-out";

/**
 * Link cards on community posts (docs/COMMUNITY.md "Link cards"): the server reads the first link's Open Graph tags
 * when a member posts. Only public http(s) addresses: every hop (up to 3 redirects) is checked to resolve to public
 * IPs only, 3 seconds in all, at most 512 KB read, HTML only. Anything that fails is no card: the post keeps a plain
 * link. The card is stored with the post, so the page is fetched once, not on every view.
 */

export type LinkPreview = { url: string; title: string | null; description: string | null; image_url: string | null; site_name: string | null };

export const LINK_PREVIEW_TIMEOUT_MS = 3000;
export const LINK_PREVIEW_MAX_BYTES = 512 * 1024;
const MAX_REDIRECTS = 3;

const defaultLookup: Lookup = async (host) => (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);

/** Why the server won't fetch this address (not http(s), credentials, a port other than 80/443, private IPs), or null. */
export async function linkPreviewProblem(raw: string, lookup: Lookup = defaultLookup): Promise<string | null> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "not a valid address";
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return "only http and https";
  if (url.username || url.password) return "no credentials";
  if (url.port && url.port !== "80" && url.port !== "443") return "only the usual ports";
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host.includes(".") && !isIP(host)) return "not a public host";
  if (host === "localhost" || /\.(localhost|local|internal|lan|home|corp)$/.test(host)) return "not a public host";
  let ips: string[];
  try {
    ips = isIP(host) ? [host] : await lookup(host);
  } catch {
    return "does not resolve";
  }
  if (!ips.length || ips.some(isPrivateAddress)) return "not a public host";
  return null;
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", "#39": "'" };
function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z0-9]+);/gi, (m, e: string) => {
    const k = e.toLowerCase();
    if (k.startsWith("#x")) return safeChar(parseInt(k.slice(2), 16)) ?? m;
    if (k.startsWith("#")) return safeChar(parseInt(k.slice(1), 10)) ?? m;
    return ENTITIES[k] ?? m;
  });
}
const safeChar = (n: number) => (Number.isFinite(n) && n > 31 && n < 0x110000 && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : null);
const clean = (s: string | null | undefined, max: number) => {
  const v = decodeEntities(s ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  return v ? v.slice(0, max) : null;
};

/** The attributes of one tag (`<meta property="og:title" content="…">`), names lowercased. */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z_:-]+)\s*=\s*("([^"]*)"|'([^']*)'|([^\s>"']+))/g)) out[m[1]!.toLowerCase()] = m[3] ?? m[4] ?? m[5] ?? "";
  return out;
}

/** Reads the card from a page's HTML: Open Graph first, then Twitter cards, then <title> and the description. */
export function parseLinkPreview(html: string, pageUrl: string): LinkPreview | null {
  const head = html.slice(0, LINK_PREVIEW_MAX_BYTES);
  const meta = new Map<string, string>();
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0]);
    const key = (a.property ?? a.name ?? "").toLowerCase();
    if (key && a.content !== undefined && !meta.has(key)) meta.set(key, a.content);
  }
  const titleTag = /<title[^>]*>([\s\S]{0,600}?)<\/title>/i.exec(head)?.[1];
  const title = clean(meta.get("og:title") ?? meta.get("twitter:title") ?? titleTag, 300);
  const description = clean(meta.get("og:description") ?? meta.get("twitter:description") ?? meta.get("description"), 600);
  let image: string | null = null;
  const rawImage = meta.get("og:image:secure_url") ?? meta.get("og:image") ?? meta.get("twitter:image");
  if (rawImage) {
    try {
      const u = new URL(decodeEntities(rawImage.trim()), pageUrl);
      // Only https pictures, shown straight from the site; nothing with quotes or spaces.
      if (u.protocol === "https:" && u.toString().length <= 1000 && !/[\s"<>]/.test(u.toString())) image = u.toString();
    } catch {
      image = null;
    }
  }
  let site = clean(meta.get("og:site_name"), 100);
  if (!site) {
    try {
      site = new URL(pageUrl).hostname.replace(/^www\./, "").slice(0, 100);
    } catch {
      site = null;
    }
  }
  if (!title && !description) return null;
  return { url: pageUrl, title, description, image_url: image, site_name: site };
}

/** Reads at most `max` bytes of the body and stops. */
async function readCapped(res: Response, max: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (let part = await reader.read(); !part.done; part = await reader.read()) {
    const room = max - size;
    chunks.push(part.value.length > room ? part.value.subarray(0, room) : part.value);
    size += Math.min(part.value.length, room);
    if (size >= max) {
      await reader.cancel().catch(() => {});
      break;
    }
  }
  return new TextDecoder("utf-8", { fatal: false }).decode(Buffer.concat(chunks));
}

/**
 * The card for a link, or null (never throws). Every hop is checked before it's fetched; redirects aren't followed by
 * fetch itself, so a public address can't bounce the server to a private one.
 */
export async function fetchLinkPreview(raw: string, deps: { fetch?: typeof fetch; lookup?: Lookup; timeoutMs?: number } = {}): Promise<LinkPreview | null> {
  const f = deps.fetch ?? fetch;
  const deadline = AbortSignal.timeout(deps.timeoutMs ?? LINK_PREVIEW_TIMEOUT_MS);
  let url = raw;
  try {
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (await linkPreviewProblem(url, deps.lookup)) return null;
      const res = await f(url, {
        redirect: "manual",
        signal: deadline,
        headers: { accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1", "user-agent": "Mozilla/5.0 (compatible; LinkPreview/1.0)" },
      });
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get("location");
        await res.body?.cancel().catch(() => {});
        if (!loc) return null;
        url = new URL(loc, url).toString();
        continue;
      }
      if (!res.ok || !/text\/html|application\/xhtml/i.test(res.headers.get("content-type") ?? "")) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const declared = Number(res.headers.get("content-length") ?? 0);
      if (declared > 20 * LINK_PREVIEW_MAX_BYTES) {
        await res.body?.cancel().catch(() => {});
        return null;
      }
      const card = parseLinkPreview(await readCapped(res, LINK_PREVIEW_MAX_BYTES), url);
      // The card opens the link the member wrote, not where it redirected.
      return card && { ...card, url: raw.slice(0, 2000) };
    }
    return null;
  } catch {
    return null;
  }
}
