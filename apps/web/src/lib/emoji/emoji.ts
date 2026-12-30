import { withTone } from "./tone";

/** [emoji, name, other words to find it by, 1 when it comes in skin tones] (emoji-data.json, written by scripts/emoji-data.mjs). */
export type EmojiEntry = [emoji: string, name: string, words: string, toned?: number];

export const EMOJI_GROUPS = ["Smileys", "People", "Nature", "Food", "Travel", "Activities", "Objects", "Symbols", "Flags"] as const;
export const EMOJI_RECENT_MAX = 24;
export const EMOJI_TONES = ["Yellow", "Light", "Medium-light", "Medium", "Medium-dark", "Dark"] as const;

/** Emojis whose name or words start with everything typed, best first: the name itself, then names, then other words. */
export function searchEmoji(groups: EmojiEntry[][], typed: string, max = 96): EmojiEntry[] {
  const want = typed.toLowerCase().split(/[\s:_-]+/).filter(Boolean);
  if (!want.length) return [];
  const found: { e: EmojiEntry; rank: number }[] = [];
  for (const e of groups.flat()) {
    const name = e[1].toLowerCase();
    const inName = name.split(/[\s:,“”-]+/);
    const others = e[2].toLowerCase().split(" ");
    if (e[0] === typed.trim()) found.push({ e, rank: 0 });
    else if (name === want.join(" ")) found.push({ e, rank: 0 });
    else if (want.every((w) => inName.some((x) => x.startsWith(w)))) found.push({ e, rank: want.every((w) => inName.includes(w)) ? 1 : 3 });
    else if (want.every((w) => [...inName, ...others].some((x) => x.startsWith(w)))) found.push({ e, rank: want.every((w) => [...inName, ...others].includes(w)) ? 2 : 4 });
  }
  return found.sort((a, b) => a.rank - b.rank).slice(0, max).map((f) => f.e);
}

export type EmojiPrefs = { recent: string[]; tone: number };
const key = (person: string) => `asr-emoji:${person}`;

/** The emojis a person used last and their skin tone, on this device. */
export function emojiPrefs(person: string): EmojiPrefs {
  try {
    const v = JSON.parse(localStorage.getItem(key(person)) ?? "null") as Partial<EmojiPrefs> | null;
    const recent = Array.isArray(v?.recent) ? v.recent.filter((e) => typeof e === "string" && e.length > 0 && e.length <= 40 && !/[\p{L}\s]/u.test(e)) : [];
    return { recent: recent.slice(0, EMOJI_RECENT_MAX), tone: Number.isInteger(v?.tone) && v!.tone! >= 0 && v!.tone! < EMOJI_TONES.length ? v!.tone! : 0 };
  } catch {
    return { recent: [], tone: 0 };
  }
}
export function saveEmojiPrefs(person: string, prefs: EmojiPrefs) {
  try {
    localStorage.setItem(key(person), JSON.stringify(prefs));
  } catch {
    // Private windows: only for this visit, then.
  }
}
export const withRecent = (prefs: EmojiPrefs, emoji: string): EmojiPrefs => ({ ...prefs, recent: [emoji, ...prefs.recent.filter((e) => e !== emoji)].slice(0, EMOJI_RECENT_MAX) });
export const inTone = (e: EmojiEntry, tone: number) => (e[3] ? withTone(e[0], tone) : e[0]);
