/**
 * Small, safe speed fixes for published website (HTML) pages, done as they're served (docs/FUNNELS.md "Speed"). The
 * page's own HTML is never changed in the database, and the page looks the same once its fonts arrive:
 *
 * - Google Fonts stylesheets (`<link rel="stylesheet">` and `@import` in a `<style>`) stop blocking the first paint:
 *   they load as a preload that turns into a stylesheet, with `display=swap` so text shows in a fallback font meanwhile,
 *   and a `<noscript>` copy. The browser connects to Google's font servers early (preconnect).
 * - The first big image (the likely largest paint; logos, icons and small images are skipped) gets `fetchpriority="high"`
 *   unless the page set its own priority or lazy loading. Images after it load lazily (unless the page says otherwise).
 * - Images from this project's public storage get a `srcset` of resized WebP copies (/api/thumb), so a phone downloads a
 *   phone-sized image. The original stays as `src`. Not the hero (its copy would be made on the first visit, delaying the
 *   largest paint), logos, icons or small images.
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

/** `storage`: the public storage address images are resized from (`<supabase>/storage/v1/object/public/`). */
export function speedUpHtml(html: string, options: { storage?: string } = {}): string {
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

  out = images(out, options.storage);
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)] ?? "");
}

const PAGE_WIDTHS = [640, 960, 1280, 1920];
const RESIZABLE = /^(?:media|branding)\/[^?#"'<>\s]+\.(?:jpe?g|png|webp|avif)$/i;

/**
 * Images in <body>: fetchpriority="high" on the likely largest paint, lazy loading after it, resized copies for storage
 * images.
 */
function images(html: string, storage?: string): string {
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
  for (let m = IMG.exec(html); m; m = IMG.exec(html)) {
    let tag = m[0];
    const loading = (attrValue(tag, "loading") ?? "").toLowerCase();
    const prio = attrValue(tag, "fetchpriority");
    if (!decided && seen < 3) {
      if (loading === "lazy" || prio !== null) decided = true;
      else if (heroCandidate(tag)) {
        tag = tag.replace(/^<img/i, '<img fetchpriority="high"');
        decided = true;
        past = true;
        // The hero keeps its own file: a resized copy made on the first visit would delay the largest paint.
        out += html.slice(at, m.index) + tag;
        at = m.index + m[0].length;
        seen += 1;
        continue;
      }
    } else if (!decided) decided = true;
    if ((past || (ownPriority && prio === null && seen > 0) || seen >= 3) && !loading && prio === null) tag = tag.replace(/^<img/i, '<img loading="lazy" decoding="async"');
    if (prio !== null && /high/i.test(prio)) past = true;
    else if (heroCandidate(tag)) tag = withSrcset(tag, storage);
    out += html.slice(at, m.index) + tag;
    at = m.index + m[0].length;
    seen += 1;
  }
  return out + html.slice(at);
}

function heroCandidate(tag: string): boolean {
  const width = Number(attrValue(tag, "width") ?? "");
  const height = Number(attrValue(tag, "height") ?? "");
  const named = `${attrValue(tag, "class") ?? ""} ${attrValue(tag, "id") ?? ""} ${attrValue(tag, "alt") ?? ""}`;
  return !((width && width < 200) || (height && height < 120) || /^data:/i.test(attrValue(tag, "src") ?? "") || /logo|icon|avatar|badge/i.test(named));
}

/** A srcset of resized copies for an image in this project's public storage (none if the page set its own). */
function withSrcset(tag: string, storage?: string): string {
  if (!storage || attrValue(tag, "srcset") !== null) return tag;
  const src = (attrValue(tag, "src") ?? "").replace(/&amp;/g, "&");
  if (!src.startsWith(storage) || !RESIZABLE.test(src.slice(storage.length))) return tag;
  const width = Number(attrValue(tag, "width") ?? "");
  const enc = encodeURIComponent(src);
  const set = PAGE_WIDTHS.map((w) => `/api/thumb?w=${w}&amp;src=${enc} ${w}w`).join(", ");
  const sizes = width > 0 ? `(max-width: ${width}px) 100vw, ${width}px` : "100vw";
  return tag.replace(/^<img/i, `<img srcset="${set}" sizes="${sizes}"`);
}

function addToHead(html: string, tags: string) {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  return head ? html.slice(0, head.index + head[0].length) + tags + html.slice(head.index + head[0].length) : tags + html;
}
