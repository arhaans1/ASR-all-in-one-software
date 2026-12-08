import { LATIN_LETTERS, selfHostedFonts } from "@asr/core/html-fonts";

export const dynamic = "force-dynamic";

const GOOGLE_FAMILY_CSS = /^https:\/\/fonts\.googleapis\.com\/css2\?family=[\w+:;@&=.%-]{1,300}$/;
/** Digits and common punctuation, as pages get (lib/html-fonts ALWAYS), plus every basic Latin letter. */
const BASE = ` 0123456789.,:;!?'"()[]-/%&+@#*$₹…–—‘’“”·•${LATIN_LETTERS}`;

/**
 * A Google Fonts stylesheet served from this site (docs/FUNNELS.md "Speed"): `?h=<fonts.googleapis.com/css2 address>`,
 * `&t=` the other characters it must show. The pop-up form's header (forms.js) loads its font here when the page
 * doesn't have it already: @font-face rules cut to basic Latin and those characters, files from /api/font, so the
 * page needs no connection to Google. If Google can't be reached it imports Google's own stylesheet instead.
 * `&as=1`: the family is renamed "<family> asr", for a page that has the family only in other styles (forms.js), so the
 * page's own text never switches to this copy.
 */
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  const href = query.get("h") ?? "";
  if (!GOOGLE_FAMILY_CSS.test(href) || /[?&]text=/.test(href)) return new Response("Not found", { status: 404, headers: { "cache-control": "public, s-maxage=3600" } });
  const extra = [...(query.get("t") ?? "").slice(0, 200)].filter((ch) => ch > "~" && ch.codePointAt(0)! < 0x1f000);
  const text = [...new Set([...BASE, ...extra])].sort((a, b) => a.codePointAt(0)! - b.codePointAt(0)!).join("");
  const fonts = await selfHostedFonts([href], text);
  const headers = { "content-type": "text/css; charset=utf-8", "x-content-type-options": "nosniff" };
  if (!fonts) return new Response(`@import url("${href.replace(/[^\w+:;@&=.%/?-]/g, "")}&display=swap");`, { headers: { ...headers, "cache-control": "public, max-age=60, s-maxage=60" } });
  // Google's kits change rarely; the files themselves are kept for good (/api/font).
  const css = query.get("as") === "1" ? fonts.css.replace(/font-family:\s*'([^']{1,80})'/g, "font-family: '$1 asr'") : fonts.css;
  return new Response(css, { headers: { ...headers, "cache-control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400" } });
}
