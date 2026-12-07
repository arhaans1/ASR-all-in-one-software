/** How often a task repeats (docs/CONTACTS.md "Recurring tasks"). Safe to import in the browser. */
export const TASK_REPEAT_UNITS = ["days", "weeks", "months", "years"] as const;
export type TaskRepeatUnit = (typeof TASK_REPEAT_UNITS)[number];

/** The choices offered in the task form, as "<every>:<unit>" ("" = doesn't repeat). */
export const TASK_REPEATS: { value: string; label: string }[] = [
  { value: "", label: "Doesn't repeat" },
  { value: "1:days", label: "Every day" },
  { value: "1:weeks", label: "Every week" },
  { value: "2:weeks", label: "Every 2 weeks" },
  { value: "1:months", label: "Every month" },
  { value: "3:months", label: "Every 3 months" },
  { value: "6:months", label: "Every 6 months" },
  { value: "1:years", label: "Every year" },
];

/** "2:weeks" → { every: 2, unit: "weeks" }; "" → null; anything else → undefined (not valid). */
export function parseTaskRepeat(value: string | null | undefined): { every: number; unit: TaskRepeatUnit } | null | undefined {
  const v = (value ?? "").trim();
  if (!v) return null;
  const m = /^(\d{1,3}):(days|weeks|months|years)$/.exec(v);
  if (!m) return undefined;
  const every = Number(m[1]);
  return every >= 1 && every <= 365 ? { every, unit: m[2] as TaskRepeatUnit } : undefined;
}

export const taskRepeatValue = (every: number | null, unit: string | null) => (every && unit ? `${every}:${unit}` : "");

/** "Repeats every week", "Repeats every 3 months"; "" when it doesn't repeat. */
export function taskRepeatLabel(every: number | null, unit: string | null): string {
  if (!every || !unit) return "";
  return every === 1 ? `Repeats every ${unit.replace(/s$/, "")}` : `Repeats every ${every} ${unit}`;
}
