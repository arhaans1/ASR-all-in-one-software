import sanitizeHtml from "sanitize-html";
import { isHtmlPage, toTreeContent, type PageContent, type StoredSection } from "./page-schema";
import type { PageNode } from "./page-tree/types";
import { blocksOf, isVslGated, isVslGateMarker, sectionFromNode, vslGateMarker, walkTree } from "./page-tree/walk";

/**
 * "Hide until video unlocks" and the locked video's own button (docs/FUNNELS.md "Hide until the video unlocks", "Your own
 * Book button"). While the video is still locked for a visitor, nothing of a gated part, the player's own button HTML or
 * its booking link reaches the browser: the server draws the page from withheldVslContent, where each gated part is only
 * an empty marker (its id and type, for its place on the page). Once app.vsl_watch says the button is unlocked,
 * /api/vsl/watch sends the parts (vslGatedNodes of the published page) and the page draws them in place. A visitor who
 * had already unlocked it (the watch-progress row) gets the whole page straight away.
 */

export { isVslGated, isVslGateMarker, vslGateMarker };

/** The gated parts of a page, outermost first (a gated part inside another comes with it), in page order. */
export function vslGatedNodes(root: readonly PageNode[]): PageNode[] {
  const out: PageNode[] = [];
  const visit = (nodes: readonly PageNode[]) => {
    for (const n of nodes) {
      if (isVslGated(n)) out.push(n);
      else if (n.children?.length) visit(n.children);
    }
  };
  visit(root);
  return out;
}

/** Whether a page has parts hidden until its video unlocks. */
export function hasVslGated(content: Pick<PageContent, "root" | "sections" | "html">): boolean {
  if (isHtmlPage(content)) return false;
  if (content.root) {
    let found = false;
    walkTree(content.root, (n) => (isVslGated(n) ? ((found = true), false) : undefined));
    return found;
  }
  return content.sections.some((s) => isVslGated(s));
}

/** The player's booking link and own button HTML, left out of the locked page. */
function withoutPlayerSecrets(props: Record<string, unknown>): Record<string, unknown> {
  const { unlockButtonHtml: _html, ...rest } = props;
  return { ...rest, ctaHref: "" };
}

/**
 * The page as a visitor sees it while the video is locked (or without access): every gated part replaced by its marker,
 * and the locked video's booking link and own button HTML left out. Website (HTML) pages are returned as they are.
 */
export function withheldVslContent(content: PageContent): PageContent {
  if (isHtmlPage(content)) return content;
  const tree = toTreeContent(content);
  const strip = (nodes: readonly PageNode[]): PageNode[] =>
    nodes.map((n) => {
      if (isVslGated(n)) return vslGateMarker(n);
      if (n.type === "vsl_watch") return { ...n, props: withoutPlayerSecrets(n.props), ...(n.responsive ? { responsive: stripResponsive(n.responsive) } : {}) };
      return n.children ? { ...n, children: strip(n.children) } : n;
    });
  const root = strip(tree.root);
  const sections: StoredSection[] = blocksOf(root)
    .filter((n) => !isVslGated(n))
    .map(sectionFromNode);
  return { ...tree, root, sections };
}

const stripResponsive = (r: NonNullable<PageNode["responsive"]>) => {
  const out: NonNullable<PageNode["responsive"]> = {};
  for (const d of ["tablet", "mobile"] as const) {
    const v = r[d];
    if (!v) continue;
    const { ctaHref: _h, unlockButtonHtml: _b, ...rest } = v as Record<string, unknown>;
    if (Object.keys(rest).length) out[d] = rest;
  }
  return out;
};

/** A part list as a page of its own (its blocks as sections), to load the forms and calendars it shows. */
export function vslGatedContent(content: PageContent, nodes: PageNode[]): PageContent {
  return { theme: content.theme, seo: content.seo, version: 2, root: nodes, sections: blocksOf(nodes).map(sectionFromNode) };
}

// ── The locked video's own button ────────────────────────────────────────────────────────────

const HREF = /\{\s*href\s*\}/gi;
const attr = (v: string) => v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The player's own button HTML for one buyer (docs/FUNNELS.md "Your own Book button"), or null for the default button:
 * empty, no booking link, no {href} in it, or nothing left that links to it once cleaned. {href} becomes the buyer's
 * booking link (vslBookHref: the funnel's domain, their contact link). Cleaned like an email: no scripts, frames,
 * forms or on* handlers, no javascript: links, and every link opens in this tab (no target). Its <style> stays: it's
 * drawn in its own shadow root, so it can't reach the page.
 */
export function vslButtonHtml(raw: string | null | undefined, bookHref: string | null | undefined): string | null {
  if (!raw || !raw.trim() || !bookHref) return null;
  HREF.lastIndex = 0;
  if (!HREF.test(raw)) return null;
  const filled = raw.replace(HREF, attr(bookHref));
  let links = 0;
  const clean = sanitizeHtml(filled, {
    allowedTags: [
      ...sanitizeHtml.defaults.allowedTags.filter((t) => t !== "a"),
      "a", "button", "span", "div", "img", "style", "svg", "path", "g", "circle", "rect", "line", "polyline", "polygon", "ellipse", "defs", "linearGradient", "radialGradient", "stop", "title", "picture", "source",
    ],
    allowVulnerableTags: true,
    allowedAttributes: {
      "*": ["class", "style", "id", "title", "role", "aria-*", "data-*", "dir", "lang"],
      a: ["href", "rel"],
      button: ["type"],
      img: ["src", "srcset", "alt", "width", "height", "loading", "decoding"],
      source: ["srcset", "media", "type"],
      svg: ["viewBox", "viewbox", "width", "height", "fill", "stroke", "stroke-width", "xmlns", "preserveAspectRatio"],
      path: ["d", "fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "fill-rule", "clip-rule", "transform"],
      g: ["fill", "stroke", "transform"],
      circle: ["cx", "cy", "r", "fill", "stroke", "stroke-width"],
      rect: ["x", "y", "width", "height", "rx", "ry", "fill", "stroke", "stroke-width"],
      line: ["x1", "y1", "x2", "y2", "stroke", "stroke-width"],
      polyline: ["points", "fill", "stroke", "stroke-width"],
      polygon: ["points", "fill", "stroke", "stroke-width"],
      ellipse: ["cx", "cy", "rx", "ry", "fill", "stroke"],
      linearGradient: ["id", "x1", "y1", "x2", "y2", "gradientUnits"],
      radialGradient: ["id", "cx", "cy", "r", "gradientUnits"],
      stop: ["offset", "stop-color", "stop-opacity"],
    },
    allowedSchemes: ["https", "http", "mailto", "tel"],
    allowedSchemesByTag: { img: ["https", "data"], source: ["https"] },
    allowProtocolRelative: false,
    parser: { lowerCaseAttributeNames: false },
    transformTags: {
      // Links open in this tab; a <button data-href="{href}"> (the page opens it on click) counts as a link too.
      "*": (tagName, attribs) => {
        const { target: _t, ...rest } = attribs;
        if ((tagName === "a" && rest.href === bookHref) || rest["data-href"] === bookHref) links++;
        return { tagName, attribs: tagName === "a" ? rest : attribs };
      },
    },
    exclusiveFilter: (frame) => frame.tag === "style" && /<\/?\s*(script|iframe|object|embed)/i.test(frame.text),
  }).trim();
  return links > 0 && clean ? clean : null;
}

// ── Links in the gated parts ─────────────────────────────────────────────────────────────────

const isHrefKey = (k: string) => k === "href" || /Href$/.test(k);

/** Every link (`href` / `…Href` props, at any depth, per-device changes too) in some parts. */
export function nodeHrefs(nodes: readonly PageNode[]): string[] {
  const out = new Set<string>();
  const scan = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(scan);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) typeof x === "string" ? isHrefKey(k) && x.trim() && out.add(x) : scan(x);
  };
  walkTree(nodes, (n) => {
    scan(n.props);
    if (n.responsive) scan(n.responsive);
  });
  return [...out];
}

/** The same parts with their links changed by `map` (links it doesn't know stay as they are). */
export function mapNodeHrefs(nodes: readonly PageNode[], map: ReadonlyMap<string, string>): PageNode[] {
  const fix = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(fix);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, typeof x === "string" ? (isHrefKey(k) ? (map.get(x) ?? x) : x) : fix(x)]));
    return v;
  };
  const visit = (n: PageNode): PageNode => ({
    ...n,
    props: fix(n.props) as PageNode["props"],
    ...(n.responsive ? { responsive: fix(n.responsive) as PageNode["responsive"] } : {}),
    ...(n.children ? { children: n.children.map(visit) } : {}),
  });
  return nodes.map(visit);
}

/** The page with its gated parts' links changed by `map` (the buyer's booking links: vslBookHref). */
export function mapGatedHrefs(content: PageContent, map: ReadonlyMap<string, string>): PageContent {
  if (isHtmlPage(content) || !map.size) return content;
  const tree = toTreeContent(content);
  const visit = (nodes: readonly PageNode[]): PageNode[] => nodes.map((n) => (isVslGated(n) ? mapNodeHrefs([n], map)[0]! : n.children ? { ...n, children: visit(n.children) } : n));
  const root = visit(tree.root);
  return { ...tree, root, sections: blocksOf(root).map(sectionFromNode) };
}
