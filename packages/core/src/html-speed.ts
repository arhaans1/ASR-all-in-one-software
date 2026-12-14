import { pickVariant, storedCopies, variantSrc, variantSrcset, type PageImages } from "./image-variants-shared";

/**
 * Small, safe speed fixes for published website (HTML) pages, done as they're served (docs/FUNNELS.md "Speed"). The
 * page's own HTML is never changed in the database, and the page looks the same once its fonts arrive:
 *
 * - Google Fonts stylesheets (`<link rel="stylesheet">` and `@import` in a `<style>`) stop blocking the first paint:
 *   they load as a preload that turns into a stylesheet, with `display=swap` so text shows in a fallback font meanwhile,
 *   and a `<noscript>` copy. The browser connects to Google's font servers early (preconnect).
 * - The first big image (the likely largest paint; logos, icons and small images are skipped) gets `fetchpriority="high"`
 *   unless the page set its own priority or lazy loading. Images after it load lazily (unless the page says otherwise).
 * - Images from this project's public storage, and Library images in the R2 public bucket (docs/R2.md), get a `srcset`
 *   of resized WebP copies (/api/thumb), so a phone downloads a phone-sized image. The original stays as `src`. The logo at the top (and the hero) also load first
 *   (`fetchpriority="high"`); their copies are made ahead of visitors when the pages are warmed.
 * - Background images from storage in the page's styles get the same resized copies through `image-set()` (smaller ones
 *   on phones), added after the page's own rule so its cascade is unchanged; browsers without `image-set()` keep the
 *   original.
 * - Long pages: their top-level sections after the first (and the footer) get `content-visibility: auto`, so the browser
 *   lays out and paints only what's near the screen: style and layout of a long page drop to a fraction (no section
 *   holding a fixed-position element, and none marked `data-asr-cv="off"`).
 * - Endless decorative animations (`infinite`) wait until the page has loaded and gone quiet (or the visitor scrolls,
 *   taps or types): each frame of them restyles the page, which competes with the first paint on a slow phone.
 * - The page's inline styles lose their comments and extra whitespace.
 */

const GOOGLE_CSS = /^https:\/\/fonts\.googleapis\.com\/css2?\?[^"'<>\s]{1,600}$/;
const LINK_TAG = /<link\b[^>]*>/gi;
const STYLE_BLOCK = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
const FONT_IMPORT = /@import\s+(?:url\(\s*["']?(https:\/\/fonts\.googleapis\.com\/css2?\?[^"')\s]{1,600})["']?\s*\)|["'](https:\/\/fonts\.googleapis\.com\/css2?\?[^"'\s]{1,600})["'])\s*;?/gi;
const NOSCRIPT = /<noscript\b[\s\S]*?<\/noscript>/gi;

const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
const attrValue = (tag: string, name: string) => {
  const m = attr(tag, name);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
};
const escapeAttr = (v: string) => v.replace(/&(?!amp;|#)/g, "&amp;").replace(/"/g, "&quot;");

/** The stylesheet address with display=swap (Google's default is to hide text until the font loads). */
export function swapFontUrl(href: string): string {
  const url = href.replace(/&amp;/g, "&");
  return /[?&]display=/.test(url) ? url.replace(/([?&]display=)[a-z]+/, "$1swap") : `${url}&display=swap`;
}

function nonBlockingFont(href: string): string {
  const h = escapeAttr(swapFontUrl(href));
  return `<link rel="preload" as="style" href="${h}" onload="this.onload=null;this.rel='stylesheet'"><noscript><link rel="stylesheet" href="${h}"></noscript>`;
}

const PRECONNECT = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>';

/**
 * `storage`: the public storage address images are resized from (`<supabase>/storage/v1/object/public/`). `r2`: the R2
 * public bucket's address (NEXT_PUBLIC_R2_PUBLIC_URL, a custom domain or r2.dev; docs/R2.md), whose images are resized
 * through /api/thumb too. `images`: the page's Library images with stored copies (lib/image-variants, Supabase only),
 * used instead of /api/thumb.
 */
export function speedUpHtml(html: string, options: ImageOptions = {}): string {
  // Leave <noscript> blocks alone (they may hold the page's own fallbacks): set them aside and put them back after.
  const kept: string[] = [];
  let out = html.replace(NOSCRIPT, (m) => `\u0000${kept.push(m) - 1}\u0000`);
  let fonts = 0;

  out = out.replace(LINK_TAG, (tag) => {
    const rel = (attrValue(tag, "rel") ?? "").toLowerCase().split(/\s+/);
    const href = attrValue(tag, "href");
    if (!rel.includes("stylesheet") || !href || !GOOGLE_CSS.test(href.replace(/&amp;/g, "&"))) return tag;
    const media = attrValue(tag, "media");
    if (media && media !== "all" && media !== "screen") return tag;
    fonts += 1;
    return nonBlockingFont(href);
  });

  out = out.replace(STYLE_BLOCK, (block, css: string) => {
    const hrefs: string[] = [];
    const cleaned = css.replace(FONT_IMPORT, (_m, a: string | undefined, b: string | undefined) => (hrefs.push((a ?? b)!), ""));
    if (!hrefs.length) return block;
    fonts += hrefs.length;
    return hrefs.map(nonBlockingFont).join("") + block.replace(css, cleaned);
  });

  if (fonts && !/<link[^>]+rel=["']?preconnect["']?[^>]+fonts\.gstatic\.com/i.test(out)) out = addToHead(out, PRECONNECT);

  out = images(out, options);
  const endless: string[] = [];
  out = out.replace(STYLE_BLOCK, (block, css: string) => {
    const small = minifyCss(css);
    endless.push(...endlessAnimations(small));
    const next = cssImages(small, options.storage, options.images, options.r2);
    return next === css ? block : block.replace(css, () => next);
  });
  out = contentVisibility(out);
  if (endless.length) out = addToHead(out, laterAnimations(endless));
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)] ?? "");
}

const PAGE_WIDTHS = [640, 960, 1280, 1920];
const COPY_WIDTHS = [320, 640, 960, 1280, 1920];
const RESIZABLE = /^(?:media|branding)\/[^?#"'<>\s]+\.(?:jpe?g|png|webp|avif)$/i;
/** In the R2 public bucket every image is a Library image (`<account>/<folder>/<file>`). */
const R2_RESIZABLE = /^[^?#"'<>\s]+\.(?:jpe?g|png|webp|avif)$/i;
/** `r2` as a prefix ("<base>/"), or "" when R2 isn't set up. */
const r2Prefix = (r2?: string) => (r2 ? `${r2.replace(/\/+$/, "")}/` : "");
/** Whether an address is a public storage image (Supabase or R2) that /api/thumb can resize. */
function canResize(src: string, o: ImageOptions): boolean {
  if (o.storage && src.startsWith(o.storage)) return RESIZABLE.test(src.slice(o.storage.length));
  const r2 = r2Prefix(o.r2);
  return !!r2 && src.startsWith(r2) && R2_RESIZABLE.test(src.slice(r2.length));
}

const thumbUrl = (src: string, width: number) => `/api/thumb?w=${width}&amp;src=${encodeURIComponent(src)}`;
type ImageOptions = { storage?: string; r2?: string; images?: PageImages };
/** A copy of a storage image at least `min` wide (or its widest): a stored copy when it has them, else /api/thumb. */
function copyAt(src: string, min: number, o: ImageOptions): string {
  const stored = storedCopies(src, o.storage, o.images);
  return stored ? variantSrc(stored.path, pickVariant(stored.widths, min)) : thumbUrl(src, copyWidth(min));
}
/** The smallest copy at least this wide (or the biggest there is). */
const copyWidth = (min: number) => COPY_WIDTHS.find((w) => w >= min) ?? COPY_WIDTHS[COPY_WIDTHS.length - 1]!;
/** The image's width on the page: its width attribute, or a width in pixels in its style. */
function shownWidth(tag: string): number {
  const attrWidth = Number(attrValue(tag, "width") ?? "");
  if (attrWidth > 0) return attrWidth;
  const style = /(?:^|;)\s*width\s*:\s*(\d+(?:\.\d+)?)px/i.exec(attrValue(tag, "style") ?? "");
  return style ? Number(style[1]) : 0;
}

/**
 * Images in <body>: fetchpriority="high" on the logo at the top and on the likely largest paint, lazy loading after it,
 * resized copies for storage images.
 */
function images(html: string, o: ImageOptions): string {
  const body = /<body\b[^>]*>/i.exec(html);
  const start = body ? body.index + body[0].length : 0;
  const ownPriority = /\sfetchpriority\s*=\s*["']?high/i.test(html.slice(start));
  const IMG = /<img\b[^>]*>/gi;
  IMG.lastIndex = start;
  let out = html.slice(0, start);
  let at = start;
  let seen = 0;
  // Once the hero is found (or the page chose its own priority), later images are below it.
  let past = false;
  let decided = ownPriority;
  let logo = false;
  let hero = "";
  for (let m = IMG.exec(html); m; m = IMG.exec(html)) {
    let tag = m[0];
    const loading = (attrValue(tag, "loading") ?? "").toLowerCase();
    const prio = attrValue(tag, "fetchpriority");
    if (!decided && seen < 3) {
      if (loading === "lazy" || prio !== null) decided = true;
      else if (!logo && logoCandidate(tag)) {
        // The logo at the top shows in the first screen: it loads first too, at its own size.
        logo = true;
        tag = withDensitySrcset(tag.replace(/^<img/i, '<img fetchpriority="high"'), o);
        out += html.slice(at, m.index) + tag;
        at = m.index + m[0].length;
        seen += 1;
        continue;
      } else if (heroCandidate(tag)) {
        tag = withSrcset(tag.replace(/^<img/i, '<img fetchpriority="high"'), o);
        hero = tag;
        decided = true;
        past = true;
        out += html.slice(at, m.index) + tag;
        at = m.index + m[0].length;
        seen += 1;
        continue;
      }
    } else if (!decided) decided = true;
    if ((past || (ownPriority && prio === null && seen > 0) || seen >= 3) && !loading && prio === null) tag = tag.replace(/^<img/i, '<img loading="lazy" decoding="async"');
    if (prio !== null && /high/i.test(prio)) past = true;
    else if (heroCandidate(tag)) tag = withSrcset(tag, o);
    out += html.slice(at, m.index) + tag;
    at = m.index + m[0].length;
    seen += 1;
  }
  return heroPreload(out + html.slice(at), hero);
}

/**
 * The likely largest paint's copies, asked for from <head> (before the parser reaches the image), exactly as the image
 * asks for them so the browser uses one download. Only for its stored copies or /api/thumb copies.
 */
function heroPreload(html: string, tag: string): string {
  const srcset = tag ? attrValue(tag, "srcset") : null;
  if (!srcset || !/(?:^|\s|,)(?:\/_img\/|\/api\/thumb\?)/.test(srcset)) return html;
  const sizes = attrValue(tag, "sizes");
  const q = (v: string) => v.replace(/"/g, "&quot;");
  return addToHead(html, `<link rel="preload" as="image" imagesrcset="${q(srcset)}"${sizes ? ` imagesizes="${q(sizes)}"` : ""} fetchpriority="high">`);
}

const named = (tag: string) => `${attrValue(tag, "class") ?? ""} ${attrValue(tag, "id") ?? ""} ${attrValue(tag, "alt") ?? ""}`;

function heroCandidate(tag: string): boolean {
  const width = Number(attrValue(tag, "width") ?? "");
  const height = Number(attrValue(tag, "height") ?? "");
  return !((width && width < 200) || (height && height < 120) || /^data:/i.test(attrValue(tag, "src") ?? "") || /logo|icon|avatar|badge/i.test(named(tag)));
}

const logoCandidate = (tag: string) => /logo/i.test(named(tag)) && !/^data:/i.test(attrValue(tag, "src") ?? "");

/** A storage image's own address, if it can have resized copies. */
function resizable(tag: string, o: ImageOptions): string | null {
  if (attrValue(tag, "srcset") !== null) return null;
  const src = (attrValue(tag, "src") ?? "").replace(/&amp;/g, "&");
  return canResize(src, o) ? src : null;
}

/** A srcset of resized copies for an image in this project's public storage (none if the page set its own). */
function withSrcset(tag: string, o: ImageOptions): string {
  const src = resizable(tag, o);
  if (!src) return tag;
  const width = shownWidth(tag);
  // Up to twice the shown width (a phone's sharper screen); any width when the page doesn't say.
  const stored = storedCopies(src, o.storage, o.images);
  const widths = width > 0 ? COPY_WIDTHS.filter((w) => w <= copyWidth(width * 2)) : PAGE_WIDTHS;
  const set = stored ? variantSrcset(stored.path, stored.widths, width > 0 ? width * 2 : undefined) : widths.map((w) => `${thumbUrl(src, w)} ${w}w`).join(", ");
  const sizes = width > 0 ? `(max-width: ${width}px) 100vw, ${width}px` : "100vw";
  return tag.replace(/^<img/i, `<img srcset="${set}" sizes="${sizes}"`);
}

/**
 * A logo, when its width on the page is known: its stored copies up to the one twice as wide, by width (`sizes` is its
 * width), so each screen takes the smallest copy that's sharp enough (a 1.75x phone needn't take the 2x copy);
 * /api/thumb copies for ordinary and sharp screens (1x, 2x) otherwise.
 */
function withDensitySrcset(tag: string, o: ImageOptions): string {
  const src = resizable(tag, o);
  const width = shownWidth(tag);
  if (!src || !width) return tag;
  const stored = storedCopies(src, o.storage, o.images);
  if (stored) return tag.replace(/^<img/i, `<img srcset="${variantSrcset(stored.path, stored.widths, width * 2)}" sizes="${width}px"`);
  const one = copyAt(src, width, o);
  const two = copyAt(src, width * 2, o);
  return tag.replace(/^<img/i, `<img srcset="${one} 1x${two !== one ? `, ${two} 2x` : ""}"`);
}

/** Comments and extra whitespace out of a stylesheet (strings kept as they are). */
export function minifyCss(css: string): string {
  let out = "";
  let space = false;
  for (let i = 0; i < css.length; i++) {
    const c = css[i]!;
    if (c === '"' || c === "'") {
      let end = i + 1;
      while (end < css.length && css[end] !== c && css[end] !== "\n") end += css[end] === "\\" ? 2 : 1;
      if (space && out && !/[{};,>]$/.test(out)) out += " ";
      space = false;
      out += css.slice(i, end + 1);
      i = end;
    } else if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end < 0) break;
      i = end + 1;
      space = true;
    } else if (/\s/.test(c)) space = true;
    else {
      if (space && out && !/[{};,>]$/.test(out) && !/[{};,>]/.test(c)) out += " ";
      space = false;
      out += c;
    }
  }
  return out.replace(/;}/g, "}");
}

/**
 * Background images from storage in a stylesheet's top-level rules: after each such rule, the same declaration with
 * resized WebP copies (`image-set`, 960 / 1920 px wide, 640 / 960 on phones), for browsers that support it. The page's
 * own rule stays (older browsers keep the original image), and nothing else in its cascade moves.
 */
export function cssImages(css: string, storage?: string, images?: PageImages, r2?: string): string {
  const o: ImageOptions = { storage, images, r2 };
  if (!(storage && css.includes(storage)) && !(r2Prefix(r2) && css.includes(r2Prefix(r2)))) return css;
  const URL_IN_CSS = /url\(\s*(["']?)([^"')\s]+)\1\s*\)/g;
  const set = (decl: string, a: number, b: number) =>
    decl.replace(URL_IN_CSS, (m, _q: string, u: string) => (canResize(u, o) ? `image-set(url("${copyAt(u, a, o).replace(/&amp;/g, "&")}") 1x,url("${copyAt(u, b, o).replace(/&amp;/g, "&")}") 2x)` : m));
  let out = "";
  let i = 0;
  while (i < css.length) {
    const open = css.indexOf("{", i);
    if (open < 0) break;
    const close = matchingBrace(css, open);
    if (close < 0) break;
    const prelude = css.slice(i, open);
    const selector = prelude.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[\s;]+/, "").trim();
    const body = css.slice(open + 1, close);
    out += css.slice(i, close + 1);
    i = close + 1;
    if (!selector || selector.startsWith("@") || body.includes("{")) continue;
    const decls = splitDeclarations(body).filter((d) => [...d.matchAll(URL_IN_CSS)].some((u) => canResize(u[2]!, o)));
    if (!decls.length) continue;
    const wide = decls.map((d) => set(d, 960, 1920)).join(";");
    const phone = decls.map((d) => set(d, 640, 960)).join(";");
    out += `@supports (background-image:image-set(url("data:,") 1x)){${selector}{${wide}}@media (max-width:640px){${selector}{${phone}}}}`;
  }
  return out + css.slice(i);
}

/** The `}` closing the block that opens at `open` (strings and comments skipped), or -1. */
function matchingBrace(css: string, open: number): number {
  let depth = 0;
  for (let i = open; i < css.length; i++) {
    const c = css[i];
    if (c === '"' || c === "'") {
      const end = css.indexOf(c, i + 1);
      if (end < 0) return -1;
      i = end;
    } else if (c === "/" && css[i + 1] === "*") {
      const end = css.indexOf("*/", i + 2);
      if (end < 0) return -1;
      i = end + 1;
    } else if (c === "{") depth += 1;
    else if (c === "}" && --depth === 0) return i;
  }
  return -1;
}

/** A rule's declarations (split at `;` outside brackets and strings). */
function splitDeclarations(body: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote = "";
  let from = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (quote) {
      if (c === "\\") i += 1;
      else if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth += 1;
    else if (c === ")") depth -= 1;
    else if (c === ";" && depth === 0) {
      out.push(body.slice(from, i).trim());
      from = i + 1;
    }
  }
  out.push(body.slice(from).trim());
  return out.filter(Boolean);
}

/** Selectors of the rules (top level or in @media) that run an endless animation. */
export function endlessAnimations(css: string): string[] {
  const out: string[] = [];
  for (const m of css.matchAll(/([^{};]+)\{([^{}]*)\}/g)) {
    const decls = m[2]!;
    if (!/animation(?:-iteration-count)?\s*:[^;]*\binfinite\b/i.test(decls) || /animation(?:-name)?\s*:\s*none\b/i.test(decls)) continue;
    const prelude = m[1]!.replace(/\/\*[\s\S]*?\*\//g, "").trim();
    if (!prelude || prelude.startsWith("@") || /^(?:from|to|\d+(?:\.\d+)?%)(?:\s*,|$)/.test(prelude)) continue;
    for (const sel of prelude.split(",")) if (sel.trim()) out.push(sel.trim());
  }
  return out;
}

const LIVE = "data-asr-live";
/**
 * Holds endless animations still until the page has loaded and the browser is idle (or the first scroll, tap or key),
 * then lets them run: a style rule pausing them while <html> has no `data-asr-live`, and the script that adds it.
 */
function laterAnimations(selectors: string[]): string {
  const paused = [...new Set(selectors)]
    .map((sel) => (/^html\b/i.test(sel) ? sel.replace(/^html/i, `html:not([${LIVE}])`) : /^:root\b/.test(sel) ? sel.replace(/^:root/, `:root:not([${LIVE}])`) : `html:not([${LIVE}]) ${sel}`))
    .join(",");
  const script = `(function(w,d){var on=0;function go(){if(on)return;on=1;d.documentElement.setAttribute("${LIVE}","")}function idle(){if(w.requestIdleCallback)w.requestIdleCallback(go,{timeout:2000});else setTimeout(go,200)}if(d.readyState==="complete")setTimeout(idle,1500);else w.addEventListener("load",function(){setTimeout(idle,1500)});["scroll","pointerdown","keydown","touchstart"].forEach(function(e){w.addEventListener(e,go,{once:true,passive:true})})})(window,document)`;
  return `<style>${paused}{animation-play-state:paused!important}</style><script>${script}</script>`;
}

const CV_STYLE = "<style>[data-asr-cv]{content-visibility:auto;contain-intrinsic-size:auto 900px}</style>";

/**
 * Long pages (three or more top-level sections): every top-level <section> after the first, and the <footer>, get
 * `data-asr-cv` (content-visibility: auto). Skipped: a section holding a fixed-position element (it would be fixed to
 * the section instead of the screen), one the page marked `data-asr-cv="off"`, and pages that use content-visibility
 * themselves.
 */
function contentVisibility(html: string): string {
  if (/content-visibility/i.test(html)) return html;
  const body = /<body\b[^>]*>/i.exec(html);
  const from = body ? body.index + body[0].length : 0;
  const TAG = /<(\/?)(section|footer)\b[^>]*>/gi;
  TAG.lastIndex = from;
  const top: { tag: string; at: number; end: number; name: string }[] = [];
  const open: { at: number; tag: string; name: string }[] = [];
  for (let m = TAG.exec(html); m; m = TAG.exec(html)) {
    const name = m[2]!.toLowerCase();
    if (!m[1]) open.push({ at: m.index, tag: m[0], name });
    else {
      let i = open.length - 1;
      while (i >= 0 && open[i]!.name !== name) i--;
      if (i < 0) continue;
      const o = open[i]!;
      open.length = i;
      if (!open.length) top.push({ tag: o.tag, at: o.at, end: m.index + m[0].length, name });
    }
  }
  const sections = top.filter((t) => t.name === "section");
  if (sections.length < 3) return html;
  const fixed = fixedClasses(html);
  const picks = top.filter((t) => t !== sections[0] && t.at > sections[0]!.at && !/\sdata-asr-cv\s*=/i.test(t.tag) && !holdsFixed(html.slice(t.at, t.end), fixed));
  if (!picks.length) return html;
  let out = "";
  let at = 0;
  for (const p of picks) {
    out += html.slice(at, p.at) + p.tag.replace(/^<(section|footer)/i, "<$1 data-asr-cv");
    at = p.at + p.tag.length;
  }
  return addToHead(out + html.slice(at), CV_STYLE);
}

/** Class names the page's styles position as fixed. */
function fixedClasses(html: string): string[] {
  const names = new Set<string>();
  for (const block of html.matchAll(STYLE_BLOCK)) {
    for (const rule of block[1]!.matchAll(/([^{}]+)\{([^{}]*position\s*:\s*fixed[^{}]*)\}/gi)) for (const c of rule[1]!.matchAll(/\.([A-Za-z_][\w-]*)/g)) names.add(c[1]!);
  }
  return [...names];
}

function holdsFixed(part: string, classes: string[]): boolean {
  if (/position\s*:\s*fixed/i.test(part)) return true;
  if (!classes.length) return false;
  for (const m of part.matchAll(/\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)) {
    const list = (m[1] ?? m[2] ?? "").split(/\s+/);
    if (list.some((c) => classes.includes(c))) return true;
  }
  return false;
}

/**
 * The resized images and fonts a page shows in its first screen, as this site's own addresses (/api/thumb, /api/font):
 * its preloads, the copies of its high-priority images and of its background images. Warming asks for these after the
 * page, so the first visitor doesn't wait for a copy to be made (docs/FUNNELS.md "Speed").
 */
export function firstScreenAssets(html: string, limit = 16): string[] {
  const found = new Set<string>();
  const own = (u: string) => {
    const url = u.trim().replace(/&amp;/g, "&");
    if (/^\/api\/(?:thumb|font)\?|^\/_(?:img|font)\//.test(url)) found.add(url);
  };
  for (const m of html.matchAll(/<link\b[^>]*\brel=["']?preload["']?[^>]*>/gi)) own(/\shref=["']([^"']+)["']/i.exec(m[0])?.[1] ?? "");
  for (const m of html.matchAll(/<img\b[^>]*\bfetchpriority=["']?high[^>]*>/gi)) for (const part of (/\ssrcset=["']([^"']+)["']/i.exec(m[0])?.[1] ?? "").split(",")) own(part.trim().split(/\s+/)[0] ?? "");
  for (const m of html.matchAll(/image-set\(((?:url\([^)]*\)|[^;{}()])*)\)/g)) for (const u of m[1]!.matchAll(/url\(["']?([^"')]+)["']?\)/g)) own(u[1]!);
  return [...found].slice(0, limit);
}

function addToHead(html: string, tags: string) {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  return head ? html.slice(0, head.index + head[0].length) + tags + html.slice(head.index + head[0].length) : tags + html;
}
