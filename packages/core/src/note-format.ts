/**
 * Team notes as plain text and as a document (docs/COMM-HUB.md "Team notes"). A note is stored as readable text with a
 * little Markdown, so older notes, the MCP tools and search keep working; the editor shows it as a document:
 *
 *   one line = one block, an empty line = an empty paragraph
 *   "- " and "1. " are lists (two spaces deeper = one level in), "# " to "### " headings
 *   "**bold**" (only around whole words, so a password like a**b stays as typed; <b>…</b> inside a word)
 *   "[text](address)" and plain addresses are links; "[address]()" is an address whose link was removed
 *
 * A backslash is written only where the text would otherwise read as one of these. Pure and browser-safe.
 */

/** `plain`: an address whose link someone removed, so it isn't made a link again. */
export type NoteRun = { text: string; bold?: boolean; href?: string; plain?: boolean };

/** The part of a Tiptap / ProseMirror document a note uses. */
export type NoteNode = {
  type: string;
  attrs?: Record<string, unknown>;
  content?: NoteNode[];
  text?: string;
  marks?: { type: string; attrs?: Record<string, unknown> }[];
};

/** A link that's safe to open: web, email and phone addresses only ("example.com" becomes https). Null for the rest. */
export function safeNoteHref(raw: string | null | undefined): string | null {
  const v = (raw ?? "").trim();
  if (!v || /[\u0000-\u001f]/.test(v)) return null;
  if (/^(mailto|tel):\S+$/i.test(v)) return v;
  if (/^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/.test(v)) return `mailto:${v}`;
  if (/^[\d.]+$/.test(v)) return null;
  const withScheme = /^https?:\/\//i.test(v) ? v : /^[a-z][a-z0-9+.-]*:/i.test(v) && !/^[^/:]+\.[^/:]+:\d+(\/|$)/.test(v) ? null : `https://${v.replace(/^\/\//, "")}`;
  if (!withScheme) return null;
  try {
    const u = new URL(withScheme);
    if (!/^https?:$/.test(u.protocol) || (!u.hostname.includes(".") && u.hostname !== "localhost")) return null;
    return withScheme.replace(/\s/g, "%20");
  } catch {
    return null;
  }
}

/** An address as it's written in "[text](address)": no spaces or brackets that would end it early. */
const writtenHref = (href: string) => href.replace(/\s/g, "%20").replace(/\(/g, "%28").replace(/\)/g, "%29");

const BARE_URL = /(?<![\w@./])(?:https?:\/\/|www\.)[^\s<>"]+/gi;

/** An address in running text without the full stop, comma or closing bracket after it. */
function trimUrl(url: string): string {
  let u = url;
  for (;;) {
    const last = u.at(-1)!;
    if (/[.,;:!?'*\]}]/.test(last) || (last === ")" && (u.match(/\(/g)?.length ?? 0) < (u.match(/\)/g)?.length ?? 0))) u = u.slice(0, -1);
    else return u;
  }
}

const same = (a: NoteRun, b: NoteRun) => !!a.bold === !!b.bold && (a.href ?? "") === (b.href ?? "") && !!a.plain === !!b.plain;
function push(out: NoteRun[], run: NoteRun) {
  if (!run.text) return;
  const clean: NoteRun = { text: run.text, ...(run.bold ? { bold: true } : {}), ...(run.href ? { href: run.href } : {}), ...(run.plain ? { plain: true } : {}) };
  const last = out.at(-1);
  if (last && same(last, clean)) last.text += clean.text;
  else out.push(clean);
}

/** Plain text with its bare addresses as links. */
function autolink(text: string, bold?: boolean): NoteRun[] {
  const out: NoteRun[] = [];
  let at = 0;
  for (const m of text.matchAll(BARE_URL)) {
    const url = trimUrl(m[0]);
    const href = safeNoteHref(url);
    if (!href || url.length < 6) continue;
    push(out, { text: text.slice(at, m.index), bold });
    push(out, { text: url, bold, href });
    at = m.index + url.length;
  }
  push(out, { text: text.slice(at), bold });
  return out;
}

/** Text with a removed link: its addresses stay plain, anything typed into it since is ordinary text. */
const unlinked = (text: string, bold?: boolean): NoteRun[] => autolink(text, bold).map((r) => ({ text: r.text, bold, plain: !!r.href }));

const UNLINKED = /^\[((?:\\.|[^\]\\])+)\]\(\)/;
const LINK = /^\[((?:\\.|[^\]\\])+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)/;
/** An address written in "[text](address)" says what it is, so "x[1](2)" stays as typed. */
const linkHref = (raw: string) => (/^(https?:\/\/|mailto:|tel:|www\.)/i.test(raw) ? safeNoteHref(raw) : null);
const ESCAPED = /^\\(\\*)(\*\*|\[|<\/?b>)/;
const WORD = /[\p{L}\p{N}_]/u;

/** One line's text, bold and links. */
export function parseNoteLine(line: string): NoteRun[] {
  const out: NoteRun[] = [];
  let bold: "**" | "<b>" | null = null;
  let plain = "";
  const flush = () => {
    for (const r of autolink(plain, !!bold)) push(out, r);
    plain = "";
  };
  const closes = (i: number) => {
    const before = line[i - 1];
    const after = line[i + 2];
    return !!before && !/\s/.test(before) && !(after && WORD.test(after));
  };
  let i = 0;
  while (i < line.length) {
    const rest = line.slice(i);
    const esc = rest[0] === "\\" ? ESCAPED.exec(rest) : null;
    if (esc) {
      plain += esc[1]! + esc[2]!;
      i += esc[0].length;
      continue;
    }
    if (rest.startsWith("**")) {
      if (bold === "**" && closes(i)) {
        flush();
        bold = null;
        i += 2;
        continue;
      }
      const prev = line[i - 1];
      const next = rest[2];
      if (!bold && next && !/[\s*]/.test(next) && !(prev && WORD.test(prev)) && hasClose(line, i + 2, closes)) {
        flush();
        bold = "**";
        i += 2;
        continue;
      }
    }
    if (!bold && rest.startsWith("<b>") && rest.indexOf("</b>") > 3) {
      flush();
      bold = "<b>";
      i += 3;
      continue;
    }
    if (bold === "<b>" && rest.startsWith("</b>")) {
      flush();
      bold = null;
      i += 4;
      continue;
    }
    if (rest[0] === "[") {
      const m = LINK.exec(rest);
      const href = m ? linkHref(m[2]!) : null;
      if (m && href) {
        flush();
        push(out, { text: m[1]!.replace(/\\(.)/g, "$1"), bold: !!bold, href });
        i += m[0].length;
        continue;
      }
      const off = UNLINKED.exec(rest);
      const address = off ? unlinked(off[1]!.replace(/\\(.)/g, "$1"), !!bold) : [];
      if (off && address.length === 1 && address[0]!.plain) {
        flush();
        push(out, address[0]!);
        i += off[0].length;
        continue;
      }
    }
    // An address is taken whole, so the ** or [ inside one is never read as bold or a link.
    const url = /^(?:https?:\/\/|www\.)/i.test(rest) && !(line[i - 1] && /[\w@./]/.test(line[i - 1]!)) ? trimUrl(/^[^\s<>"]+/.exec(rest)![0]) : "";
    if (url.length > 5) {
      plain += url;
      i += url.length;
      continue;
    }
    plain += rest[0];
    i += 1;
  }
  flush();
  return out;
}

function hasClose(line: string, from: number, closes: (i: number) => boolean): boolean {
  for (let j = line.indexOf("**", from + 1); j >= 0; j = line.indexOf("**", j + 1)) if (line[j - 1] !== "\\" && closes(j)) return true;
  return false;
}

/** Text with its links as parts: for a task's name, where "[draft](https://…)" and plain addresses open. No bold. */
export function noteLinkParts(text: string): { text: string; href?: string }[] {
  const out: NoteRun[] = [];
  let plain = "";
  const flush = () => {
    for (const r of autolink(plain)) push(out, r);
    plain = "";
  };
  let i = 0;
  while (i < text.length) {
    const m = text[i] === "[" ? LINK.exec(text.slice(i)) : null;
    const href = m ? linkHref(m[2]!) : null;
    if (m && href) {
      flush();
      push(out, { text: m[1]!.replace(/\\(.)/g, "$1"), href });
      i += m[0].length;
    } else plain += text[i++];
  }
  flush();
  return out;
}

/** What a line's runs become once written and read again: edge spaces out of bold, bare addresses as links. */
function normalRuns(runs: readonly NoteRun[]): NoteRun[] {
  const out: NoteRun[] = [];
  const list: NoteRun[] = [];
  for (const r of runs) {
    const href = r.href ? safeNoteHref(r.href) : null;
    const text = r.text.replace(/[\r\n]+/g, " ");
    if (r.plain && !href) for (const x of unlinked(text, r.bold)) push(list, x);
    else push(list, { text, bold: r.bold, ...(href ? { href: r.text === r.href || safeNoteHref(r.text) === href ? href : writtenHref(href) } : {}) });
  }
  for (let i = 0; i < list.length; ) {
    if (!list[i]!.bold) {
      const r = list[i++]!;
      if (r.href || r.plain) push(out, r);
      else for (const x of autolink(r.text)) push(out, x);
      continue;
    }
    let j = i;
    while (j < list.length && list[j]!.bold) j++;
    const group = list.slice(i, j).map((r) => ({ ...r }));
    i = j;
    let lead = "";
    let trail = "";
    while (group.length && !group[0]!.href && /^\s/.test(group[0]!.text)) {
      const ws = /^\s+/.exec(group[0]!.text)![0];
      lead += ws;
      group[0]!.text = group[0]!.text.slice(ws.length);
      if (!group[0]!.text) group.shift();
      else break;
    }
    while (group.length && !group.at(-1)!.href && /\s$/.test(group.at(-1)!.text)) {
      const last = group.at(-1)!;
      const ws = /\s+$/.exec(last.text)![0];
      trail = ws + trail;
      last.text = last.text.slice(0, -ws.length);
      if (!last.text) group.pop();
      else break;
    }
    push(out, { text: lead });
    for (const r of group) if (r.href || r.plain) push(out, r); else for (const x of autolink(r.text, true)) push(out, x);
    push(out, { text: trail });
  }
  return out;
}

type Style = { escape: boolean; tag: boolean };
function writeRuns(runs: readonly NoteRun[], { escape, tag }: Style): string {
  const plain = (t: string) => (escape ? t.replace(/\\*(\*\*|\[|<\/?b>)/g, "\\$&") : t);
  let s = "";
  let open = false;
  for (const r of runs) {
    if (!!r.bold !== open) {
      s += open ? (tag ? "</b>" : "**") : tag ? "<b>" : "**";
      open = !open;
    }
    if (r.plain) s += `[${r.text.replace(/[\\[\]]/g, "\\$&")}]()`;
    else if (!r.href) s += plain(r.text);
    else if (safeNoteHref(r.text) === r.href && /^(https?:\/\/|www\.)/i.test(r.text)) s += r.text;
    else s += `[${r.text.replace(/[\\[\]]/g, "\\$&")}](${writtenHref(r.href)})`;
  }
  return open ? s + (tag ? "</b>" : "**") : s;
}

/** A line's runs as text: without backslashes when it reads back the same, with them otherwise. */
export function writeNoteLine(input: readonly NoteRun[]): string {
  const runs = normalRuns(input);
  const want = JSON.stringify(runs);
  let s = "";
  for (const style of [{ escape: false, tag: false }, { escape: true, tag: false }, { escape: false, tag: true }, { escape: true, tag: true }]) {
    s = writeRuns(runs, style);
    if (JSON.stringify(parseNoteLine(s)) === want) return s;
  }
  return s;
}

const BULLET = /^([ \t]*)[-*•] (.*)$/;
const NUMBER = /^([ \t]*)(\d{1,3})[.)] (.*)$/;
const HEADING = /^(#{1,3}) (.*)$/;
const MARKER = /^\s*([-*•] |\d{1,3}[.)] )|^#{1,3} /;
const MARKER_ESCAPED = /^\\+(?:\s*(?:[-*•] |\d{1,3}[.)] )|#{1,3} )/;

const textNodes = (runs: NoteRun[]): NoteNode[] =>
  runs.map((r) => {
    const marks = [...(r.href ? [{ type: "link", attrs: { href: r.href } }] : []), ...(r.plain ? [{ type: "plainAddress" }] : []), ...(r.bold ? [{ type: "bold" }] : [])];
    return { type: "text", text: r.text, ...(marks.length ? { marks } : {}) };
  });
const block = (type: string, runs: NoteRun[], attrs?: Record<string, unknown>): NoteNode => ({ type, ...(attrs ? { attrs } : {}), ...(runs.length ? { content: textNodes(runs) } : {}) });

/** A saved note as the editor's document. */
export function noteToDoc(source: string): NoteNode {
  const content: NoteNode[] = [];
  /** The open lists, outermost first: their indent, the list and (numbered) the next number. */
  let lists: { indent: number; node: NoteNode; next: number }[] = [];
  const width = (ws: string) => ws.replace(/\t/g, "  ").length;
  for (const line of source.replace(/\r\n?/g, "\n").split("\n")) {
    const num = NUMBER.exec(line);
    const bullet = num ? null : BULLET.exec(line);
    if (num || bullet) {
      const indent = width((num ?? bullet)![1]!);
      const ordered = !!num;
      const n = ordered ? Number(num![2]) : 0;
      const text = ordered ? num![3]! : bullet![2]!;
      while (lists.length && indent < lists.at(-1)!.indent) lists.pop();
      let top = lists.at(-1);
      if (top && indent >= top.indent + 2) top = undefined;
      else if (top && ((top.node.type === "orderedList") !== ordered || (ordered && n !== top.next))) {
        lists.pop();
        top = undefined;
      }
      if (!top) {
        const node: NoteNode = ordered ? { type: "orderedList", attrs: { start: n }, content: [] } : { type: "bulletList", content: [] };
        const parent = lists.at(-1);
        (parent ? parent.node.content!.at(-1)!.content! : content).push(node);
        top = { indent, node, next: n };
        lists.push(top);
      }
      top.node.content!.push({ type: "listItem", content: [block("paragraph", parseNoteLine(text))] });
      top.next = n + 1;
      continue;
    }
    // A line indented under a list item goes on in that item.
    const open = lists.at(-1);
    if (open && line.trim() && width(/^[ \t]*/.exec(line)![0]) >= open.indent + 2) {
      const p = open.node.content!.at(-1)!.content![0]!;
      p.content = [...(p.content ?? []), { type: "hardBreak" }, ...textNodes(parseNoteLine(line.trim()))];
      continue;
    }
    lists = [];
    const h = HEADING.exec(line);
    if (h) content.push(block("heading", parseNoteLine(h[2]!), { level: h[1]!.length }));
    else content.push(block("paragraph", parseNoteLine(MARKER_ESCAPED.test(line) ? line.slice(1) : line)));
  }
  return { type: "doc", content };
}

/** A block's text, split where it has line breaks. */
function linesOf(node: NoteNode): NoteRun[][] {
  const lines: NoteRun[][] = [[]];
  for (const n of node.content ?? []) {
    if (n.type === "hardBreak") lines.push([]);
    else if (n.text) {
      const href = n.marks?.find((m) => m.type === "link")?.attrs?.href;
      lines.at(-1)!.push({ text: n.text, bold: n.marks?.some((m) => m.type === "bold"), ...(typeof href === "string" ? { href } : {}), ...(n.marks?.some((m) => m.type === "plainAddress") ? { plain: true } : {}) });
    }
  }
  return lines;
}

/** The editor's document as the text that's saved. */
export function docToNote(doc: NoteNode): string {
  const out: string[] = [];
  const paragraph = (runs: NoteRun[]) => {
    const s = writeNoteLine(runs);
    out.push(MARKER.test(s) || MARKER_ESCAPED.test(s) ? `\\${s}` : s);
  };
  const list = (node: NoteNode, depth: number) => {
    let n = Number(node.attrs?.start ?? 1);
    for (const item of node.content ?? []) {
      const pad = "  ".repeat(depth);
      const mark = node.type === "orderedList" ? `${n++}. ` : "- ";
      const lines: string[] = [];
      const nested: NoteNode[] = [];
      for (const child of item.content ?? []) {
        if (child.type === "bulletList" || child.type === "orderedList") nested.push(child);
        else lines.push(...linesOf(child).map(writeNoteLine));
      }
      out.push(`${pad}${mark}${lines[0] ?? ""}`);
      for (const l of lines.slice(1)) if (l.trim()) out.push(`${pad}  ${l}`);
      for (const child of nested) list(child, depth + 1);
    }
  };
  for (const node of doc.content ?? []) {
    if (node.type === "bulletList" || node.type === "orderedList") list(node, 0);
    else if (node.type === "heading") {
      const level = Math.min(3, Math.max(1, Number(node.attrs?.level ?? 1)));
      const lines = linesOf(node);
      out.push(`${"#".repeat(level)} ${writeNoteLine(lines[0]!)}`);
      lines.slice(1).forEach(paragraph);
    } else linesOf(node).forEach(paragraph);
  }
  return out.join("\n");
}
