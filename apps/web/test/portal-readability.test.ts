import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The member portal's reading rules (docs/PORTAL-THEME.md "The content canvas"): every page sits on the frosted canvas,
// and text uses the theme's own readable colours, never black with an opacity or a tiny size.
const root = fileURLToPath(new URL("../src/app/learn/[subAccountId]", import.meta.url));
const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith(".tsx") || f.endsWith(".ts")).map((f) => ({ f, src: readFileSync(`${root}/${f}`, "utf8") }));

describe("member portal readability", () => {
  it("every page in the portal's shell sits on the frosted canvas", () => {
    // Messages draws its own two panes on the canvas's colour (_ui/messages/frame.tsx).
    const bare = files.filter(({ f, src }) => /(^|\/)page\.tsx$/.test(f) && src.includes("<PortalShell") && !src.includes("<PortalCanvas")).map((x) => x.f);
    expect(bare).toEqual([]);
  });

  it("no faded black text and nothing under 12px", () => {
    const bad = files.flatMap(({ f, src }) => [...src.matchAll(/(?<![\w-])text-(?:black\/[\w[.\]]+|\[(?:\d|1[01])px\])/g)].map((m) => `${f}: ${m[0]}`));
    expect(bad).toEqual([]);
  });

  it("12px is only for badges and counts (bold, on a pill)", () => {
    const bad = files.flatMap(({ f, src }) => src.split("\n").filter((l) => /(?<![\w-])text-(xs|\[12px\])/.test(l) && !(/rounded-full/.test(l) && /font-bold/.test(l))).map((l) => `${f}: ${l.trim().slice(0, 120)}`));
    expect(bad).toEqual([]);
  });
});
