/**
 * Bold, italic, underline and strikethrough in chat messages (docs/COMM-HUB.md "Formatting"). People type markers, as in
 * WhatsApp: *bold*, _italic_, ~strike~, and __underline__. They're read once, when a message is sent: what's stored is the
 * plain text without them plus where the formatting is, so previews, pushes, search and every older message stay plain text
 * and there's never any HTML. Safe for the browser.
 */
export const CHAT_MARKS = { b: "*", u: "__", i: "_", s: "~" } as const;
export type ChatMark = keyof typeof CHAT_MARKS;
/** Formatted text from `s` up to `e` (in JavaScript's string positions). */
export type ChatFormatRange = { s: number; e: number; k: ChatMark };
export type ChatFormat = ChatFormatRange[];
export type FormattedText = { body: string; format: ChatFormat | null };

export const CHAT_FORMAT_MAX = 500;
/** A link's address, which is never read for markers. */
export const CHAT_URL_RE = /(https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]])/g;
const WORD = /[\p{L}\p{M}\p{N}]/u;
const isWord = (c: string | undefined) => !!c && WORD.test(c);
const isSpace = (c: string | undefined) => !c || /\s/.test(c);
/** The whole character before a position (an emoji is two). */
const before = (t: string, i: number) => (i > 0 ? ([...t.slice(Math.max(0, i - 2), i)].at(-1) ?? undefined) : undefined);
const after = (t: string, i: number) => (i < t.length ? String.fromCodePoint(t.codePointAt(i)!) : undefined);

type Marker = { at: number; len: number; k: ChatMark; run: number };

/** The pairs of markers in one line. A marker opens at the start of a word and closes at the end of one, as in WhatsApp: 2*3*4 and snake_case stay as typed. */
function pairs(text: string, from: number, to: number, skip: (i: number) => number): [Marker, Marker][] {
  const found: [Marker, Marker][] = [];
  let open: Marker[] = [];
  for (let i = from; i < to; ) {
    const past = skip(i);
    if (past > i) {
      i = past;
      continue;
    }
    const c = text[i]!;
    if (c !== "*" && c !== "_" && c !== "~") {
      i++;
      continue;
    }
    let end = i + 1;
    // Only underscores mean something else in twos (underline) and threes (both).
    while (c === "_" && end < to && text[end] === "_") end++;
    const n = end - i;
    const kinds: ChatMark[] = c === "*" ? ["b"] : c === "~" ? ["s"] : n === 1 ? ["i"] : n === 2 ? ["u"] : n === 3 ? ["u", "i"] : [];
    const prev = i > from ? before(text, i) : undefined;
    const next = end < to ? after(text, end) : undefined;
    // Closes first, the innermost one first.
    let rest = kinds;
    let at = i;
    if (!isSpace(prev) && !isWord(next)) {
      const closing = open.filter((o) => kinds.includes(o.k) && o.at + o.len < i).reverse();
      for (const o of closing) {
        const mine = open.indexOf(o);
        if (mine < 0) continue;
        found.push([o, { at, len: o.len, k: o.k, run: i }]);
        at += o.len;
        // What was opened inside and not closed is just text; what opened in the same breath may still close.
        open = open.filter((x, j) => x !== o && (j < mine || x.run === o.run));
        rest = rest.filter((k) => k !== o.k);
      }
    }
    if (rest.length && rest.length === kinds.length && !isSpace(next) && !isWord(prev)) {
      for (const k of rest) {
        const len = CHAT_MARKS[k].length;
        if (!open.some((o) => o.k === k)) open.push({ at, len, k, run: i });
        at += len;
      }
    }
    i = end;
  }
  return found;
}

/** Reads what was typed: the text without its markers, and where the formatting is (null: none). */
export function parseChatFormat(typed: string): FormattedText {
  const text = typed.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, ""); // as the database trims it, so the positions fit
  if (!/[*_~]/.test(text)) return { body: text, format: null };
  const links = [...text.matchAll(CHAT_URL_RE)].map((m) => ({ from: m.index, to: m.index + m[0].replace(/[*_~]+$/, "").length }));
  const skip = (i: number) => links.find((l) => i >= l.from && i < l.to)?.to ?? i;
  const all: [Marker, Marker][] = [];
  for (let from = 0; from <= text.length; ) {
    const nl = text.indexOf("\n", from);
    const to = nl < 0 ? text.length : nl;
    all.push(...pairs(text, from, to, skip));
    from = to + 1;
  }
  if (!all.length || all.length > CHAT_FORMAT_MAX) return { body: text, format: null };
  const cuts = all.flat().sort((a, b) => a.at - b.at);
  let body = "";
  let from = 0;
  const place = new Map<Marker, number>();
  for (const m of cuts) {
    body += text.slice(from, m.at);
    place.set(m, body.length);
    from = m.at + m.len;
  }
  body += text.slice(from);
  const format = all.map(([o, c]) => ({ s: place.get(o)!, e: place.get(c)!, k: o.k })).filter((r) => r.e > r.s);
  return { body, format: format.length ? order(format) : null };
}

const RANK: ChatMark[] = ["b", "s", "u", "i"];
const order = (f: ChatFormat) => [...f].sort((a, b) => a.s - b.s || b.e - a.e || RANK.indexOf(a.k) - RANK.indexOf(b.k));

/** The message as it's typed, markers and all, to edit it. */
export function typedChatFormat({ body, format }: { body: string; format?: ChatFormat | null }): string {
  const list = order(cleanChatFormat(format, body.length));
  if (!list.length) return body;
  let out = "";
  const open: ChatFormatRange[] = [];
  const points = [...new Set(list.flatMap((r) => [r.s, r.e]))].sort((a, b) => a - b);
  let from = 0;
  for (const at of points) {
    out += body.slice(from, at);
    from = at;
    while (open.length && open.at(-1)!.e <= at) out += CHAT_MARKS[open.pop()!.k];
    for (const r of list) {
      if (r.s !== at) continue;
      out += CHAT_MARKS[r.k];
      open.push(r);
    }
  }
  return out + body.slice(from);
}

/** Only ranges that make sense for a text this long: whatever was stored, this is all a screen ever sees. */
export function cleanChatFormat(format: unknown, length: number): ChatFormat {
  if (!Array.isArray(format)) return [];
  return format
    .slice(0, CHAT_FORMAT_MAX)
    .filter((r): r is ChatFormatRange => !!r && typeof r === "object" && Object.hasOwn(CHAT_MARKS, (r as ChatFormatRange).k) && Number.isInteger((r as ChatFormatRange).s) && Number.isInteger((r as ChatFormatRange).e) && (r as ChatFormatRange).s >= 0)
    .map((r) => ({ s: r.s, e: Math.min(r.e, length), k: r.k }))
    .filter((r) => r.e > r.s);
}

/** The text cut where its formatting changes, in order: one piece with no marks when there's none. */
export function chatPieces(body: string, format: ChatFormat | null | undefined): { from: number; text: string; marks: ChatMark[] }[] {
  if (!body) return [];
  const list = cleanChatFormat(format, body.length);
  const points = [...new Set([0, body.length, ...list.flatMap((r) => [r.s, r.e])])].sort((a, b) => a - b);
  return points.slice(0, -1).map((from, i) => ({
    from,
    text: body.slice(from, points[i + 1]),
    marks: (Object.keys(CHAT_MARKS) as ChatMark[]).filter((k) => list.some((r) => r.k === k && r.s <= from && r.e > from)),
  }));
}

/** The start of a message on one line, for a quote, with the formatting that's still in it. */
export function shortChatText({ body, format }: { body: string; format?: ChatFormat | null }, max: number): FormattedText {
  // Where each position of the text ends up.
  const place = new Array<number>(body.length + 1).fill(0);
  let line = "";
  for (let i = 0; i < body.length; i++) {
    place[i] = line.length;
    if (!/\s/.test(body[i]!)) line += body[i];
    else if (line && !line.endsWith(" ")) line += " ";
  }
  place[body.length] = line.length;
  line = line.trimEnd();
  const chars = [...line];
  const cut = chars.length > max;
  if (cut) line = chars.slice(0, max).join("");
  const kept = cleanChatFormat(cleanChatFormat(format, body.length).map((r) => ({ ...r, s: place[r.s]!, e: place[r.e]! })), line.length);
  return { body: cut ? `${line}…` : line, format: kept.length ? kept : null };
}

/**
 * A toolbar button or shortcut on a message box: puts markers around the selection, or takes them off again. The
 * selection grows to whole words and leaves out spaces at its ends (markers only count there), and each line gets its own.
 * With nothing selected, a pair of markers around the cursor (or, right before the closing one, past it).
 * The answer is one replacement in the box, so it's one step to undo.
 */
export function toggleChatMark(value: string, start: number, end: number, k: ChatMark): { from: number; to: number; text: string; start: number; end: number } {
  const mark = CHAT_MARKS[k];
  const n = mark.length;
  /** Whether this mark (not another of the same characters) sits right before `at`, and right after. */
  const left = (at: number) => value.slice(at - n, at) === mark && at >= n && fits(run(value, at, -1), k);
  const right = (at: number) => value.slice(at, at + n) === mark && fits(run(value, at, 1), k);
  if (start === end) {
    if (left(start) && right(start)) return { from: start - n, to: start + n, text: "", start: start - n, end: start - n };
    if (right(start) && !isSpace(before(value, start))) return { from: start, to: start, text: "", start: start + n, end: start + n };
    if (!isWord(before(value, start)) && !isWord(after(value, start))) return { from: start, to: start, text: mark + mark, start: start + n, end: start + n };
  }
  let [s, e] = [start, end];
  while (s < e && isSpace(value[s])) s++;
  while (e > s && isSpace(value[e - 1])) e--;
  while (isWord(before(value, s)) && (s < e ? isWord(after(value, s)) : true)) s -= before(value, s)!.length;
  while (isWord(after(value, e)) && isWord(before(value, e))) e += after(value, e)!.length;
  if (s === e) return { from: start, to: end, text: value.slice(start, end), start, end };
  // On already: off.
  const picked = value.slice(s, e);
  if (left(s) && right(e)) return { from: s - n, to: e + n, text: picked, start: s - n, end: e - n };
  if (!picked.includes("\n") && picked.length > 2 * n && picked.startsWith(mark) && picked.endsWith(mark) && fits(run(value, s, 1), k) && fits(run(value, e, -1), k)) {
    const inner = picked.slice(n, -n);
    return { from: s, to: e, text: inner, start: s, end: s + inner.length };
  }
  const text = picked.replace(/[^\n]+/g, (l) => l.replace(/^(\s*)(.*?)(\s*)$/su, (_, a: string, m: string, z: string) => (m ? a + mark + m + mark + z : l)));
  const one = !picked.includes("\n");
  return { from: s, to: e, text, start: one ? s + n : s, end: one ? s + n + picked.length : s + text.length };
}
/** How many of the same marker character stand together at a position, looking one way. */
function run(value: string, at: number, way: 1 | -1): number {
  const c = way > 0 ? value[at] : value[at - 1];
  let len = 0;
  while (value[way > 0 ? at + len : at - 1 - len] === c && c !== undefined) len++;
  return len;
}
/** _ is italic, __ underline, ___ both. */
const fits = (len: number, k: ChatMark) => (k === "i" ? len === 1 || len === 3 : k === "u" ? len === 2 || len === 3 : true);

/** One emoji: a flag, a keycap, or a picture with its skin tone, tags (England's flag) and joined parts (families). */
const PICTURE = String.raw`(?:\p{Emoji_Presentation}|\p{Extended_Pictographic}(?=[\uFE0F\u{1F3FB}-\u{1F3FF}]))\uFE0F?\p{Emoji_Modifier}?[\u{E0020}-\u{E007F}]*`;
const ONLY_EMOJI = new RegExp(String.raw`^(?:(?:\p{RI}\p{RI}|[0-9#*]\uFE0F?\u20E3|${PICTURE}(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)\s*){1,3}$`, "u");
const EACH_EMOJI = new RegExp(String.raw`\p{RI}\p{RI}|[0-9#*]\uFE0F?\u20E3|${PICTURE}(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*`, "gu");
/** How many emojis a message is, when it's nothing but one to three of them (shown large, without a bubble); else 0. */
export function onlyEmojis(body: string): 0 | 1 | 2 | 3 {
  const text = body.trim();
  if (!text || text.length > 80 || !ONLY_EMOJI.test(text)) return 0;
  return Math.min(3, text.match(EACH_EMOJI)?.length ?? 0) as 0 | 1 | 2 | 3;
}
