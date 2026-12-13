/** Watch time (docs/COURSES.md "Watch time") as "1h 5m", "12m" or "40s"; "—" for none. */
export function watchTime(seconds: number) {
  if (!seconds) return "—";
  if (seconds < 60) return `${seconds}s`;
  const m = Math.round(seconds / 60);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
