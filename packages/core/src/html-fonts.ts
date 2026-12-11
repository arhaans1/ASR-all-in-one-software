/**
 * Google Fonts served from the page's own address (docs/FUNNELS.md "Speed"): instead of Google's stylesheet and its
 * seven or so files per page, the page gets its @font-face rules inline and fonts cut down to the characters it uses
 * (Google's own `text=` subsetting), fetched through /api/font. One file per family and style, often a third the size,
 * from the same connection as the page, the body font preloaded, `font-display: swap`. The fonts keep all their
 * variable axes (weight and optical size), so the page looks exactly the same.
 *
 * If Google can't be reached the page keeps its Google stylesheet (speedUpHtml still makes it non-blocking).
 */

const GOOGLE_CSS = /^https:\/\/fonts\.googleapis\.com\/css2?\?[^"'<>\s]{1,600}$/;
const LINK_TAG = /<link\b[^>]*>/gi;
const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const FONT_IMPORT = /@import\s+(?:url\(\s*["']?(https:\/\/fonts\.googleapis\.com\/css2?\?[^"')\s]{1,600})["']?\s*\)|["'](https:\/\/fonts\.googleapis\.com\/css2?\?[^"'\s]{1,600})["'])\s*;?/gi;
const NOSCRIPT = /<noscript\b[\s\S]*?<\/noscript>/gi;

/** Google answers with WOFF2 files (and one file per family and style for `text=`) to a current browser. */
export const FONT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
/** Above this many distinct characters (a page in a script with thousands of glyphs) Google's usual split files are kept. */
const MAX_TEXT_CHARS = 1500;
const FETCH_TIMEOUT_MS = 2500;
const FAILURE_MS = 60_000;

const attrValue = (tag: string, name: string) => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
};

const NAMED: Record<string, string> = {
  nbsp: " ", copy: "©", reg: "®", trade: "™", pound: "£", euro: "€", yen: "¥", cent: "¢", deg: "°", times: "×", divide: "÷",
  middot: "·", bull: "•", hellip: "…", ndash: "–", mdash: "—", lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»",
  sbquo: "‚", bdquo: "„", rarr: "→", larr: "←", uarr: "↑", darr: "↓", harr: "↔", check: "✓", minus: "−", plusmn: "±", frac12: "½",
  frac14: "¼", frac34: "¾", sect: "§", para: "¶", dagger: "†", Dagger: "‡", prime: "′", Prime: "″", star: "☆", starf: "★", hearts: "♥",
};

/** Turns HTML character references into characters (enough to know which characters a page shows). */
function decodeEntities(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,15}));/gi, (m, dec: string, hex: string, name: string) => {
    if (name) return NAMED[name] ?? (name.length <= 6 ? "" : m);
    const code = dec ? Number(dec) : parseInt(hex, 16);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });
}

/** CSS escapes (`\2713 `, `\"`) in `content:` strings. */
const decodeCssEscapes = (text: string) => text.replace(/\\([0-9a-f]{1,6})\s?|\\(.)/gi, (_m, hex: string, ch: string) => (hex ? String.fromCodePoint(parseInt(hex, 16) || 0x20) : ch));

/** Always included: digits and common punctuation (prices, counters and dates a script may write later). */
const ALWAYS = " 0123456789.,:;!?'\"()[]-/%&+@#*$₹";

/**
 * Every character the page shows in its fonts: its text (not scripts or styles), its form fields' placeholders and
 * values, and the `content:` strings in its styles, plus digits and common punctuation. Sorted, so the same page always
 * asks for the same fonts.
 */
export function pageCharacters(html: string): string {
  const set = new Set<string>();
  const add = (s: string) => {
    for (const ch of s) {
      const cp = ch.codePointAt(0)!;
      // Controls, private use, emoji and pictographs: never in a text font.
      if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0) || (cp >= 0xe000 && cp <= 0xf8ff) || cp >= 0x1f000 || (cp >= 0xfe00 && cp <= 0xfe0f) || cp === 0x200d) continue;
      set.add(ch);
    }
  };
  add(ALWAYS);
  const body = /<body\b[^>]*>/i.exec(html);
  const visible = (body ? html.slice(body.index) : html).replace(/<!--[\s\S]*?-->|<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, " ");
  for (const m of visible.matchAll(/\s(?:placeholder|value)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) add(decodeEntities(m[1] ?? m[2] ?? ""));
  add(decodeEntities(visible.replace(/<[^>]*>/g, " ")));
  for (const m of html.matchAll(/content\s*:\s*(["'])((?:\\.|(?!\1)[^\\])*)\1/g)) add(decodeCssEscapes(m[2]!));
  return [...set].sort((a, b) => a.codePointAt(0)! - b.codePointAt(0)!).join("");
}

/**
 * This site's address for a file on Google's font server: `/_font/l/<kit>/<skey>/<v>` (a subset kit) or `/_font/s/…`
 * (a regular file), which the CDN fetches from Google and keeps without running a function (next.config.ts
 * `fontRewrites`); anything else through /api/font (only its path and query are kept).
 */
export function fontProxyPath(gstatic: string): string | null {
  let u: URL;
  try {
    u = new URL(gstatic);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || u.hostname !== "fonts.gstatic.com") return null;
  if (u.pathname === "/l/font") {
    const kit = u.searchParams.get("kit") ?? "";
    const skey = u.searchParams.get("skey") ?? "";
    const v = u.searchParams.get("v") ?? "";
    if ([...u.searchParams.keys()].length === 3 && /^[A-Za-z0-9_-]{1,1000}$/.test(kit) && /^[a-f0-9]{1,64}$/.test(skey) && /^v\d{1,4}$/.test(v)) return `/_font/l/${kit}/${skey}/${v}`;
  } else if (!u.search && /^\/s\/[a-z0-9]+\/v\d{1,4}\/[A-Za-z0-9_-]+\.woff2$/.test(u.pathname)) return `/_font${u.pathname}`;
  const path = u.pathname + u.search;
  return gstaticFontUrl(path) ? `/api/font?u=${encodeURIComponent(path)}` : null;
}

/** The Google font file /api/font may fetch for `?u=` (a subset kit or a regular file), or null. */
export function gstaticFontUrl(path: string | null | undefined): string | null {
  if (!path || path.length > 1200) return null;
  const ok = /^\/l\/font\?[A-Za-z0-9_\-=&.%]+$/.test(path) || /^\/s\/[a-z0-9]+\/v\d{1,4}\/[A-Za-z0-9_-]+\.woff2$/.test(path);
  return ok ? `https://fonts.gstatic.com${path}` : null;
}

type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;
export type SelfHostedFonts = { css: string; preload: string | null };

const cache = new Map<string, Promise<SelfHostedFonts | null>>();
const CACHE_MAX = 300;

/**
 * The @font-face rules for these Google Fonts stylesheets, cut down to `text`, with every file from /api/font. The
 * preload is the first family's upright style (usually the body text). Null when Google can't be reached (or answers
 * something unexpected). Kept in memory, so a page's cached copy refreshing doesn't ask Google again.
 */
export function selfHostedFonts(hrefs: string[], text: string, fetcher: Fetcher = fetch): Promise<SelfHostedFonts | null> {
  const subset = text.length <= MAX_TEXT_CHARS ? text : "";
  const key = JSON.stringify([hrefs, subset]);
  const hit = cache.get(key);
  if (hit) return hit;
  const job = loadFonts(hrefs, subset, fetcher).catch(() => null);
  if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value!);
  cache.set(key, job);
  // A failure is remembered for a minute only (a page rendered meanwhile keeps Google's stylesheet), then tried again.
  void job.then((r) => {
    if (!r) setTimeout(() => cache.get(key) === job && cache.delete(key), FAILURE_MS).unref?.();
  });
  return job;
}

async function loadFonts(hrefs: string[], text: string, fetcher: Fetcher): Promise<SelfHostedFonts | null> {
  const sheets = await Promise.all(
    hrefs.map(async (href) => {
      const url = swapDisplay(href) + (text ? `&text=${encodeURIComponent(text)}` : "");
      const res = await fetcher(url, { headers: { "user-agent": FONT_USER_AGENT, accept: "text/css" }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!res.ok) return null;
      const css = await res.text();
      return css.length < 200_000 ? css : null;
    }),
  );
  if (sheets.some((s) => s === null)) return null;
  let preload: string | null = null;
  let firstFamily: string | null = null;
  const faces: string[] = [];
  for (const sheet of sheets) {
    for (const m of sheet!.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
      const body = m[1]!;
      let bad = false;
      const src = body.replace(/url\(\s*["']?(https:\/\/fonts\.gstatic\.com\/[^"')\s]+)["']?\s*\)/g, (_u, file: string) => {
        const path = fontProxyPath(file);
        if (!path) bad = true;
        return `url(${path})`;
      });
      if (bad || !/url\(\/(?:_font\/|api\/font\?u=)/.test(src)) return null;
      const family = /font-family:\s*([^;]+);/.exec(body)?.[1]?.trim() ?? "";
      firstFamily ??= family;
      if (!preload && family === firstFamily && /font-style:\s*normal/.test(body)) preload = /url\((\/(?:_font\/|api\/font\?u=)[^)]+)\)/.exec(src)![1]!;
      faces.push(`@font-face{${src.replace(/\s*\n\s*/g, "").replace(/;\s*$/, "")}}`);
    }
  }
  return faces.length ? { css: faces.join(""), preload } : null;
}

const swapDisplay = (href: string) => {
  const url = href.replace(/&amp;/g, "&");
  return /[?&]display=/.test(url) ? url.replace(/([?&]display=)[a-z]+/, "$1swap") : `${url}&display=swap`;
};

/**
 * A website (HTML) page with its Google Fonts stylesheets (`<link>` or `@import`) replaced by inline @font-face rules for
 * fonts from this site, cut to the page's characters, and a preload of its body font. Unchanged when the page uses no
 * Google Fonts or Google can't be reached. `extra`: characters a script may show later (a form's messages).
 */
export async function selfHostPageFonts(html: string, fetcher: Fetcher = fetch, extra = ""): Promise<string> {
  const kept: string[] = [];
  let out = html.replace(NOSCRIPT, (m) => `\u0000${kept.push(m) - 1}\u0000`);
  const hrefs: string[] = [];
  out = out.replace(LINK_TAG, (tag) => {
    const rel = (attrValue(tag, "rel") ?? "").toLowerCase().split(/\s+/);
    const href = attrValue(tag, "href")?.replace(/&amp;/g, "&");
    if (!rel.includes("stylesheet") || !href || !GOOGLE_CSS.test(href)) return tag;
    const media = attrValue(tag, "media");
    if (media && media !== "all" && media !== "screen") return tag;
    hrefs.push(href);
    return "";
  });
  out = out.replace(STYLE_BLOCK, (block, css: string) => {
    const cleaned = css.replace(FONT_IMPORT, (_m, a: string | undefined, b: string | undefined) => (hrefs.push((a ?? b)!.replace(/&amp;/g, "&")), ""));
    return cleaned === css ? block : block.replace(css, cleaned);
  });
  if (!hrefs.length) return html;
  // Google's own preconnects are no longer needed.
  out = out.replace(/<link\b[^>]*rel=["']?preconnect["']?[^>]*fonts\.(?:googleapis|gstatic)\.com[^>]*>/gi, "");
  const fonts = await selfHostedFonts([...new Set(hrefs)], extra ? mergeCharacters(pageCharacters(html), extra) : pageCharacters(html), fetcher);
  if (!fonts) return html;
  const tags = `${fonts.preload ? `<link rel="preload" as="font" type="font/woff2" href="${fonts.preload}" crossorigin>` : ""}<style data-asr-fonts>${fonts.css}</style>`;
  const head = /<head(?:\s[^>]*)?>/i.exec(out);
  out = head ? out.slice(0, head.index + head[0].length) + tags + out.slice(head.index + head[0].length) : tags + out;
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)] ?? "");
}

/** Two character lists as one, sorted. */
function mergeCharacters(a: string, b: string): string {
  return [...new Set([...a, ...b])].sort((x, y) => x.codePointAt(0)! - y.codePointAt(0)!).join("");
}

/** Basic Latin letters: what a form's error messages and the like (written by its script) need. */
export const LATIN_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
