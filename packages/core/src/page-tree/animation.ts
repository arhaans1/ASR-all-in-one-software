// Animations of the page builder's own parts (docs/FUNNELS.md "Animations"): an entrance animation, played once when the
// part scrolls into view, and a loop animation. Plain CSS keyframes in the page's tree style sheet; a tiny script (below,
// only on pages that use them) holds each animated part at its first frame until it's on screen. Without the script the
// animations simply play on load, so nothing is ever left hidden. No zod: style.ts and the light page use this.

import type { PageNode } from "./types";

export const ENTRANCES = [
  "fade-in", "fade-up", "fade-down", "fade-left", "fade-right",
  "slide-up", "slide-down", "slide-left", "slide-right",
  "bounce-in", "bounce-up", "bounce-down", "bounce-left", "bounce-right",
  "flip", "flip-x", "flip-y", "rotate-in", "zoom-in", "light-speed-left", "light-speed-right",
] as const;
export const LOOPS = ["pulse", "glow", "rock", "bounce", "float"] as const;
export const EASINGS = ["linear", "ease-in", "ease-out", "ease-in-out"] as const;
export type Entrance = (typeof ENTRANCES)[number];
export type Loop = (typeof LOOPS)[number];

export const ENTRANCE_LABELS: Record<Entrance, string> = {
  "fade-in": "Fade in", "fade-up": "Fade up", "fade-down": "Fade down", "fade-left": "Fade in from the left", "fade-right": "Fade in from the right",
  "slide-up": "Slide up", "slide-down": "Slide down", "slide-left": "Slide in from the left", "slide-right": "Slide in from the right",
  "bounce-in": "Bounce in", "bounce-up": "Bounce up", "bounce-down": "Bounce down", "bounce-left": "Bounce in from the left", "bounce-right": "Bounce in from the right",
  flip: "Flip", "flip-x": "Flip in (X)", "flip-y": "Flip in (Y)", "rotate-in": "Rotate in", "zoom-in": "Zoom in",
  "light-speed-left": "Light speed from the left", "light-speed-right": "Light speed from the right",
};
export const LOOP_LABELS: Record<Loop, string> = { pulse: "Pulse", glow: "Glow", rock: "Rocking", bounce: "Bounce", float: "Float" };

/** The keyframes' bodies. Entrances give only where they start (and any overshoot); they end at the part's own look. */
const ENTRANCE_FRAMES: Record<Entrance, string> = {
  "fade-in": "from{opacity:0}",
  "fade-up": "from{opacity:0;transform:translateY(40px)}",
  "fade-down": "from{opacity:0;transform:translateY(-40px)}",
  "fade-left": "from{opacity:0;transform:translateX(-40px)}",
  "fade-right": "from{opacity:0;transform:translateX(40px)}",
  "slide-up": "from{transform:translateY(100px)}",
  "slide-down": "from{transform:translateY(-100px)}",
  "slide-left": "from{transform:translateX(-100px)}",
  "slide-right": "from{transform:translateX(100px)}",
  "bounce-in": "0%{opacity:0;transform:scale(.3)}50%{opacity:1;transform:scale(1.05)}70%{transform:scale(.95)}100%{transform:none}",
  "bounce-up": "0%{opacity:0;transform:translateY(60px)}60%{opacity:1;transform:translateY(-12px)}80%{transform:translateY(5px)}100%{transform:none}",
  "bounce-down": "0%{opacity:0;transform:translateY(-60px)}60%{opacity:1;transform:translateY(12px)}80%{transform:translateY(-5px)}100%{transform:none}",
  "bounce-left": "0%{opacity:0;transform:translateX(-60px)}60%{opacity:1;transform:translateX(12px)}80%{transform:translateX(-5px)}100%{transform:none}",
  "bounce-right": "0%{opacity:0;transform:translateX(60px)}60%{opacity:1;transform:translateX(-12px)}80%{transform:translateX(5px)}100%{transform:none}",
  flip: "0%{transform:perspective(400px) rotateY(-360deg)}100%{transform:perspective(400px)}",
  "flip-x": "0%{opacity:0;transform:perspective(400px) rotateX(90deg)}60%{opacity:1;transform:perspective(400px) rotateX(-10deg)}100%{transform:perspective(400px)}",
  "flip-y": "0%{opacity:0;transform:perspective(400px) rotateY(90deg)}60%{opacity:1;transform:perspective(400px) rotateY(-10deg)}100%{transform:perspective(400px)}",
  "rotate-in": "from{opacity:0;transform:rotate(-200deg)}",
  "zoom-in": "from{opacity:0;transform:scale(var(--asr-zoom,.6))}",
  "light-speed-left": "0%{opacity:0;transform:translateX(-100%) skewX(30deg)}60%{opacity:1;transform:skewX(-20deg)}80%{transform:skewX(5deg)}100%{transform:none}",
  "light-speed-right": "0%{opacity:0;transform:translateX(100%) skewX(-30deg)}60%{opacity:1;transform:skewX(20deg)}80%{transform:skewX(-5deg)}100%{transform:none}",
};
const LOOP_FRAMES: Record<Loop, string> = {
  pulse: "50%{transform:scale(1.05)}",
  glow: "50%{box-shadow:0 0 24px 6px color-mix(in srgb,var(--p,#6366f1) 55%,transparent)}",
  rock: "25%{transform:rotate(3deg)}75%{transform:rotate(-3deg)}",
  bounce: "0%,100%{transform:none}50%{transform:translateY(-10px)}",
  float: "0%,100%{transform:none}50%{transform:translateY(-6px)}",
};
const LOOP_TIME: Record<Loop, string> = { pulse: "1.6s ease-in-out", glow: "2s ease-in-out", rock: "1.4s ease-in-out", bounce: "1.2s ease-in-out", float: "3s ease-in-out" };

const ENTRANCE_SET = new Set<string>(ENTRANCES);
const LOOP_SET = new Set<string>(LOOPS);
const EASING_SET = new Set<string>(EASINGS);
const num = (v: unknown, min: number, max: number, fallback: number) => (typeof v === "number" && Number.isFinite(v) && v >= min && v <= max ? Math.round(v * 100) / 100 : fallback);

/** A node's animation, cleaned, or null when it has none. */
export function nodeAnimation(node: Pick<PageNode, "props">): { entrance: Entrance | null; loop: Loop | null; duration: number; delay: number; easing: string; scale: number } | null {
  const a = node.props.animation;
  if (!a || typeof a !== "object") return null;
  const v = a as Record<string, unknown>;
  const entrance = typeof v.entrance === "string" && ENTRANCE_SET.has(v.entrance) ? (v.entrance as Entrance) : null;
  const loop = typeof v.loop === "string" && LOOP_SET.has(v.loop) ? (v.loop as Loop) : null;
  if (!entrance && !loop) return null;
  return {
    entrance,
    loop,
    duration: num(v.duration, 0.1, 3, 0.8),
    delay: num(v.delay, 0, 5, 0),
    easing: typeof v.easing === "string" && EASING_SET.has(v.easing) ? v.easing : "ease-out",
    scale: num(v.scale, 0.5, 2, 0.6),
  };
}

/** Marks an animated part for the script below (its outer element's class). */
export const ANIMATED_CLASS = "asr-anim";

/**
 * The CSS of one animated node (`sel` is its class selector). The entrance fills only backwards (it holds the first frame
 * while it waits), so once played the part's own look and hover effects apply again; a loop starts after the entrance.
 */
export function animationRule(sel: string, a: NonNullable<ReturnType<typeof nodeAnimation>>): string {
  const parts: string[] = [];
  if (a.entrance) parts.push(`asr-in-${a.entrance} ${a.duration}s ${a.easing} ${a.delay}s backwards`);
  if (a.loop) parts.push(`asr-loop-${a.loop} ${LOOP_TIME[a.loop]} ${a.entrance ? Math.round((a.delay + a.duration) * 100) / 100 : 0}s infinite`);
  const zoom = a.entrance === "zoom-in" && a.scale !== 0.6 ? `;--asr-zoom:${a.scale}` : "";
  return `${sel}{animation:${parts.join(",")}${zoom}}`;
}

/**
 * A skewed part (style.skewX / skewY) keeps its skew in `--asr-tf` (style.ts), so every transform in the keyframes
 * adds it after its own move instead of replacing it: a loop never straightens the part, an entrance ends skewed.
 */
const keepSkew = (frames: string) => frames.replace(/transform:([^;}]+)/g, (_, v: string) => (v.trim() === "none" ? "transform:var(--asr-tf,none)" : `transform:${v} var(--asr-tf,)`));

/** The keyframes the page uses, and no motion for visitors who asked their device for less. */
export function animationKeyframes(used: { entrances: Set<Entrance>; loops: Set<Loop> }): string {
  let out = "";
  for (const e of used.entrances) out += `@keyframes asr-in-${e}{${keepSkew(ENTRANCE_FRAMES[e])}}`;
  for (const l of used.loops) out += `@keyframes asr-loop-${l}{${keepSkew(LOOP_FRAMES[l])}}`;
  return out ? `${out}@media (prefers-reduced-motion:reduce){.${ANIMATED_CLASS}{animation:none!important}}` : "";
}

/** Whether any part of the page is animated (the page then carries ANIMATION_SCRIPT). */
export function treeHasAnimation(root: readonly PageNode[]): boolean {
  const walk = (nodes: readonly PageNode[]): boolean => nodes.some((n) => nodeAnimation(n) !== null || (n.children ? walk(n.children) : false));
  return walk(root);
}

/**
 * Runs before the page's parts are drawn: holds every animated part at its first frame (a style rule, so the page's
 * own HTML is untouched) and lets each play once a little of it is on screen. Leaves everything playing on load when
 * the browser has no IntersectionObserver or the visitor prefers less motion.
 */
export const ANIMATION_SCRIPT =
  "(function(){var W=window,D=document;if(!('IntersectionObserver'in W)||W.matchMedia&&matchMedia('(prefers-reduced-motion: reduce)').matches)return;" +
  "var s=D.createElement('style');s.textContent='.asr-anim:not(.asr-on){animation-play-state:paused!important}';D.head.appendChild(s);" +
  "function go(){var o=new IntersectionObserver(function(es){es.forEach(function(e){if(e.isIntersecting){e.target.classList.add('asr-on');o.unobserve(e.target)}})},{rootMargin:'0px 0px -8% 0px'});" +
  "D.querySelectorAll('.asr-anim').forEach(function(el){o.observe(el)})}" +
  "D.readyState==='loading'?D.addEventListener('DOMContentLoaded',go):go()})();";
