import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { contrastRatio } from "@asr/core";

const { Button, ButtonLink, buttonClass } = await import("../src/components/ui/button");

const SRC = new URL("../src/", import.meta.url).pathname;
const css = readFileSync(join(SRC, "app/globals.css"), "utf8");

/** The custom properties set in a CSS block that starts with `selector {`. */
function block(selector: string) {
  const at = css.indexOf(`${selector} {`);
  expect(at, selector).toBeGreaterThanOrEqual(0);
  const body = css.slice(at, css.indexOf("}", at));
  return Object.fromEntries([...body.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

const LIGHT = block(":root");
const DARK = block(':root[data-theme="dark"]:not(:has([data-light-page]))');
const DARK_DEVICE = block('  :root:not([data-theme="light"]):not(:has([data-light-page]))');

describe("buttons in dark mode (docs/UI.md)", () => {
  it("primary buttons are near-white with dark text, and outline borders are light, in both dark-mode blocks", () => {
    for (const dark of [DARK, DARK_DEVICE]) {
      expect(dark.action).toBe("#f3f4f6");
      expect(dark["on-action"]).toBe("#111318");
      expect(dark["action-hover"]).toBe("#d4d6dc");
      expect(dark["control-border"]).toBe("#7c818c");
    }
  });

  it("meets WCAG AA: text on primary (also on hover) 4.5:1, the fill and outline borders 3:1 against the dark surface", () => {
    expect(contrastRatio(DARK["on-action"]!, DARK.action!)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(DARK["on-action"]!, DARK["action-hover"]!)).toBeGreaterThanOrEqual(4.5);
    for (const bg of [DARK.surface!, DARK.canvas!, DARK["surface-muted"]!]) {
      expect(contrastRatio(DARK.action!, bg)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(DARK["control-border"]!, bg)).toBeGreaterThanOrEqual(3);
      expect(contrastRatio(DARK.ink!, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("leaves light mode alone: the tokens fall back to the brand colour and the line colour", () => {
    for (const name of ["action", "on-action", "action-hover", "control-border"]) expect(LIGHT[name]).toBeUndefined();
    expect(css).toContain("--color-action: var(--action, var(--brand));");
    expect(css).toContain("--color-on-action: var(--on-action, var(--on-brand));");
    // The same shade as --color-brand-strong, the primary hover before.
    expect(css).toContain("--color-action-hover: var(--action-hover, color-mix(in srgb, var(--brand) 85%, black));");
    expect(css).toContain("--color-control-border: var(--control-border, var(--line));");
  });

  it("variants use the tokens; disabled looks different (faded, not-allowed cursor) for buttons and aria-disabled links", () => {
    const primary = buttonClass("primary");
    expect(primary).toContain("bg-action");
    expect(primary).toContain("text-on-action");
    expect(primary).toContain("hover:bg-action-hover");
    for (const c of ["disabled:bg-surface-muted", "aria-disabled:bg-surface-muted", "disabled:cursor-not-allowed", "aria-disabled:cursor-not-allowed", "disabled:opacity-60"]) {
      expect(primary).toContain(c);
    }
    expect(primary).not.toContain("pointer-events-none");
    expect(buttonClass("secondary")).toContain("border-control-border");
    expect(buttonClass("danger")).toContain("border-control-border");
    // A caller's own classes still win (tailwind-merge).
    expect(buttonClass("primary", "md", "bg-danger")).not.toContain("bg-action ");
  });

  it("a disabled Button says so to screen readers", () => {
    const html = renderToStaticMarkup(createElement(Button, { disabled: true }, "Save"));
    expect(html).toContain('disabled=""');
    expect(html).toContain('aria-disabled="true"');
    expect(renderToStaticMarkup(createElement(Button, {}, "Save"))).not.toContain(" aria-disabled=");
  });

  it("an aria-disabled ButtonLink can't be clicked or tabbed to, and passes no event handler (it renders in server components)", () => {
    const off = renderToStaticMarkup(createElement(ButtonLink, { href: "/x", "aria-disabled": true }, "Next"));
    expect(off).toContain("pointer-events-none");
    expect(off).toContain('tabindex="-1"');
    expect(renderToStaticMarkup(createElement(ButtonLink, { href: "/x" }, "Next"))).not.toContain("pointer-events-none");
    expect(readFileSync(join(SRC, "components/ui/button.tsx"), "utf8")).not.toMatch(/<Link[^>]*onClick/);
  });

  it("the portal's coloured buttons turn near-white in its dark theme", () => {
    expect(css).toMatch(/\[data-portal-theme="dark"\] :is\(button, a\)\[style\*="background-color"\] \{\s*background-color: #f2f3f5 !important;\s*color: #0b0b10 !important;/);
    expect(css).toMatch(/\[data-portal-theme="system"\] :is\(button, a\)\[style\*="background-color"\] \{/);
    expect(contrastRatio("#0b0b10", "#f2f3f5")).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio("#0b0b10", "#d4d6dc")).toBeGreaterThanOrEqual(4.5);
  });

  it("no hand-made button or tab fills itself with the brand colour (use buttonClass or bg-action)", () => {
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const path = join(dir, name);
        if (statSync(path).isDirectory()) walk(path);
        else if (path.endsWith(".tsx")) {
          readFileSync(path, "utf8").split("\n").forEach((line, i) => {
            // A clickable thing (it has a hover:, or is a selected tab) filled with the brand colour.
            if (/\bbg-brand\b(?![-/])/.test(line) && /text-(on-brand|white)/.test(line) && /(hover:|aria-selected|aria-current|role="tab")/.test(line)) {
              offenders.push(`${path.slice(SRC.length)}:${i + 1}`);
            }
          });
        }
      }
    };
    walk(SRC);
    expect(offenders).toEqual([]);
  });
});
