import type { StudentEngagement } from "@asr/core";

const n = (count: number, word: string) => `${count.toLocaleString("en-IN")} ${word}${count === 1 ? "" : "s"}`;

/**
 * How far the member is to their next level (docs/COMMUNITY.md "Levels"), however it unlocks: its points, each of its
 * steps and its programme count as one part each. `points` is the total on screen (a check-in shows before a refresh).
 */
export function levelProgress(e: Pick<StudentEngagement, "next_level" | "level_from">, points: number): { pct: number; text: string } {
  const next = e.next_level;
  if (!next) return { pct: 100, text: "Top level. Amazing!" };
  const mode = next.unlock_mode ?? "points";
  const need = next.min_points ?? next.at;
  const parts: number[] = [];
  const left: string[] = [];
  if (mode !== "steps") {
    // From where this level starts; a level reached by steps may start above the next one's points.
    const from = (e.level_from ?? 0) < need ? (e.level_from ?? 0) : 0;
    parts.push(need <= from ? 1 : Math.min(1, Math.max(0, (points - from) / (need - from))));
    if (points < need) left.push(n(need - points, "point"));
  }
  if (mode !== "points") {
    const steps = next.steps ?? [];
    for (const s of steps) parts.push(s.done ? 1 : 0);
    const todo = steps.filter((s) => !s.done).length;
    if (todo) left.push(n(todo, "step"));
  }
  if (next.tier) parts.push(next.tier.held ? 1 : 0);
  const name = next.name && next.name !== `Level ${next.level}` ? ` (${next.name})` : "";
  const to = `level ${next.level}${name}`;
  const pct = parts.length ? Math.round((parts.reduce((a, b) => a + b, 0) / parts.length) * 100) : 0;
  const locked = next.tier && !next.tier.held ? next.tier.name : null;
  if (!left.length) return { pct, text: locked ? `Join ${locked} to reach ${to}` : `Almost there: ${to} is next` };
  return { pct, text: `${left.join(" and ")} to ${to}${locked ? `, with ${locked}` : ""}` };
}
