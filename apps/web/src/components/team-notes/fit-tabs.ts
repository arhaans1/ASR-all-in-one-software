export type TabSizes = {
  /** The width the whole strip has: tabs, "+N more" and "+ New" together. */
  available: number;
  /** Each tab's full width, by note. */
  tabs: ReadonlyMap<string, number>;
  /** "+N more"; it only takes room when some notes don't fit. */
  more: number;
  /** "+ New" (0 without it). */
  add: number;
  gap: number;
};

/**
 * Which notes get a tab, in order: all of them when they fit beside "+ New"; otherwise the open note, always, and as
 * many others from the start as fit beside "+N more" and "+ New" (a long title that doesn't fit makes way for the next
 * short one). When even the open note is too wide it stands alone, and its title is shortened with "…".
 */
export function fitTabs(ids: readonly string[], selected: string | null, { available, tabs, more, add, gap }: TabSizes): string[] {
  const width = (id: string) => (tabs.get(id) ?? 0) + gap; // with the gap after it
  const buttons = add || -gap;
  if (ids.reduce((sum, id) => sum + width(id), 0) + buttons <= available) return [...ids];
  const open = selected !== null && ids.includes(selected) ? selected : ids[0];
  if (open === undefined) return [];
  const shown = new Set([open]);
  let room = available - buttons - more - gap - width(open);
  for (const id of ids) {
    if (id === open || width(id) > room) continue;
    shown.add(id);
    room -= width(id);
  }
  return ids.filter((id) => shown.has(id));
}
