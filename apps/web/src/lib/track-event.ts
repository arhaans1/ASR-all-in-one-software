/** The largest custom-event body /api/track/event reads (name, a few details, the visitor's tracking). */
export const MAX_EVENT_BYTES = 8_192;

// Per-instance flood control for /api/track/event.
const hits = new Map<string, number[]>();
export function tooManyEvents(key: string, limit: number, now = Date.now()) {
  const recent = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  recent.push(now);
  hits.set(key, recent);
  if (hits.size > 10_000) hits.clear();
  return recent.length > limit;
}
