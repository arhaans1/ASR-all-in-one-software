/** Community points and levels (browser-safe; docs/COURSES.md "Points and levels"). */

/** Points needed for each level (level 1 = index 0). The database's app.community_level matches. */
export const LEVEL_POINTS = [0, 5, 20, 65, 155, 515, 2015, 8015, 33015] as const;
export const POINTS_FOR = { post: 2, comment: 1, likeReceived: 1, lesson: 1 } as const;

/** The level for a points total, and how many points to the next one (null at the top). */
export function levelFor(points: number) {
  let level = 1;
  while (level < LEVEL_POINTS.length && points >= LEVEL_POINTS[level]!) level++;
  const next = LEVEL_POINTS[level];
  return { level, toNext: next === undefined ? null : next - points, nextAt: next ?? null, from: LEVEL_POINTS[level - 1]! };
}
