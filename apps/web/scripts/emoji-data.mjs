// Writes src/lib/emoji/emoji-data.json, the emoji picker's list (docs/COMM-HUB.md "Emoji"), from emojibase-data (MIT):
//   npm pack emojibase-data@18.0.0 && tar xzf emojibase-data-18.0.0.tgz
//   node apps/web/scripts/emoji-data.mjs package
// Each group is a list of [emoji, name, other words] with a 1 at the end when it comes in skin tones.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { withTone } from "../src/lib/emoji/tone.ts";

const NEWEST = 15; // later ones are still empty boxes on many phones and computers
const from = process.argv[2];
const list = JSON.parse(readFileSync(join(from, "en/data.json"), "utf8"));
const groups = new Map();
for (const e of list.sort((a, b) => a.order - b.order)) {
  if (e.group === undefined || e.group === 2 || e.version > NEWEST) continue;
  // The same rule makes the tones here and in the picker; one that needs another stays yellow.
  const single = (e.skins ?? []).filter((s) => !Array.isArray(s.tone));
  const toned = single.length === 5 && single.every((s) => withTone(e.emoji, s.tone) === s.emoji);
  if (single.length && !toned) console.warn("No skin tones for", e.emoji, e.label);
  const words = (e.tags ?? []).filter((t) => !e.label.toLowerCase().split(/[\s:,-]+/).includes(t)).join(" ");
  const g = groups.get(e.group) ?? [];
  g.push(toned ? [e.emoji, e.label, words, 1] : [e.emoji, e.label, words]);
  groups.set(e.group, g);
}
const out = [...groups].sort(([a], [b]) => a - b).map(([, g]) => g);
writeFileSync(new URL("../src/lib/emoji/emoji-data.json", import.meta.url), `[\n${out.map((g) => `[\n${g.map((e) => JSON.stringify(e)).join(",\n")}\n]`).join(",\n")}\n]\n`);
console.log(out.map((g) => g.length).join(" + "));
