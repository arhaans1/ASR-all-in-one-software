import { COPY_PATH, VARIANT_PREFIX } from "./image-variants-shared";

/**
 * The main image of a published page inside the page itself (docs/FUNNELS.md "Speed"). When the stored copy a phone
 * would load for the page's main (high-priority) image is small, the server puts that copy in the HTML as a `data:`
 * address, so a phone paints it with the page instead of asking for it once the HTML has arrived: one round trip less
 * for the largest paint on a slow mobile network. Screens that need a bigger copy still load (and preload) it.
 *
 * Two steps, so the server only fetches the copy it will embed: `heroToEmbed` finds the image and the copy, and
 * `embedHero` puts the copy's bytes in the page. Pages without such an image, or whose copy is larger than
 * HERO_EMBED_MAX_BYTES, stay exactly as they were.
 */
export const HERO_EMBED_MAX_BYTES = 20 * 1024;
/** The phone the copy is picked for: 412 px wide (most Android phones, and Lighthouse's phone) at a 2x screen. */
const PHONE_WIDTH = 412;
const PHONE_DENSITY = 2;
/** The widest screen a preload for bigger copies is worked out for. */
const WIDEST = 3840;

export type HeroToEmbed = {
  /** The copy's media path (`<account>/<folder>/<file>.w<width>.webp`). */
  path: string;
  width: number;
  /** The image tag as it is in the page, and where. */
  tag: string;
  index: number;
};

type Candidate = { url: string; width: number; text: string };
type SizeRule = { max: number | null; value: number; unit: "px" | "vw" };

const NOSCRIPT = /<noscript\b[\s\S]*?<\/noscript>/gi;
const IMG = /<img\b[^>]*>/gi;

const attrMatch = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag);
const attrValue = (tag: string, name: string) => {
  const m = attrMatch(tag, name);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
};
const unescape = (v: string) => v.replace(/&quot;/g, '"').replace(/&amp;/g, "&");
const escape = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

/** A srcset's candidates, when all of them are `<url> <width>w` (null for anything else, such as density sets). */
function candidates(srcset: string): Candidate[] | null {
  const out: Candidate[] = [];
  for (const raw of srcset.split(",")) {
    const text = raw.trim();
    const m = /^(\S+)\s+(\d{1,5})w$/.exec(text);
    if (!m) return null;
    out.push({ url: m[1]!, width: Number(m[2]), text });
  }
  return out.length ? out.sort((a, b) => a.width - b.width) : null;
}

/** A `sizes` attribute as rules (only `(max-width: Npx) <length>` and a last `<length>`, in px or vw), or null. */
function sizeRules(sizes: string | null): SizeRule[] | null {
  if (sizes === null || !sizes.trim()) return [{ max: null, value: 100, unit: "vw" }];
  const rules: SizeRule[] = [];
  for (const part of sizes.split(",")) {
    const m = /^(?:\(\s*max-width\s*:\s*(\d+(?:\.\d+)?)px\s*\)\s+)?(\d+(?:\.\d+)?)(px|vw)$/i.exec(part.trim());
    if (!m) return null;
    rules.push({ max: m[1] === undefined ? null : Number(m[1]), value: Number(m[2]), unit: m[3]!.toLowerCase() as "px" | "vw" });
  }
  return rules;
}

/** The image's width on a screen this wide, by its `sizes` (as the browser works it out), or null. */
function slotAt(rules: SizeRule[], viewport: number): number | null {
  for (const r of rules) {
    if (r.max !== null && viewport > r.max) continue;
    return r.unit === "vw" ? (viewport * r.value) / 100 : r.value;
  }
  return null;
}

/**
 * The page's main image and the stored copy a phone would load for it, or null. The main image is the first image
 * after <body> with `fetchpriority="high"` and a width-based srcset (the logo's 1x / 2x set is skipped). Only stored
 * copies (`/_img/media/…`) are embedded; anything else leaves the page as it is.
 */
export function heroToEmbed(html: string): HeroToEmbed | null {
  // <noscript> blocks are skipped (blanked out at the same positions, so indexes still match the page).
  const masked = html.replace(NOSCRIPT, (m) => " ".repeat(m.length));
  const body = /<body\b[^>]*>/i.exec(masked);
  IMG.lastIndex = body ? body.index + body[0].length : 0;
  for (let m = IMG.exec(masked); m; m = IMG.exec(masked)) {
    const tag = m[0];
    if (!/^high$/i.test(attrValue(tag, "fetchpriority") ?? "")) continue;
    const srcset = attrValue(tag, "srcset");
    const list = srcset ? candidates(unescape(srcset)) : null;
    if (!list) continue;
    const rules = sizeRules(attrValue(tag, "sizes"));
    const slot = rules ? slotAt(rules, PHONE_WIDTH) : null;
    if (!slot) return null;
    const need = slot * PHONE_DENSITY;
    const pick = list.find((c) => c.width >= need) ?? list[list.length - 1]!;
    if (!pick.url.startsWith(VARIANT_PREFIX)) return null;
    let path: string;
    try {
      path = decodeURIComponent(pick.url.slice(VARIANT_PREFIX.length));
    } catch {
      return null;
    }
    const w = /\.w(\d{2,4})\.webp$/.exec(path);
    if (!COPY_PATH.test(path) || Number(w?.[1]) !== pick.width) return null;
    return { path, width: pick.width, tag, index: m.index };
  }
  return null;
}

/**
 * The page with the copy's bytes (`data`: a `data:image/webp;base64,…` address) in place of the copy in its main
 * image's srcset. Smaller copies are dropped (the embedded one costs nothing more), bigger ones stay for screens that
 * need them. The image's preload (website pages) then asks only for those bigger copies, and only on screens wide
 * enough to need one; with none left it goes.
 */
export function embedHero(html: string, hero: HeroToEmbed, data: string): string {
  if (!/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(data)) return html;
  if (html.slice(hero.index, hero.index + hero.tag.length) !== hero.tag) return html;
  const set = attrMatch(hero.tag, "srcset");
  const original = set ? unescape(set[1] ?? set[2] ?? set[3] ?? "") : "";
  const list = candidates(original);
  if (!set || !list) return html;
  const bigger = list.filter((c) => c.width > hero.width);
  const srcset = [`${data} ${hero.width}w`, ...bigger.map((c) => c.text)].join(", ");
  const tag = hero.tag.replace(set[0], () => ` srcset="${escape(srcset)}"`);
  let out = html.slice(0, hero.index) + tag + html.slice(hero.index + hero.tag.length);

  // The preload html-speed added for this image (the same srcset): bigger copies only, on screens that need them.
  const sizes = attrValue(hero.tag, "sizes");
  out = out.replace(/<link\b[^>]*\brel=["']?preload["']?[^>]*>/gi, (link) => {
    const linkSet = attrValue(link, "imagesrcset");
    if (linkSet === null || unescape(linkSet) !== original) return link;
    const from = widestNeedingBigger(sizes, hero.width);
    if (!bigger.length || from === null) return "";
    return `<link rel="preload" as="image" imagesrcset="${escape(bigger.map((c) => c.text).join(", "))}"${sizes ? ` imagesizes="${escape(sizes)}"` : ""} media="(min-width: ${from}px)" fetchpriority="high">`;
  });
  return out;
}

/**
 * The narrowest screen on which the image is shown wider than the embedded copy (so every screen from there on loads
 * a bigger copy, whatever its pixel density), or null when no screen up to 3840 px is.
 */
function widestNeedingBigger(sizes: string | null, width: number): number | null {
  const rules = sizeRules(sizes);
  if (!rules) return null;
  for (let v = Math.max(1, Math.floor(width) + 1); v <= WIDEST; v++) {
    const slot = slotAt(rules, v);
    if (slot !== null && slot > width) return v;
  }
  return null;
}
