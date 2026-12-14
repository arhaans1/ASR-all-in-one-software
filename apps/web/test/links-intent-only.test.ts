import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// A plain next/link Link fetches every app link that scrolls into view; each fetch runs the account layout and the
// page title's reads on the server and gives the click nothing (docs/ARCHITECTURE.md "No loading screens in the app").
// Links go through IntentLink, which fetches only when the pointer rests on one.
const SRC = join(__dirname, "../src");

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = join(dir, d.name);
    if (d.isDirectory()) return files(p);
    return /\.tsx?$/.test(d.name) ? [p] : [];
  });
}

describe("links", () => {
  it("use IntentLink, not next/link's Link", () => {
    const plain = files(SRC)
      .filter((f) => !f.endsWith("components/intent-link.tsx"))
      .filter((f) => /import\s+Link\b[^;]*from\s+["']next\/link["']/.test(readFileSync(f, "utf8")))
      .map((f) => relative(SRC, f));
    expect(plain).toEqual([]);
  });
});
