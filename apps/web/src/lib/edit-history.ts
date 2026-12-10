/**
 * Undo / redo for an editor whose whole state is one immutable value (the page editor's content).
 *
 * Every change records the value before it. Changes to the same field within MERGE_MS (typing in one heading, dragging
 * the colour picker) make one step, so Undo takes back the whole word rather than one letter.
 */
export const HISTORY_LIMIT = 100;
export const MERGE_MS = 1000;

export type EditHistory<T> = { past: T[]; future: T[]; lastKey: string | null; lastAt: number };

export function emptyHistory<T>(): EditHistory<T> {
  return { past: [], future: [], lastKey: null, lastAt: 0 };
}

/** Records `before` as an undo step for a change to `key` (null: a change that never merges, such as moving a section). */
export function recordChange<T>(h: EditHistory<T>, before: T, key: string | null, now: number): EditHistory<T> {
  if (key !== null && key === h.lastKey && now - h.lastAt < MERGE_MS && h.past.length) {
    return { ...h, future: [], lastAt: now };
  }
  const past = [...h.past, before];
  if (past.length > HISTORY_LIMIT) past.splice(0, past.length - HISTORY_LIMIT);
  return { past, future: [], lastKey: key, lastAt: now };
}

/** Steps back: the value to show and the history after it, or null when there is nothing to undo. */
export function undoStep<T>(h: EditHistory<T>, current: T): { value: T; history: EditHistory<T> } | null {
  const value = h.past.at(-1);
  if (value === undefined) return null;
  return { value, history: { past: h.past.slice(0, -1), future: [...h.future, current], lastKey: null, lastAt: 0 } };
}

export function redoStep<T>(h: EditHistory<T>, current: T): { value: T; history: EditHistory<T> } | null {
  const value = h.future.at(-1);
  if (value === undefined) return null;
  return { value, history: { past: [...h.past, current], future: h.future.slice(0, -1), lastKey: null, lastAt: 0 } };
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const differing = (a: Obj, b: Obj) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]);

/**
 * Which single field a change touched, for merging steps: "sections:<id>:<field>" for one field of one section,
 * "<key>.<field>" for one field of the theme, SEO or pop-up. Null when the change was structural (a section added,
 * removed or moved) or touched several fields, so it stays its own step. Relies on changes copying only the objects
 * they change, as the editor's updates do.
 */
export function changeKey(before: unknown, after: unknown): string | null {
  if (!isObj(before) || !isObj(after)) return null;
  const top = differing(before, after);
  if (top.length !== 1) return null;
  const k = top[0]!;
  const a = before[k];
  const b = after[k];
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return null;
    const ids = (xs: unknown[]) => xs.map((x) => (isObj(x) && typeof x.id === "string" ? x.id : null));
    const ia = ids(a);
    const ib = ids(b);
    if (ia.some((id, i) => id === null || id !== ib[i])) return null;
    const changed = a.map((x, i) => (x !== b[i] ? i : -1)).filter((i) => i >= 0);
    if (changed.length !== 1) return null;
    const i = changed[0]!;
    const fields = differing(a[i] as Obj, b[i] as Obj);
    return fields.length === 1 ? `${k}:${ia[i]}:${fields[0]}` : null;
  }
  if (isObj(a) && isObj(b)) {
    const fields = differing(a, b);
    return fields.length === 1 ? `${k}.${fields[0]}` : null;
  }
  return null;
}

/** Whether a key press belongs to a text box (its own undo) rather than the editor. */
export function isTextTarget(t: EventTarget | null): boolean {
  if (!t || typeof (t as { tagName?: unknown }).tagName !== "string") return false;
  const el = t as unknown as { tagName: string; isContentEditable?: boolean };
  return el.isContentEditable === true || ["INPUT", "TEXTAREA", "SELECT"].includes(el.tagName);
}
