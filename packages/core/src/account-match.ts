/**
 * The account switcher's search (docs/HIERARCHY.md "Account switcher"), shared by the server and the browser so typing
 * filters without a round trip and gives the same answer. No database or server code here.
 */

export type SwitcherAccount = { id: string; name: string; agencyId: string; agencyName: string; line?: string | null };

/** One line: runs of spaces and line breaks (an address) as one space. */
export const oneLine = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();

const fold = (s: string | null | undefined) => oneLine(s).toLowerCase();

/**
 * Client accounts whose name, address or agency name contains the search (any case, anywhere in it), pinned ones first
 * (in pin order), then by name. An empty search keeps them all.
 */
export function matchAccounts<T extends SwitcherAccount>(list: T[], q: string, pins: string[] = []): T[] {
  const needle = fold(q);
  const hits = needle ? list.filter((a) => fold(a.name).includes(needle) || fold(a.line).includes(needle) || fold(a.agencyName).includes(needle)) : list.slice();
  const pinAt = new Map(pins.map((id, i) => [id, i]));
  return hits.sort((a, b) => (pinAt.get(a.id) ?? Infinity) - (pinAt.get(b.id) ?? Infinity) || a.name.localeCompare(b.name, "en", { sensitivity: "base" }));
}
