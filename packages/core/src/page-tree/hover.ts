// Hover effects of the builder's buttons (docs/FUNNELS.md "Animations"): plain CSS in the page's tree style sheet, only
// for devices that really hover (a mouse, and screens 1024 px and wider), so phones never get stuck in a hover state.
// No zod: style.ts uses this.

import type { PageNode } from "./types";

export const HOVER_EFFECTS = [
  "none", "grow", "shrink", "pulse", "float", "rotate", "skew", "wobble", "buzz",
  "fade", "sweep-right", "sweep-bottom", "ring", "underline", "shadow", "glow",
] as const;
export type HoverEffect = (typeof HOVER_EFFECTS)[number];

export const HOVER_LABELS: Record<HoverEffect, string> = {
  none: "None (no lift)", grow: "Grow", shrink: "Shrink", pulse: "Pulse", float: "Float", rotate: "Rotate", skew: "Skew",
  wobble: "Wobble", buzz: "Buzz", fade: "Fade to colour", "sweep-right": "Sweep to the right", "sweep-bottom": "Sweep down",
  ring: "Ring", underline: "Underline", shadow: "Shadow", glow: "Glow",
};
/** Effects that use the hover colour. */
export const HOVER_USES_COLOR = new Set<HoverEffect>(["fade", "sweep-right", "sweep-bottom", "ring", "glow"]);

const SET = new Set<string>(HOVER_EFFECTS);
const HEX = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;

/** A button's hover effect, cleaned, or null when it keeps the default lift. */
export function nodeHover(node: Pick<PageNode, "type" | "props">): { effect: HoverEffect; duration: number; color: string } | null {
  if (node.type !== "button") return null;
  const h = node.props.hover;
  if (!h || typeof h !== "object") return null;
  const v = h as Record<string, unknown>;
  if (typeof v.effect !== "string" || !SET.has(v.effect)) return null;
  const d = v.duration;
  const c = v.color;
  return {
    effect: v.effect as HoverEffect,
    duration: typeof d === "number" && Number.isFinite(d) && d >= 0.1 && d <= 3 ? Math.round(d * 100) / 100 : 0.3,
    color: c === "brand" || c === undefined ? "var(--p)" : typeof c === "string" && HEX.test(c) ? c : "var(--p)",
  };
}

const KEYFRAMES: Partial<Record<HoverEffect, string>> = {
  pulse: "@keyframes asr-h-pulse{50%{transform:scale(1.08)}}",
  wobble: "@keyframes asr-h-wobble{16%{transform:translateX(8px)}33%{transform:translateX(-6px)}50%{transform:translateX(4px)}66%{transform:translateX(-2px)}83%{transform:translateX(1px)}100%{transform:none}}",
  buzz: "@keyframes asr-h-buzz{50%{transform:translateX(3px) rotate(2deg)}100%{transform:translateX(-3px) rotate(-2deg)}}",
};

/**
 * The CSS of one button's hover effect (`sel` is its class selector), and the keyframes it needs. Base rules (the
 * transition, a sweep's hidden fill) go outside the media query so the effect also eases out.
 */
export function hoverRule(sel: string, h: NonNullable<ReturnType<typeof nodeHover>>): { base: string; hover: string; keyframes: string } {
  const btn = `${sel}>.asr-btn`;
  const on = `${btn}:hover,${btn}:focus-visible`;
  const t = `${h.duration}s`;
  let base = `${btn}{transition:transform ${t},box-shadow ${t},background-color ${t},background-size ${t},color ${t}}`;
  let hover = "";
  const c = h.color;
  switch (h.effect) {
    case "none": hover = `${on}{transform:none}`; break;
    case "grow": hover = `${on}{transform:scale(1.08)}`; break;
    case "shrink": hover = `${on}{transform:scale(.92)}`; break;
    case "float": hover = `${on}{transform:translateY(-6px)}`; break;
    case "rotate": hover = `${on}{transform:rotate(4deg)}`; break;
    case "skew": hover = `${on}{transform:skewX(-10deg)}`; break;
    case "pulse": hover = `${on}{transform:none;animation:asr-h-pulse ${Math.max(h.duration * 3, 0.6)}s ease-in-out infinite}`; break;
    case "wobble": hover = `${on}{transform:none;animation:asr-h-wobble ${Math.max(h.duration * 3, 0.6)}s ease-in-out 1}`; break;
    case "buzz": hover = `${on}{transform:none;animation:asr-h-buzz .15s linear infinite}`; break;
    case "fade": hover = `${on}{transform:none;background-color:${c};background-image:none}`; break;
    case "sweep-right":
    case "sweep-bottom": {
      const right = h.effect === "sweep-right";
      base += `${btn}{background-image:linear-gradient(${c},${c});background-repeat:no-repeat;background-position:${right ? "left" : "top"};background-size:${right ? "0% 100%" : "100% 0%"}}`;
      hover = `${on}{transform:none;background-size:100% 100%}`;
      break;
    }
    case "ring": hover = `${on}{transform:none;box-shadow:0 0 0 4px color-mix(in srgb,${c} 40%,transparent)}`; break;
    case "underline": hover = `${on}{transform:none;text-decoration:underline;text-underline-offset:4px}`; break;
    case "shadow": hover = `${on}{transform:translateY(-3px);box-shadow:0 16px 28px -12px rgba(0,0,0,.45)}`; break;
    case "glow": hover = `${on}{transform:none;box-shadow:0 0 22px 4px color-mix(in srgb,${c} 60%,transparent)}`; break;
  }
  return { base, hover, keyframes: KEYFRAMES[h.effect] ?? "" };
}

/** Real hover only: a mouse and a screen at least 1024 px wide. */
export const HOVER_MEDIA = "@media (hover:hover) and (min-width:1024px)";
