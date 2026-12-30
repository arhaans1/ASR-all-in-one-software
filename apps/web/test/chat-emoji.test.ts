import { afterEach, describe, expect, it, vi } from "vitest";
import { markOfKey } from "../src/components/comm-hub/format-bar";
import { EMOJI_GROUPS, EMOJI_RECENT_MAX, emojiPrefs, inTone, saveEmojiPrefs, searchEmoji, withRecent, type EmojiEntry } from "../src/lib/emoji/emoji";
import data from "../src/lib/emoji/emoji-data.json";
import { withTone } from "../src/lib/emoji/tone";

// The chats' emoji picker and formatting shortcuts (docs/COMM-HUB.md "Emoji", "Formatting").
const GROUPS = data as unknown as EmojiEntry[][];

describe("emoji picker", () => {
  it("has every kind, each emoji once", () => {
    expect(GROUPS).toHaveLength(EMOJI_GROUPS.length);
    const all = GROUPS.flat().map((e) => e[0]);
    expect(all.length).toBeGreaterThan(1_800);
    expect(new Set(all).size).toBe(all.length);
  });

  it("finds by name first, then by other words", () => {
    const top = (q: string) => searchEmoji(GROUPS, q)[0]?.[0];
    expect(top("thumbs up")).toBe("👍");
    expect(top("fire")).toBe("🔥");
    expect(top("PIZZA")).toBe("🍕");
    expect(top("India")).toBe("🇮🇳");
    expect(searchEmoji(GROUPS, "lol").map((e) => e[0])).toContain("🤣");
    expect(searchEmoji(GROUPS, "zzzz")).toEqual([]);
    expect(searchEmoji(GROUPS, "  ")).toEqual([]);
    expect(searchEmoji(GROUPS, "face").length).toBeLessThanOrEqual(96);
  });

  it("puts the skin tone on hands and people, and nothing else", () => {
    expect(withTone("👍", 3)).toBe("👍🏽");
    expect(withTone("☝️", 1)).toBe("☝🏻");
    expect(withTone("👩‍💻", 5)).toBe("👩🏿‍💻");
    expect(withTone("🧑‍🤝‍🧑", 2)).toBe("🧑🏼‍🤝‍🧑🏼");
    expect(withTone("👍", 0)).toBe("👍");
    const pizza = GROUPS.flat().find((e) => e[0] === "🍕")!;
    expect(inTone(pizza, 4)).toBe("🍕");
  });

  describe("on this device", () => {
    afterEach(() => vi.unstubAllGlobals());
    it("keeps the last ones used, newest first, per person, and ignores anything else stored there", () => {
      const kept = new Map<string, string>();
      vi.stubGlobal("localStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v) });
      expect(emojiPrefs("a")).toEqual({ recent: [], tone: 0 });
      let p = emojiPrefs("a");
      for (const e of ["👍", "🔥", "👍"]) p = withRecent(p, e);
      saveEmojiPrefs("a", { ...p, tone: 2 });
      expect(emojiPrefs("a")).toEqual({ recent: ["👍", "🔥"], tone: 2 });
      expect(emojiPrefs("b").recent).toEqual([]);
      for (const e of GROUPS[0]!.slice(0, 40)) p = withRecent(p, e[0]);
      expect(p.recent).toHaveLength(EMOJI_RECENT_MAX);
      kept.set("asr-emoji:a", JSON.stringify({ recent: ["<b>", "hello", 3, "🔥"], tone: 99 }));
      expect(emojiPrefs("a")).toEqual({ recent: ["🔥"], tone: 0 });
      kept.set("asr-emoji:a", "{");
      expect(emojiPrefs("a")).toEqual({ recent: [], tone: 0 });
    });
  });
});

describe("formatting shortcuts", () => {
  const key = (k: string, more = {}) => markOfKey({ key: k, code: `Key${k.toUpperCase()}`, ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, ...more });
  it("Ctrl or Cmd with B, I, U, and Shift+X", () => {
    expect([key("b"), key("i"), key("u"), key("b", { ctrlKey: false, metaKey: true }), key("X", { shiftKey: true })]).toEqual(["b", "i", "u", "b", "s"]);
    // Another script's keyboard: the key's place counts.
    expect(key("и", { code: "KeyB" })).toBe("b");
  });
  it("leaves everything else to the browser", () => {
    expect([key("x"), key("c"), key("b", { ctrlKey: false }), key("I", { shiftKey: true }), key("b", { altKey: true })]).toEqual([null, null, null, null, null]);
  });
});
