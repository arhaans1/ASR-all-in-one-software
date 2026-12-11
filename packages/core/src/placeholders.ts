import { TEMPLATES } from "./funnel-templates";
import { parseFunnelSettings, PLACEHOLDER } from "./funnel-settings";
import { UserFacingError } from "./errors";

/**
 * Placeholder copy: "[EDIT]" markers and the [bracket placeholders] the funnel templates ship with ("[Headline: the
 * result you help people get]", "[Reminder subject]"…), plus a few common hand-written ones ("[Insert link]", "[Your
 * name]"). Messages holding any are never sent, an automation can't be turned on while a step holds one, and a funnel
 * can't go live while its pages or messages hold one. Brackets that aren't placeholders ("[FREE]" in a subject line,
 * "[1]", markdown links "[text](url)") are left alone: only the exact template strings and the patterns below count.
 */

const BRACKET = /\[([^[\]\n]{1,160})\](?!\()/g;
const GENERIC = /^(insert|replace|placeholder|todo|tbd|your (name|full name|business|business name|company|company name|brand|link|email|phone|number|offer|product|website|logo|city|price))\b/i;

let templateMarks: Set<string> | null = null;

function strings(value: unknown, out: string[]) {
  if (typeof value === "string") out.push(value);
  else if (Array.isArray(value)) for (const v of value) strings(v, out);
  else if (value && typeof value === "object") for (const v of Object.values(value)) strings(v, out);
  return out;
}

function scan(text: string, keep: (inner: string) => boolean, out: Set<string>) {
  for (const m of text.matchAll(BRACKET)) if (keep(m[1]!)) out.add(m[0]);
}

/** Every [bracket] string the funnel templates put in pages and messages (built once). */
function templatePlaceholders(): Set<string> {
  if (templateMarks) return templateMarks;
  const out = new Set<string>([PLACEHOLDER]);
  const ids = { subAccountId: "00000000-0000-0000-0000-000000000000", pipelineId: null, stages: {}, webinarId: null, forms: {}, pagePaths: {} };
  for (const t of Object.values(TEMPLATES)) {
    if (!t) continue;
    let ctx;
    try {
      ctx = { funnelName: "Funnel", settings: parseFunnelSettings({ ...t.defaults(new Date()), type: t.type }), ids };
    } catch {
      continue;
    }
    const texts: string[] = [];
    for (const s of t.steps) {
      try {
        if (s.page) strings(s.page(ctx), texts);
      } catch {
        /* a builder that needs more context: its strings are still caught by the generic patterns */
      }
    }
    for (const w of t.workflows) {
      try {
        strings(w.build(ctx).steps, texts);
      } catch {
        /* as above */
      }
    }
    // Only bracket text that reads like copy to replace: starts with a capital or "[" + a merge tag, never code like "[T.registered]".
    for (const text of texts) scan(text, (inner) => /^[A-Z"“'‘{]/.test(inner) && !/^[A-Z][A-Za-z]*\.[a-z]/.test(inner), out);
  }
  templateMarks = out;
  return out;
}

function isPlaceholder(mark: string, known: Set<string>) {
  return known.has(mark) || GENERIC.test(mark.slice(1, -1).trim());
}

/** The placeholder strings left anywhere in `value` (any text, a step, a page's content), each once, in order. */
export function findPlaceholders(value: unknown): string[] {
  const known = templatePlaceholders();
  const found = new Set<string>();
  for (const text of strings(value, [])) {
    if (!text.includes("[")) continue;
    for (const m of text.matchAll(BRACKET)) if (isPlaceholder(m[0], known)) found.add(m[0]);
  }
  return [...found];
}

/** "[EDIT]", "[Point 1]" and 3 more: a short list for messages. */
export function listPlaceholders(marks: string[], max = 3): string {
  const shown = marks.slice(0, max).map((m) => (m.length > 48 ? `${m.slice(0, 45)}…]` : m));
  return marks.length > max ? `${shown.join(", ")} and ${marks.length - max} more` : shown.join(", ");
}

/** Refuses to send a message (subject and body) that still holds placeholder copy. */
export function assertNoPlaceholders(...texts: (string | null | undefined | unknown)[]) {
  const marks = findPlaceholders(texts);
  if (marks.length) throw new UserFacingError(`This message still has placeholder text: ${listPlaceholders(marks)}. Replace it with your own words before sending.`);
}
