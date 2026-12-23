import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const SRC = new URL("../src/", import.meta.url).pathname;
const css = readFileSync(join(SRC, "app/globals.css"), "utf8");

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(f) ? [p] : [];
  });

describe("scrollbars (docs/UI.md)", () => {
  it("are made from the theme's ink, on a clear track", () => {
    expect(css).toMatch(/:root \{\s*--scrollbar-ink: var\(--ink\);/);
    expect(css).toMatch(/\[data-scrollbar-on-dark\] \{\s*--scrollbar-ink: #ffffff;/);
    // The app and always-dark panels; the portal's own come from its theme (portalScrollbarVars).
    expect(css).toMatch(/:root,\s*\[data-scrollbar-on-dark\] \{\s*--scrollbar-rest: 18%;\s*--scrollbar-hover: 38%;/);
    expect(css).toContain("--scrollbar-track: transparent;");
    expect(css).toContain("--scrollbar-thumb: color-mix(in srgb, var(--scrollbar-ink) var(--scrollbar-rest), transparent);");
    expect(css).toContain("--scrollbar-thumb-hover: color-mix(in srgb, var(--scrollbar-ink) var(--scrollbar-hover), transparent);");
  });

  it("set the standard properties only where ::-webkit-scrollbar isn't supported (Chrome would drop the webkit rules)", () => {
    const at = css.indexOf("@supports not selector(::-webkit-scrollbar)");
    expect(at).toBeGreaterThan(0);
    expect(css.indexOf("scrollbar-color: var(--scrollbar-thumb)")).toBeGreaterThan(at);
    const own = files(SRC).filter((f) => /\[scrollbar-width:thin\]|\[scrollbar-color:/.test(readFileSync(f, "utf8")));
    expect(own).toEqual([]);
  });

  it("stay hidden where they're meant to be", () => {
    expect(css).toMatch(/\.no-scrollbar::-webkit-scrollbar,\s*\[class~="\[scrollbar-width:none\]"\]::-webkit-scrollbar \{\s*display: none;/);
  });

  it("never look for something in the whole page from every element: \":has(…) *\" froze big pages like /admin", () => {
    const rules = css.replace(/\/\*[\s\S]*?\*\//g, "");
    expect(rules).not.toMatch(/:has\((?:[^()]|\([^()]*\))*\)\)*\s+\*/);
  });
});
