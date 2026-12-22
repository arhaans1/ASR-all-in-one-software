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
