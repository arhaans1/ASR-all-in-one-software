import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { fitTabs } from "@/components/team-notes/fit-tabs";
import { NoteTabs } from "@/components/team-notes/note-tabs";

// Team notes tabs (docs/COMM-HUB.md "Team notes"): only whole tabs show, and the open note is always one of them.
const GAP = 6;
const sizes = (available: number, widths: Record<string, number>, add = 60) => ({ available, tabs: new Map(Object.entries(widths)), more: 80, add, gap: GAP });
const same = (n: number, w = 70) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`n${i + 1}`, w]));

describe("fitTabs", () => {
  it("shows every note while they fit beside + New, to the pixel", () => {
    const w = same(3);
    expect(fitTabs(Object.keys(w), "n1", sizes(3 * 70 + 3 * GAP + 60, w))).toEqual(["n1", "n2", "n3"]);
    expect(fitTabs(Object.keys(w), "n1", sizes(3 * 70 + 3 * GAP + 59, w))).toEqual(["n1"]);
  });

  it("needs no room for + New when there isn't one", () => {
    const w = same(3);
    expect(fitTabs(Object.keys(w), "n1", sizes(3 * 70 + 2 * GAP, w, 0))).toHaveLength(3);
  });

  it("gives the last place to the open note when it isn't one of the first", () => {
    const w = same(8);
    expect(fitTabs(Object.keys(w), "n1", sizes(400, w))).toEqual(["n1", "n2", "n3"]);
    expect(fitTabs(Object.keys(w), "n2", sizes(400, w))).toEqual(["n1", "n2", "n3"]);
    expect(fitTabs(Object.keys(w), "n7", sizes(400, w))).toEqual(["n1", "n2", "n7"]);
  });

  it("makes room for a wide open note, down to it alone", () => {
    const w = { ...same(4), n4: 190 };
    expect(fitTabs(Object.keys(w), "n4", sizes(420, w))).toEqual(["n1", "n4"]);
    expect(fitTabs(Object.keys(w), "n4", sizes(300, w))).toEqual(["n4"]);
  });

  it("passes over a long title for the next one that fits", () => {
    const w = { ...same(4), n2: 150 };
    expect(fitTabs(Object.keys(w), "n1", sizes(300, w))).toEqual(["n1", "n3"]);
  });

  it("never runs past the strip, whatever is open", () => {
    const ids = Array.from({ length: 15 }, (_, i) => `n${i}`);
    const w = Object.fromEntries(ids.map((id, i) => [id, 40 + ((i * 37) % 90)]));
    for (const available of [294, 318, 358, 640]) {
      for (const open of ids) {
        const shown = fitTabs(ids, open, sizes(available, w));
        expect(shown).toContain(open);
        const used = shown.reduce((sum, id) => sum + w[id]! + GAP, 0) + 80 + GAP + 60;
        expect(used).toBeLessThanOrEqual(available);
      }
    }
  });

  it("has nothing to show without notes, and falls back to the first when none is open", () => {
    expect(fitTabs([], null, sizes(318, {}))).toEqual([]);
    expect(fitTabs(["n1", "n2", "n3", "n4"], null, sizes(240, same(4)))).toEqual(["n1"]);
  });
});

describe("NoteTabs before it's measured (the server's HTML)", () => {
  const html = (n: number, onAdd?: () => void) =>
    renderToStaticMarkup(createElement(NoteTabs, { tabs: Array.from({ length: n }, (_, i) => ({ id: `n${i}`, title: `Note ${i}` })), selected: "n0", onPick: () => {}, onAdd }));

  it("wraps tabs that don't fit out of sight instead of cutting one, and doesn't scroll", () => {
    const out = html(6, () => {});
    expect(out.match(/role="tab"/g)).toHaveLength(6);
    expect(out).toMatch(/role="tablist"[^>]*flex-wrap overflow-hidden/);
    expect(out).not.toContain("overflow-x-auto");
  });

  it("has + New only for someone who can add notes", () => {
    expect(html(1, () => {})).toContain('aria-label="New note"');
    expect(html(1)).not.toContain('aria-label="New note"');
  });
});
