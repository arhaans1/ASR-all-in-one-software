import type { ActivityKind } from "@asr/core";

/**
 * The timeline's filter chips (docs/CONTACTS.md "Activity"), in order. "System" is deals and automations together;
 * "Changes" is the audit log (admins only). `?activity=` keeps the chosen one; the old keys still work.
 */
export const TIMELINE_FILTERS = [
  { key: "all", label: "All", kinds: [] },
  { key: "note", label: "Notes", kinds: ["note"] },
  { key: "message", label: "Messages", kinds: ["message"] },
  { key: "call", label: "Calls", kinds: ["call"] },
  { key: "task", label: "Tasks", kinds: ["task"] },
  { key: "meeting", label: "Meetings", kinds: ["appointment"] },
  { key: "form", label: "Forms", kinds: ["form"] },
  { key: "payment", label: "Payments", kinds: ["payment"] },
  { key: "system", label: "System", kinds: ["deal", "automation"] },
  { key: "changes", label: "Changes", kinds: [] },
] as const satisfies readonly { key: string; label: string; kinds: readonly ActivityKind[] }[];

export type TimelineFilter = (typeof TIMELINE_FILTERS)[number]["key"];

const ALIASES: Record<string, TimelineFilter> = { appointment: "meeting", deal: "system", automation: "system", history: "changes" };

export function parseTimelineFilter(raw: string | null | undefined, canSeeChanges: boolean): TimelineFilter {
  const key = (raw && (ALIASES[raw] ?? raw)) || "all";
  if (key === "changes" && !canSeeChanges) return "all";
  return TIMELINE_FILTERS.some((f) => f.key === key) ? (key as TimelineFilter) : "all";
}

export function timelineKinds(filter: TimelineFilter): ActivityKind[] | undefined {
  const f = TIMELINE_FILTERS.find((x) => x.key === filter);
  return f && f.kinds.length ? [...f.kinds] : undefined;
}

/** How many items each chip has, from the counts per kind. */
export function timelineCounts(byKind: Record<ActivityKind, number>): Record<TimelineFilter, number> {
  const out = {} as Record<TimelineFilter, number>;
  for (const f of TIMELINE_FILTERS) {
    out[f.key] = f.key === "all" ? Object.values(byKind).reduce((a, b) => a + b, 0) : f.kinds.reduce((a, k) => a + (byKind[k] ?? 0), 0);
  }
  return out;
}

export const TIMELINE_PAGE = 30;
