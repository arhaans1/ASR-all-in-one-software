// The page tree's CSS (docs/FUNNELS.md "Page builder"): one small style sheet per page from the nodes' style props,
// with tablet and phone changes in media queries (tablet ≤ 1023 px, phone ≤ 767 px) and per-device hiding. Nodes are
// addressed by a class, `n-<id>`, so published HTML carries no editor attributes. Values come from the schema's strict
// patterns (colours, numbers, https links), and are checked again here, so nothing else can reach the CSS. No zod.

import { videoFrameShadow } from "./video";
import { bookingLookRules } from "./booking-look";
import { safeNodeCss } from "./custom-css";
import { toggleTargets } from "./toggle";
import { ICON_MASK_BASE, iconMaskRule, treeSetIcons } from "./icon-mask";
import { HOVER_MEDIA, hoverRule, nodeHover } from "./hover";
import { animationKeyframes, animationRule, nodeAnimation, type Entrance, type Loop } from "./animation";
import { DEVICES, MAX_TABS, MOBILE_MAX, TABLET_MAX, type Device, type NodeStyle, type PageNode } from "./types";
import { bgVideo, isBlockType, nodeClass, resolveProps } from "./walk";

const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const color = (v: unknown): string | null => (typeof v !== "string" ? null : v === "brand" ? "var(--p)" : v === "transparent" ? "transparent" : HEX.test(v) ? v : null);
const num = (v: unknown, min: number, max: number): number | null => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? Math.round(v * 100) / 100 : null);
const url = (v: unknown): string | null => (typeof v === "string" && /^https:\/\/[^\s"'<>`()\\]+$/.test(v) ? v : null);
const size = (v: unknown): string | null => (typeof v === "string" && /^(auto|\d{1,4}(\.\d+)?(px|%|vw|vh|rem|em))$/.test(v) ? v : null);
const box = (v: unknown, min: number, max: number): string | null => {
  if (!Array.isArray(v) || v.length !== 4) return null;
  const n = v.map((x) => num(x, min, max));
  return n.every((x) => x !== null) ? n.map((x) => `${x}px`).join(" ") : null;
};
const SHADOWS: Record<string, string> = {
  none: "none",
  sm: "0 1px 2px rgba(0,0,0,.08)",
  md: "0 4px 12px rgba(0,0,0,.1)",
  lg: "0 12px 28px rgba(0,0,0,.14)",
  xl: "0 24px 56px rgba(0,0,0,.2)",
};
const TEXT_SHADOWS: Record<string, string> = {
  none: "none",
  soft: "0 1px 3px rgba(0,0,0,.3)",
  strong: "0 2px 8px rgba(0,0,0,.6)",
  glow: "0 0 14px color-mix(in srgb,var(--p) 70%,transparent)",
};
const FONT = /^[A-Za-z0-9 ]{1,40}$/;

type Decls = Record<string, string>;
/** Rules for one device: selector suffix ("" is the node itself) → declarations. */
type Rules = Record<string, Decls>;

function add(rules: Rules, sel: string, prop: string, value: string | null | undefined) {
  if (value === null || value === undefined) return;
  (rules[sel] ??= {})[prop] = value;
}

/** Text, background, spacing, border and size declarations of a style. */
function styleDecls(rules: Rules, s: NodeStyle | undefined, sel: { outer: string; inner: string; text: string }) {
  if (!s) return;
  add(rules, sel.text, "color", color(s.color));
  add(rules, sel.text, "font-family", typeof s.fontFamily === "string" && FONT.test(s.fontFamily) ? `"${s.fontFamily}", var(--page-font, inherit)` : null);
  add(rules, sel.text, "font-size", num(s.fontSize, 6, 200) !== null ? `${num(s.fontSize, 6, 200)}px` : null);
  add(rules, sel.text, "font-weight", num(s.fontWeight, 100, 900)?.toString());
  add(rules, sel.text, "line-height", num(s.lineHeight, 0.6, 4)?.toString());
  add(rules, sel.text, "letter-spacing", num(s.letterSpacing, -10, 40) !== null ? `${num(s.letterSpacing, -10, 40)}px` : null);
  add(rules, sel.outer, "text-align", s.textAlign && /^(left|center|right|justify)$/.test(s.textAlign) ? s.textAlign : null);
  add(rules, sel.text, "text-transform", s.textTransform && /^(none|uppercase|lowercase|capitalize)$/.test(s.textTransform) ? s.textTransform : null);
  add(rules, sel.text, "font-style", s.fontStyle === "italic" || s.fontStyle === "normal" ? s.fontStyle : null);
  add(rules, sel.text, "text-shadow", s.textShadow ? (TEXT_SHADOWS[s.textShadow] ?? null) : null);
  const bg = color(s.background);
  add(rules, sel.inner, "background-color", bg);
  const layers: string[] = [];
  const overlay = color(s.overlay);
  if (overlay) layers.push(`linear-gradient(${overlay},${overlay})`);
  if (s.gradient && color(s.gradient.from) && color(s.gradient.to)) layers.push(`linear-gradient(${num(s.gradient.angle, 0, 360) ?? 180}deg,${color(s.gradient.from)},${color(s.gradient.to)})`);
  const image = url(s.backgroundImage);
  if (image) layers.push(`url("${image}")`);
  if (layers.length) {
    add(rules, sel.inner, "background-image", layers.join(","));
    if (image) {
      add(rules, sel.inner, "background-size", s.backgroundSize && /^(cover|contain|auto)$/.test(s.backgroundSize) ? s.backgroundSize : "cover");
      add(rules, sel.inner, "background-position", s.backgroundPosition && /^(center|top|bottom|left|right)$/.test(s.backgroundPosition) ? s.backgroundPosition : "center");
      add(rules, sel.inner, "background-repeat", "no-repeat");
      // Fixed (parallax) background; touch screens scroll it normally (iOS draws fixed backgrounds hugely zoomed).
      if (s.backgroundFixed === true) add(rules, sel.inner, "background-attachment", "var(--asr-bga,fixed)");
    }
  }
  add(rules, sel.inner, "padding", box(s.padding, 0, 600));
  add(rules, sel.outer, "margin", box(s.margin, -600, 600));
  if (num(s.borderWidth, 0, 40) !== null) {
    add(rules, sel.inner, "border-width", `${num(s.borderWidth, 0, 40)}px`);
    add(rules, sel.inner, "border-style", s.borderStyle && /^(solid|dashed|dotted|none)$/.test(s.borderStyle) ? s.borderStyle : "solid");
    add(rules, sel.inner, "border-color", color(s.borderColor) ?? "currentColor");
  } else if (s.borderStyle === "none") add(rules, sel.inner, "border-style", "none");
  add(rules, sel.inner, "border-radius", num(s.radius, 0, 999) !== null ? `${num(s.radius, 0, 999)}px` : null);
  add(rules, sel.inner, "box-shadow", s.shadow ? (SHADOWS[s.shadow] ?? null) : null);
  add(rules, sel.inner, "width", size(s.width));
  add(rules, sel.inner, "max-width", num(s.maxWidth, 0, 4000) !== null ? `${num(s.maxWidth, 0, 4000)}px` : null);
  add(rules, sel.inner, "min-height", num(s.minHeight, 0, 3000) !== null ? `${num(s.minHeight, 0, 3000)}px` : null);
  add(rules, sel.inner, "gap", num(s.gap, 0, 400) !== null ? `${num(s.gap, 0, 400)}px` : null);
  add(rules, sel.outer, "opacity", num(s.opacity, 0, 1)?.toString());
  // The rotate property, not transform, so entrance animations (which move with transform) don't undo it.
  add(rules, sel.outer, "rotate", num(s.rotate, -180, 180) !== null ? `${num(s.rotate, -180, 180)}deg` : null);
  // Skew has no property of its own: it's a transform, kept in --asr-tf so animations add it to theirs (animation.ts).
  const sx = num(s.skewX, -45, 45);
  const sy = num(s.skewY, -45, 45);
  if (sx !== null || sy !== null) {
    add(rules, sel.outer, "--asr-tf", `skew(${sx ?? 0}deg,${sy ?? 0}deg)`);
    add(rules, sel.outer, "transform", "var(--asr-tf)");
  }
}

const ALIGN: Record<string, string> = { top: "flex-start", center: "center", bottom: "flex-end", stretch: "stretch" };

/** The rules one node needs on one device. `parent` is its parent as that device shows it (rows size their columns). */
function nodeRules(node: PageNode, device: Device, parent: { node: PageNode; props: Record<string, unknown> } | null): Rules {
  const rules: Rules = {};
  const p = resolveProps(node, device) as Record<string, unknown> & { style?: NodeStyle };
  const self = { outer: "", inner: "", text: "" };
  // A background video's overlay goes over the video (docs/FUNNELS.md "Background video").
  if ((node.type === "section" || node.type === "row" || node.type === "column") && bgVideo(node.props.backgroundVideo)) {
    add(rules, ">.asr-bgv::after", "background-color", color(p.style?.overlay) ?? null);
  }
  switch (node.type) {
    case "section": {
      styleDecls(rules, p.style, self);
      if (p.layout !== "full") add(rules, ">.asr-sec-in", "max-width", `${num(p.contentWidth, 320, 2400) ?? 1152}px`);
      break;
    }
    case "row": {
      styleDecls(rules, p.style, self);
      add(rules, "", "align-items", ALIGN[String(p.verticalAlign ?? "stretch")] ?? "stretch");
      const stackOn = p.stackOn ?? "mobile";
      const stacked = stackOn !== "never" && (device === "mobile" || (device === "tablet" && stackOn === "tablet"));
      add(rules, "", "flex-direction", stacked ? (p.reverseOnStack ? "column-reverse" : "column") : "row");
      break;
    }
    case "column": {
      styleDecls(rules, p.style, self);
      add(rules, "", "justify-content", ALIGN[String(p.verticalAlign ?? "top")] ?? "flex-start");
      const row = parent?.node.type === "row" ? parent : null;
      if (row) {
        const stackOn = row.props.stackOn ?? "mobile";
        const stacked = stackOn !== "never" && (device === "mobile" || (device === "tablet" && stackOn === "tablet"));
        if (stacked) add(rules, "", "flex", "0 0 auto");
        else {
          // Columns grow in proportion to their width; unset ones share what's left equally.
          const cols = (row.node.children ?? []).filter((c) => c.type === "column");
          const widths = cols.map((c) => num(resolveProps(c, device).width, 5, 100));
          const set = widths.reduce<number>((a, w) => a + (w ?? 0), 0);
          const unset = widths.filter((w) => w === null).length;
          const share = unset ? Math.max(5, (100 - set) / unset) : 0;
          const mine = num(p.width, 5, 100) ?? share;
          add(rules, "", "flex", `${Math.round(mine * 100) / 100} 1 0%`);
        }
      }
      break;
    }
    case "tab_group": {
      styleDecls(rules, p.style, self);
      const align = String(p.align ?? "left");
      if (align === "center" || align === "right") add(rules, ">.asr-tabs-bar", "justify-content", align === "center" ? "center" : "flex-end");
      if (align === "stretch") add(rules, ">.asr-tabs-bar>.asr-tab-l", "flex", "1 1 0%");
      break;
    }
    case "heading":
      styleDecls(rules, p.style, { outer: "", inner: "", text: " .asr-h" });
      break;
    case "video_embed": {
      styleDecls(rules, p.style, { outer: "", inner: " .asr-vid-in", text: "" });
      const frame = videoFrameShadow(p);
      if (frame) add(rules, " .asr-vid-in", "box-shadow", [frame, rules[" .asr-vid-in"]?.["box-shadow"]].filter((v) => v && v !== "none").join(","));
      break;
    }
    case "button":
      styleDecls(rules, p.style, { outer: "", inner: ">.asr-btn", text: ">.asr-btn" });
      if (p.fullWidth) add(rules, ">.asr-btn", "width", "100%");
      break;
    case "picture": {
      styleDecls(rules, p.style, { outer: "", inner: " img", text: " figcaption" });
      const align = p.style?.textAlign;
      if (align === "center") add(rules, " img", "margin-inline", "auto");
      else if (align === "right") add(rules, " img", "margin-inline", "auto 0");
      else if (align === "left") add(rules, " img", "margin-inline", "0 auto");
      break;
    }
    case "icon": {
      styleDecls(rules, p.style, { outer: "", inner: " .asr-ico", text: " .asr-ico" });
      const s = num(p.size, 8, 400);
      if (s !== null) {
        add(rules, " svg", "width", `${s}px`);
        add(rules, " svg", "height", `${s}px`);
      }
      break;
    }
    case "spacer": {
      styleDecls(rules, p.style, self);
      add(rules, "", "height", `${num(p.height, 0, 1000) ?? 40}px`);
      break;
    }
    case "list":
      styleDecls(rules, p.style, self);
      add(rules, " .asr-mk", "color", color(p.markerColor) ?? null);
      break;
    case "booking":
      // The booking calendar block's look (docs/FUNNELS.md "Booking calendar look").
      for (const [sel, decls] of Object.entries(bookingLookRules(p.look))) for (const [k, v] of Object.entries(decls)) add(rules, sel, k, v);
      break;
    default:
      if (!isBlockType(node.type)) styleDecls(rules, p.style, self);
  }
  return rules;
}

const MEDIA: Record<Device, string | null> = { desktop: null, tablet: `@media (max-width:${TABLET_MAX}px)`, mobile: `@media (max-width:${MOBILE_MAX}px)` };
const ONLY: Record<Device, string> = {
  desktop: `@media (min-width:${TABLET_MAX + 1}px)`,
  tablet: `@media (min-width:${MOBILE_MAX + 1}px) and (max-width:${TABLET_MAX}px)`,
  mobile: `@media (max-width:${MOBILE_MAX}px)`,
};

/** Tabs without script: radio n shows panel n (the bar is the group's first div) and marks label n. */
const TABS_CSS = (() => {
  const g = ".asr-tabs>.asr-tab-r";
  let out =
    ".asr-tabs{position:relative;display:flex;flex-direction:column;min-width:0}" +
    `${g}{position:absolute;opacity:0;width:1px;height:1px;margin:0;pointer-events:none}` +
    ".asr-tabs-bar{display:flex;flex-wrap:wrap;align-items:flex-end}" +
    ".asr-tab-l{cursor:pointer;font-weight:600;text-align:center;opacity:.7;transition:color .15s,background-color .15s,opacity .15s}.asr-tab-l:hover{opacity:1}" +
    ".asr-tabs-underline{--tab-c:var(--p-text);--tab-bg:transparent;--tab-b:var(--p)}" +
    ".asr-tabs-underline>.asr-tabs-bar{gap:24px;border-bottom:1px solid color-mix(in srgb,currentColor 15%,transparent)}" +
    ".asr-tabs-underline>.asr-tabs-bar>.asr-tab-l{padding:10px 2px;margin-bottom:-1px;border-bottom:2px solid transparent}" +
    ".asr-tabs-pills{--tab-c:var(--on-p);--tab-bg:var(--p);--tab-b:transparent}" +
    ".asr-tabs-pills>.asr-tabs-bar{gap:8px}" +
    ".asr-tabs-pills>.asr-tabs-bar>.asr-tab-l{padding:8px 18px;border-radius:var(--btn-r,9999px);background-color:color-mix(in srgb,currentColor 7%,transparent)}" +
    ".asr-tabs>.asr-tab{display:none;flex-direction:column;gap:16px;min-width:0}" +
    ".asr-tabs:not(:has(>.asr-tab-r:checked))>.asr-tab:nth-of-type(2){display:flex}" +
    ".asr-tabs:not(:has(>.asr-tab-r:checked))>.asr-tabs-bar>.asr-tab-l:first-child{opacity:1;color:var(--tab-c);background-color:var(--tab-bg);border-color:var(--tab-b)}";
  for (let i = 1; i <= MAX_TABS; i++) {
    out +=
      `${g}:nth-of-type(${i}):checked~.asr-tab:nth-of-type(${i + 1}){display:flex}` +
      `${g}:nth-of-type(${i}):checked~.asr-tabs-bar>.asr-tab-l:nth-of-type(${i}){opacity:1;color:var(--tab-c);background-color:var(--tab-bg);border-color:var(--tab-b)}` +
      `${g}:nth-of-type(${i}):focus-visible~.asr-tabs-bar>.asr-tab-l:nth-of-type(${i}){outline:2px solid var(--p);outline-offset:2px}`;
  }
  return out;
})();

/**
 * Accordions: live pages use <details> (the browser opens and closes them; items of one group share a `name` when only
 * one may be open). The editor draws divs and marks the open ones with data-open.
 */
const ACCORDION_CSS =
  ".asr-acc{display:flex;flex-direction:column;min-width:0}" +
  ".asr-acc-s{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 0;cursor:pointer;font-weight:600;list-style:none}" +
  ".asr-acc-s::-webkit-details-marker{display:none}" +
  ".asr-acc-s::after{content:\"\";flex:none;width:8px;height:8px;margin:0 4px 4px 0;border-right:2px solid currentColor;border-bottom:2px solid currentColor;transform:rotate(45deg);transition:transform .15s;opacity:.6}" +
  "details.asr-acc-i[open]>.asr-acc-s::after,div.asr-acc-i[data-open]>.asr-acc-s::after{transform:rotate(-135deg);margin:4px 4px 0 0}" +
  ".asr-acc-b{display:flex;flex-direction:column;gap:16px;padding-bottom:16px;min-width:0}" +
  "div.asr-acc-i:not([data-open])>.asr-acc-b{display:none}" +
  ".asr-acc-lines>.asr-acc-i{border-bottom:1px solid color-mix(in srgb,currentColor 15%,transparent)}" +
  ".asr-acc-lines>.asr-acc-i:first-child{border-top:1px solid color-mix(in srgb,currentColor 15%,transparent)}" +
  ".asr-acc-boxed{gap:12px}" +
  ".asr-acc-boxed>.asr-acc-i{padding:0 20px;border:1px solid color-mix(in srgb,currentColor 12%,transparent);border-radius:var(--card-r,14px);background-color:color-mix(in srgb,currentColor 3%,transparent)}";

const css = (sel: string, decls: Decls) => `${sel}{${Object.entries(decls).map(([k, v]) => `${k}:${v}`).join(";")}}`;

export { nodeClass };

/**
 * The layout's base rules, in their own cascade layer: after Tailwind's, so they win over its utilities, and below the
 * nodes' own rules (unlayered), which "revert-layer" sends back to these.
 */
export const TREE_BASE_CSS =
  "@layer asr-tree{" +
  ".asr-sec{position:relative;width:100%}" +
  ".asr-sec-in{margin:0 auto;width:100%;padding-inline:20px;display:flex;flex-direction:column;gap:24px}" +
  ".asr-row{display:flex;gap:24px;width:100%}" +
  ".asr-col{display:flex;flex-direction:column;gap:16px;min-width:0}" +
  ".asr-el{min-width:0}" +
  ".asr-h{margin:0;font-weight:700;line-height:1.15;text-wrap:balance}" +
  ".asr-h1{font-size:clamp(34px,5.2vw,56px);line-height:1.05;font-weight:800}.asr-h2{font-size:clamp(28px,4vw,40px)}.asr-h3{font-size:clamp(20px,2.4vw,26px);font-weight:600}.asr-h4{font-size:20px;font-weight:600}.asr-h5{font-size:18px;font-weight:600}.asr-h6{font-size:16px;font-weight:600}" +
  ".asr-h a{color:inherit;text-decoration:none}" +
  ".asr-p{line-height:1.65}.asr-p p{margin:0 0 .8em}.asr-p p:last-child{margin-bottom:0}.asr-p a{text-decoration:underline}.asr-p ul{list-style:disc;padding-left:1.4em}.asr-p ol{list-style:decimal;padding-left:1.4em}" +
  ".asr-btn{display:inline-flex;flex-direction:column;align-items:center;justify-content:center;text-align:center;font-weight:600;line-height:1.2;transition:transform .15s}.asr-btn:hover{transform:translateY(-2px)}" +
  ".asr-btn-sm{padding:8px 16px;font-size:13px}.asr-btn-md{padding:12px 24px;font-size:15px}.asr-btn-lg{padding:16px 32px;font-size:17px}.asr-btn-xl{padding:20px 40px;font-size:19px}" +
  ".asr-btn-primary{background-color:var(--p);background-image:var(--btn-bg,none);color:var(--on-p);border-radius:var(--btn-r,9999px);box-shadow:0 10px 24px -10px var(--p)}" +
  ".asr-btn-outline{border:2px solid currentColor;color:var(--p-text);border-radius:var(--btn-r,9999px)}" +
  ".asr-btn-ghost{box-shadow:inset 0 0 0 1px color-mix(in srgb,currentColor 25%,transparent);border-radius:var(--btn-r,9999px)}" +
  ".asr-btn-link{padding:0;color:var(--p-text);text-decoration:underline;text-underline-offset:3px}" +
  ".asr-btn small{font-size:.75em;font-weight:500;opacity:.85}.asr-btn svg{width:1.1em;height:1.1em}" +
  ".asr-vid-in{position:relative;width:100%;overflow:hidden;border-radius:16px;background:#000}.asr-vid-in iframe,.asr-vid-in video{position:absolute;inset:0;width:100%;height:100%;border:0}" +
  ".asr-vid-p{position:absolute;inset:0;border-radius:inherit;overflow:hidden;background:#000}" +
  ".asr-vid-pin{position:fixed;inset:auto 16px 16px auto;width:min(360px,70vw);height:auto;z-index:60;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.35)}" +
  ".asr-vid-x{position:absolute;top:6px;right:6px;z-index:1;width:28px;height:28px;border-radius:9999px;background:rgba(0,0,0,.65);color:#fff;font-size:18px;line-height:28px;border:0;cursor:pointer}" +
  "@media (hover:none){:root{--asr-bga:scroll}}" +
  ".asr-zoom{display:block;width:100%;padding:0;border:0;background:none;cursor:zoom-in;color:inherit}" +
  ".asr-lb{position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;padding:4vmin;background:rgba(0,0,0,.88);cursor:zoom-out}" +
  ".asr-lb img{max-width:100%;max-height:100%;object-fit:contain;border-radius:4px}" +
  ".asr-lb-x{position:absolute;top:12px;right:12px;width:40px;height:40px;border:0;border-radius:999px;background:rgba(255,255,255,.15);color:#fff;font-size:24px;line-height:1;cursor:pointer}" +
  ".asr-vid-cover{position:absolute;inset:0;width:100%;height:100%;padding:0;border:0;cursor:pointer;background:#000}.asr-vid-cover img{width:100%;height:100%;object-fit:cover;display:block}" +
  ".asr-vid-play{position:absolute;left:50%;top:50%;width:72px;height:72px;margin:-36px 0 0 -36px;border-radius:9999px;background:var(--p,#111);box-shadow:0 8px 24px rgba(0,0,0,.35)}" +
  ".asr-vid-play::after{content:\"\";position:absolute;left:29px;top:22px;border-style:solid;border-width:14px 0 14px 22px;border-color:transparent transparent transparent var(--on-p,#fff)}" +
  ".asr-list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}.asr-list li{display:flex;gap:10px;align-items:flex-start}.asr-mk{flex:none;margin-top:.2em;color:var(--p-text)}" +
  ".asr-ico{display:inline-flex;color:var(--p-text)}" +
  ".asr-pic{margin:0}.asr-pic img{display:block;max-width:100%;height:auto}.asr-pic figcaption{margin-top:8px;font-size:14px;opacity:.7}" +
  ".asr-col>.asr-blk>section,.asr-sec-in>.asr-blk>section,.asr-tab>.asr-blk>section,.asr-acc-b>.asr-blk>section{padding-top:0;padding-bottom:0}.asr-col>.asr-blk .max-w-6xl,.asr-tab>.asr-blk .max-w-6xl,.asr-acc-b>.asr-blk .max-w-6xl{max-width:none;padding-inline:0}" +
  // Background video: behind the part's content, over its background colour and image (which shows while it loads).
  ".asr-has-bgv{position:relative;isolation:isolate}.asr-bgv{position:absolute;inset:0;z-index:-1;overflow:hidden;pointer-events:none;border-radius:inherit}" +
  ".asr-bgv video{width:100%;height:100%;object-fit:cover;display:block}.asr-bgv::after{content:\"\";position:absolute;inset:0}" +
  "@media (prefers-reduced-motion:reduce){.asr-bgv video{display:none}}" +
  ".asr-anim{--asr-tf:initial}.asr-hid{display:none!important}" +
  TABS_CSS +
  ACCORDION_CSS +
  "}";

/**
 * The page tree's style sheet (with the base rules when the page has layout or native elements). `showHidden` (the editor) keeps hidden nodes on screen (dimmed) instead of removing them.
 */
export function treeCss(root: readonly PageNode[], opts: { showHidden?: boolean } = {}): string {
  const out: Record<Device, string[]> = { desktop: [], tablet: [], mobile: [] };
  const hide: Record<Device, string[]> = { desktop: [], tablet: [], mobile: [] };
  const shown = toggleTargets(root);
  const anim: string[] = [];
  const hover = { base: [] as string[], on: [] as string[], keyframes: new Set<string>() };
  const used = { entrances: new Set<Entrance>(), loops: new Set<Loop>() };
  // Parts' own CSS (docs/FUNNELS.md "Element CSS"), each inside its part's rule (CSS nesting), after everything else.
  const own: string[] = [];
  const visit = (nodes: readonly PageNode[], parent: PageNode | null) => {
    for (const node of nodes) {
      const cls = `.${nodeClass(node.id)}`;
      const nodeCss = safeNodeCss(node.css);
      if (nodeCss) own.push(`${cls}{${nodeCss}}`);
      let prev: Rules = {};
      for (const device of DEVICES) {
        const parentCtx = parent ? { node: parent, props: resolveProps(parent, device) } : null;
        const rules = nodeRules(node, device, parentCtx);
        for (const [suffix, decls] of Object.entries(rules)) {
          const changed: Decls = {};
          for (const [k, v] of Object.entries(decls)) if (prev[suffix]?.[k] !== v) changed[k] = v;
          if (Object.keys(changed).length) out[device].push(css(`${cls}${suffix}`, changed));
        }
        // A value set on a bigger screen but not on this one goes back to the default.
        for (const [suffix, decls] of Object.entries(prev)) {
          const reset: Decls = {};
          for (const k of Object.keys(decls)) if (rules[suffix]?.[k] === undefined) reset[k] = "revert-layer";
          if (Object.keys(reset).length) out[device].push(css(`${cls}${suffix}`, reset));
        }
        prev = rules;
        // A part a button shows stays hidden only until it's shown (docs/FUNNELS.md "Show and hide on click").
        if (node.hidden?.[device]) hide[device].push(shown.has(node.id) && !opts.showHidden ? `${cls}:not(.asr-shown)` : cls);
      }
      const h = nodeHover(node);
      if (h) {
        const r = hoverRule(cls, h);
        hover.base.push(r.base);
        hover.on.push(r.hover);
        if (r.keyframes) hover.keyframes.add(r.keyframes);
      }
      const a = isBlockType(node.type) ? null : nodeAnimation(node);
      if (a) {
        anim.push(animationRule(cls, a));
        if (a.entrance) used.entrances.add(a.entrance);
        if (a.loop) used.loops.add(a.loop);
      }
      if (node.children?.length) visit(node.children, node);
    }
  };
  visit(root, null);
  let sheet = root.some((n) => !isBlockType(n.type)) ? TREE_BASE_CSS : "";
  // The larger icon set's icons this page shows (docs/FUNNELS.md "Icons"), as masks.
  const icons = treeSetIcons(root);
  if (icons.length) sheet += ICON_MASK_BASE + icons.map(iconMaskRule).join("");
  for (const device of DEVICES) {
    const body = out[device].join("");
    if (body) sheet += MEDIA[device] ? `${MEDIA[device]}{${body}}` : body;
  }
  // Animations (docs/FUNNELS.md "Animations"), the same on every device. Parts that come in from the side mustn't
  // widen the page while they do.
  if (anim.length) {
    sheet += anim.join("") + animationKeyframes(used);
    if ([...used.entrances].some((e) => /left|right/.test(e))) sheet += "body{overflow-x:clip}";
  }
  // Buttons' hover effects, for devices that really hover.
  if (hover.base.length) sheet += hover.base.join("") + `${HOVER_MEDIA}{${hover.on.join("")}}` + [...hover.keyframes].join("");
  for (const device of DEVICES) {
    if (!hide[device].length) continue;
    const rule = opts.showHidden ? "{opacity:.35;outline:1px dashed #94a3b8}" : "{display:none!important}";
    sheet += `${ONLY[device]}{${hide[device].join(",")}${rule}}`;
  }
  return sheet + own.join("");
}
