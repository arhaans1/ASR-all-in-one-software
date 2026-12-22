/** The feed's right rail (browser-safe; docs/COMMUNITY.md "Right rail"): which boxes show, and in what order. */
export const RAIL_BOXES = ["about", "leaderboard", "learning", "groups", "events", "checklist"] as const;
export type RailBox = (typeof RAIL_BOXES)[number];
export const RAIL_BOX_LABELS: Record<RailBox, string> = {
  about: "About this community",
  leaderboard: "Leaderboard",
  learning: "Continue learning",
  groups: "Your groups",
  events: "Upcoming events",
  checklist: "First-week checklist",
};
export type RailItem = { key: RailBox; show: boolean };

/**
 * The rail in full from what was saved: the saved boxes in their order, then any left out (a box added later, or never
 * saved) in the default order, shown. Anything unknown or twice is dropped.
 */
export function railItems(saved: unknown): RailItem[] {
  const out: RailItem[] = [];
  const add = (key: unknown, show: boolean) => {
    if ((RAIL_BOXES as readonly unknown[]).includes(key) && !out.some((x) => x.key === key)) out.push({ key: key as RailBox, show });
  };
  if (Array.isArray(saved)) for (const x of saved) add((x as RailItem | null)?.key, (x as RailItem | null)?.show !== false);
  for (const key of RAIL_BOXES) add(key, true);
  return out;
}

export type RailChange = { order?: RailBox[]; show?: RailBox[]; hide?: RailBox[] };

/** Some boxes shown, hidden or moved to the top in that order; every other box stays as it is and keeps its place. */
export function changeRail(saved: unknown, change: RailChange): RailItem[] {
  const now = railItems(saved);
  const order = change.order ?? [];
  const first = railItems(order.map((key) => ({ key, show: now.find((x) => x.key === key)?.show ?? true }))).slice(0, new Set(order).size);
  return [...first, ...now.filter((x) => !order.includes(x.key))].map((x) => ({ ...x, show: change.show?.includes(x.key) ? true : change.hide?.includes(x.key) ? false : x.show }));
}
