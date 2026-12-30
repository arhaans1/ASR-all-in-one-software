/**
 * Puts spoken words into a message box at the cursor (over the selection, if any), with a space on either side where the
 * text needs one. `max` is the box's limit: what doesn't fit is left off at a word, and `cut` says so.
 */
export function insertSpoken(value: string, start: number, end: number, spoken: string, max: number): { value: string; caret: number; cut: boolean } {
  const from = Math.max(0, Math.min(start, end, value.length));
  const to = Math.min(value.length, Math.max(start, end, 0));
  const before = value.slice(0, from);
  const after = value.slice(to);
  let words = spoken.trim();
  if (!words) return { value, caret: to, cut: false };
  // Between formatting markers (*|*) they stay right next to them: a space there would undo the formatting.
  const opened = /(?:^|[\s([{"'“‘])[*_~]+$/u.test(before);
  const lead = before && !opened && !/[\s([{"'“‘]$/u.test(before) ? " " : "";
  const trail = after && !/^[*_~]+(?:$|[^\p{L}\p{N}*_~])/u.test(after) && !/^[\s.,!?;:)\]}"'”’।]/u.test(after) ? " " : "";
  const room = max - before.length - after.length - lead.length - trail.length;
  const cut = words.length > room;
  if (cut) {
    const fits = words.slice(0, Math.max(0, room));
    // Only whole words, unless there's just the one.
    words = (/\s/.test(words[fits.length] ?? " ") ? fits : fits.replace(/\s+\S*$/u, "")).trimEnd();
    if (!words) return { value, caret: to, cut: true };
  }
  const head = before + lead + words;
  return { value: head + trail + after, caret: head.length, cut };
}
