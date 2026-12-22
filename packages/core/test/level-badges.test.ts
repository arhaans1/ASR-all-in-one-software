import { describe, expect, it } from "vitest";
import { LEVEL_BADGES, levelBadgeDesign, levelLabel, railItems } from "../src";
import { levelBadgeArt } from "../src/level-badge-art";

describe("level badges", () => {
  it("climb from the plainest to the diamond by a level's place, unless the level has its own", () => {
    expect(levelBadgeDesign(1, 9).key).toBe(LEVEL_BADGES[0]!.key);
    expect(levelBadgeDesign(9, 9).key).toBe("diamond");
    const order = Array.from({ length: 9 }, (_, i) => LEVEL_BADGES.indexOf(levelBadgeDesign(i + 1, 9)));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(new Set(order).size).toBe(9);
    expect(levelBadgeDesign(2, 9, "gold_trophy").key).toBe("gold_trophy");
    expect(levelBadgeDesign(2, 9, "gone").key).toBe(levelBadgeDesign(2, 9).key);
    expect(levelBadgeDesign(1, 0).key).toBe(LEVEL_BADGES[0]!.key);
  });

  it("draw every design, light enough for lists when small", () => {
    for (const d of LEVEL_BADGES) {
      const full = levelBadgeArt(d);
      expect(full.emblem?.d, d.key).toBeTruthy();
      expect(levelBadgeArt(d, true).paths, d.key).toHaveLength(3);
      for (const p of full.paths) expect(p.d, d.key).not.toMatch(/NaN|undefined/);
    }
  });

  it("are named with the level", () => {
    expect(levelLabel(2, "Explorer")).toBe("Level 2 · Explorer");
    expect(levelLabel(2, "")).toBe("Level 2");
  });
});

describe("the right rail", () => {
  it("starts with about, leaderboard, continue learning, groups; saved order and hiding win; unknown and repeated boxes go", () => {
    expect(railItems(null).slice(0, 4)).toEqual(["about", "leaderboard", "learning", "groups"].map((key) => ({ key, show: true })));
    const saved = railItems([{ key: "groups" }, { key: "leaderboard", show: false }, { key: "groups", show: false }, { key: "ads" }]);
    expect(saved.slice(0, 3)).toEqual([{ key: "groups", show: true }, { key: "leaderboard", show: false }, { key: "about", show: true }]);
    expect(saved).toHaveLength(railItems(null).length);
  });
});
