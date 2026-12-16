import { nodeLabel } from "./catalog";
import { readContentV2, stableJson } from "./ops";
import { richTextToPlain } from "./rich-text";
import type { PageNode } from "./types";

/**
 * What changed between two versions of a page (docs/FUNNELS.md "Version history" → "What changed"): parts added,
 * removed, moved and changed (which settings, and the words before and after), and the page's own settings. Parts are
 * matched by id, which every version of a page keeps; older section pages are read as a tree first, the same way the
 * builder opens them. Website (HTML) pages are compared as a whole.
 */

export type DiffPart = { id: string; type: string; label: string; text?: string };
export type ChangedPart = DiffPart & {
  /** Settings that changed: `heading`, `style.color`, `mobile: style.fontSize`, `hidden on mobile`, `name`… */
  keys: string[];
  /** Its words before and after, when they changed. */
  before?: string;
  after?: string;
};
export type PageDiff = {
  kind: "tree" | "html";
  same: boolean;
  added: DiffPart[];
  removed: DiffPart[];
  moved: (DiffPart & { from: string | null; to: string | null })[];
  changed: ChangedPart[];
  /** The page's own settings that changed: "Title", "Look: primaryColor", "SEO: description", "Custom CSS", "Pop-ups"… */
  page: string[];
  /** HTML pages: their size before and after, in characters. */
  html?: { before: number; after: number };
};

type Place = { node: PageNode; parent: string | null; index: number };

const MAX_LIST = 200;

function index(root: readonly PageNode[]): Map<string, Place> {
  const out = new Map<string, Place>();
  const visit = (nodes: readonly PageNode[], parent: string | null) =>
    nodes.forEach((n, i) => {
      out.set(n.id, { node: n, parent, index: i });
      if (n.children?.length) visit(n.children, n.id);
    });
  visit(root, null);
  return out;
}

/** A short line of a part's own words. */
export function partText(n: PageNode): string | undefined {
  const p = n.props;
  const t = typeof p.text === "string" ? p.text : typeof p.label === "string" ? p.label : typeof p.html === "string" ? richTextToPlain(p.html) : typeof p.heading === "string" ? p.heading : typeof p.title === "string" ? p.title : undefined;
  const line = t?.replace(/\s+/g, " ").trim();
  return line ? line.slice(0, 120) : undefined;
}

const part = (n: PageNode): DiffPart => {
  const text = partText(n);
  return { id: n.id, type: n.type, label: nodeLabel(n), ...(text ? { text } : {}) };
};

/** Keys of two objects whose values differ; one level into plain objects (`style.color`). */
function changedKeys(a: Record<string, unknown> = {}, b: Record<string, unknown> = {}, prefix = ""): string[] {
  const out: string[] = [];
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const x = a[k];
    const y = b[k];
    if (stableJson(x) === stableJson(y)) continue;
    const plain = (v: unknown) => !!v && typeof v === "object" && !Array.isArray(v);
    if (!prefix && (plain(x) || plain(y)) && (x === undefined || plain(x)) && (y === undefined || plain(y))) out.push(...changedKeys(x as Record<string, unknown>, y as Record<string, unknown>, `${k}.`));
    else out.push(prefix + k);
  }
  return out;
}

function nodeChanges(a: PageNode, b: PageNode): string[] {
  const keys = changedKeys(a.props, b.props);
  for (const d of ["tablet", "mobile"] as const) for (const k of changedKeys(a.responsive?.[d], b.responsive?.[d])) keys.push(`${d}: ${k}`);
  for (const d of ["desktop", "tablet", "mobile"] as const) if (!!a.hidden?.[d] !== !!b.hidden?.[d]) keys.push(`${b.hidden?.[d] ? "hidden" : "shown"} on ${d}`);
  if ((a.name ?? "") !== (b.name ?? "")) keys.push("name");
  if ((a.css ?? "") !== (b.css ?? "")) keys.push("CSS");
  if ((a.globalId ?? "") !== (b.globalId ?? "")) keys.push(b.globalId ? "made global" : "unlinked from its global section");
  return keys;
}

/** Of the parts in `seq` (positions in the older order), those not in its longest increasing run: the ones that moved. */
function outOfOrder(seq: { id: string; at: number }[]): Set<string> {
  const tails: number[] = [];
  const prev: number[] = new Array(seq.length).fill(-1);
  for (let i = 0; i < seq.length; i++) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (seq[tails[mid]!]!.at < seq[i]!.at) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0) prev[i] = tails[lo - 1]!;
    tails[lo] = i;
  }
  const keep = new Set<string>();
  for (let i = tails.length ? tails[tails.length - 1]! : -1; i >= 0; i = prev[i]!) keep.add(seq[i]!.id);
  return new Set(seq.map((s) => s.id).filter((id) => !keep.has(id)));
}

const PAGE_LABELS: Record<string, string> = { theme: "Look", seo: "SEO", customCss: "Custom CSS", popups: "Pop-ups", popup: "Pop-ups", headCode: "Tracking code", bodyCode: "Tracking code" };
const NOT_PAGE_SETTINGS = new Set(["version", "root", "sections", "html"]);

function pageChanges(a: Record<string, unknown>, b: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const k of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    if (NOT_PAGE_SETTINGS.has(k) || stableJson(a[k]) === stableJson(b[k])) continue;
    const label = PAGE_LABELS[k] ?? k;
    const x = a[k];
    const y = b[k];
    if ((k === "theme" || k === "seo") && (x === undefined || typeof x === "object") && (y === undefined || typeof y === "object")) {
      for (const sub of changedKeys(x as Record<string, unknown>, y as Record<string, unknown>)) out.add(`${label}: ${sub}`);
    } else out.add(label);
  }
  return [...out];
}

/** What changed from page content `a` (older) to `b` (newer). `titles`: the page's title in each, when known. */
export function diffPages(a: unknown, b: unknown, titles?: { before?: string | null; after?: string | null }): PageDiff {
  const page: string[] = [];
  if (titles && (titles.before ?? "") !== (titles.after ?? "")) page.push("Title");
  const html = (v: unknown) => (v && typeof v === "object" && typeof (v as { html?: unknown }).html === "string" ? (v as { html: string }).html : null);
  const ha = html(a);
  const hb = html(b);
  if (ha !== null || hb !== null) {
    const changedHtml = ha !== hb;
    const rest = pageChanges((a ?? {}) as Record<string, unknown>, (b ?? {}) as Record<string, unknown>);
    return { kind: "html", same: !changedHtml && !rest.length && !page.length, added: [], removed: [], moved: [], changed: [], page: [...page, ...(changedHtml ? ["HTML"] : []), ...rest], html: { before: ha?.length ?? 0, after: hb?.length ?? 0 } };
  }
  const ca = readContentV2(a);
  const cb = readContentV2(b);
  const ia = index(ca.root);
  const ib = index(cb.root);
  const added: DiffPart[] = [];
  const removed: DiffPart[] = [];
  const moved: PageDiff["moved"] = [];
  const changed: ChangedPart[] = [];
  // Added / removed: only the topmost (a part inside an added section is part of it).
  for (const [id, p] of ib) if (!ia.has(id) && !(p.parent && !ia.has(p.parent))) added.push(part(p.node));
  for (const [id, p] of ia) if (!ib.has(id) && !(p.parent && !ib.has(p.parent))) removed.push(part(p.node));
  // Moved: to another parent, or out of order among the neighbours both versions have.
  const label = (id: string | null, at: Map<string, Place>) => (id ? nodeLabel(at.get(id)!.node) : null);
  const byParent = new Map<string | null, { id: string; at: number }[]>();
  for (const [id, p] of ib) {
    const old = ia.get(id);
    if (!old) continue;
    if (old.parent !== p.parent) moved.push({ ...part(p.node), from: label(old.parent, ia), to: label(p.parent, ib) });
    else {
      const list = byParent.get(p.parent) ?? [];
      list.push({ id, at: old.index });
      byParent.set(p.parent, list);
    }
  }
  for (const [parent, list] of byParent) {
    list.sort((x, y) => ib.get(x.id)!.index - ib.get(y.id)!.index);
    for (const id of outOfOrder(list)) moved.push({ ...part(ib.get(id)!.node), from: label(parent, ib), to: label(parent, ib) });
  }
  // Changed: its own settings (not what's inside it).
  for (const [id, p] of ib) {
    const old = ia.get(id);
    if (!old) continue;
    const keys = nodeChanges(old.node, p.node);
    if (!keys.length) continue;
    const before = partText(old.node);
    const after = partText(p.node);
    changed.push({ ...part(p.node), keys, ...(before !== after ? { before: before ?? "", after: after ?? "" } : {}) });
  }
  page.push(...pageChanges(ca as unknown as Record<string, unknown>, cb as unknown as Record<string, unknown>));
  const cap = <T,>(l: T[]) => l.slice(0, MAX_LIST);
  return {
    kind: "tree",
    same: !added.length && !removed.length && !moved.length && !changed.length && !page.length,
    added: cap(added),
    removed: cap(removed),
    moved: cap(moved),
    changed: cap(changed),
    page,
  };
}
