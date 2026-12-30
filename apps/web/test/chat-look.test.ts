import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { chatAccent, contrastRatio } from "@asr/core";

// docs/UI.md "Chat bubbles": everything written in a chat reads well, in both themes, whatever the agency's colour.
const css = readFileSync(new URL("../src/app/globals.css", import.meta.url), "utf8");
function block(selector: string) {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  return Object.fromEntries([...css.slice(at, css.indexOf("}", at)).matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}
const LIGHT = block(":root");
const DARK = block(':root[data-theme="dark"]:not(:has([data-light-page]))');
const DARK_DEVICE = block('  :root:not([data-theme="light"]):not(:has([data-light-page]))');

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
/** `share` of `a` over `b`, as color-mix(in srgb) and a see-through colour both do. */
const mix = (a: string, share: number, b: string) => `#${rgb(a).map((v, i) => Math.round(v * share + rgb(b)[i]! * (1 - share)).toString(16).padStart(2, "0")).join("")}`;
const BRANDS = ["#111111", "#2563eb", "#16a34a", "#facc15", "#dc2626", "#7c3aed", "#ff00ff", "#0ea5e9", "#0a0a5c", "#f97316", "#ffffff", "#065f46"];

describe("chat colours", () => {
  it("are the same in both dark-mode blocks", () => {
    for (const k of ["bubble-own-mix", "bubble-link-mix", "bubble-other", "chat-canvas", "tick-read"]) expect(DARK_DEVICE[k], k).toBe(DARK[k]);
  });

  it("meet WCAG AA on your own bubbles, others' bubbles, the background and quotes, for any brand colour", () => {
    const meta = Number(/--color-bubble-meta: color-mix\(in srgb, var\(--ink\) (\d+)%/.exec(css)![1]) / 100;
    for (const [theme, t] of [["light", LIGHT], ["dark", DARK]] as const)
      for (const brand of BRANDS) {
        const accent = chatAccent(brand)[theme];
        const link = mix(accent, parseInt(t["bubble-link-mix"]!) / 100, t.ink!);
        const own = mix(accent, parseInt(t["bubble-own-mix"]!) / 100, t.surface!);
        for (const [where, bg] of [["own", own], ["other", t["bubble-other"]!], ["background", t["chat-canvas"]!]] as const) {
          const quote = mix(t.ink!, 0.05, bg);
          const pairs = { ink: [t.ink!, bg], meta: [mix(t.ink!, meta, bg), bg], link: [link, bg], quote: [mix(t.ink!, 0.8, quote), quote], quoteName: [link, quote] };
          for (const [what, [fg, on]] of Object.entries(pairs)) expect(contrastRatio(fg!, on!), `${theme} ${brand}: ${what} on ${where}`).toBeGreaterThanOrEqual(4.5);
          expect(contrastRatio(t["tick-read"]!, bg), `${theme} ${brand}: read tick on ${where}`).toBeGreaterThanOrEqual(3);
        }
      }
  });
});
