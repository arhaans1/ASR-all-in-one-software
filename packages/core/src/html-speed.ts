/**
 * Small, safe speed fixes for published website (HTML) pages, done as they're served (docs/FUNNELS.md "Speed"). The
 * page's own HTML is never changed in the database, and the page looks the same once its fonts arrive:
 *
 * - Google Fonts stylesheets (`<link rel="stylesheet">` and `@import` in a `<style>`) stop blocking the first paint:
 *   they load as a preload that turns into a stylesheet, with `display=swap` so text shows in a fallback font meanwhile,
 *   and a `<noscript>` copy. The browser connects to Google's font servers early (preconnect).
 * - The first big image (the likely largest paint; logos, icons and small images are skipped) gets `fetchpriority="high"` unless the page set its own priority or
 *   lazy loading.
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

export function speedUpHtml(html: string): string {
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

  out = prioritizeFirstImage(out);
  return out.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => kept[Number(i)] ?? "");
}

/** fetchpriority="high" on the first image in <body> that's likely the largest paint. */
function prioritizeFirstImage(html: string): string {
  const body = /<body\b[^>]*>/i.exec(html);
  const start = body ? body.index + body[0].length : 0;
  if (/\sfetchpriority\s*=\s*["']?high/i.test(html.slice(start))) return html;
  const IMG = /<img\b[^>]*>/gi;
  IMG.lastIndex = start;
  for (let m = IMG.exec(html), seen = 0; m && seen < 3; m = IMG.exec(html), seen++) {
    const tag = m[0];
    if (attrValue(tag, "fetchpriority") !== null || (attrValue(tag, "loading") ?? "").toLowerCase() === "lazy") return html;
    const width = Number(attrValue(tag, "width") ?? "");
    const height = Number(attrValue(tag, "height") ?? "");
    // Small images (logos, icons) are skipped; the hero is usually right after them.
    const named = `${attrValue(tag, "class") ?? ""} ${attrValue(tag, "id") ?? ""} ${attrValue(tag, "alt") ?? ""}`;
    if ((width && width < 200) || (height && height < 120) || /^data:/i.test(attrValue(tag, "src") ?? "") || /logo|icon|avatar|badge/i.test(named)) continue;
    const at = m.index + 4;
    return html.slice(0, at) + ' fetchpriority="high"' + html.slice(at);
  }
  return html;
}

function addToHead(html: string, tags: string) {
  const head = /<head(?:\s[^>]*)?>/i.exec(html);
  return head ? html.slice(0, head.index + head[0].length) + tags + html.slice(head.index + head[0].length) : tags + html;
}
