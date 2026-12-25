import type { NavItem, NavSection } from "./icons";

/** A path is an address itself or a page under it. */
const under = (path: string, href: string) => path === href || path.startsWith(`${href}/`);

/** How specifically an item matches a path (the length of the matching link or `also` path), or -1. */
function score(it: NavItem, path: string): number {
  if (it.external || it.locked) return -1;
  if (it.exact) return path === it.href ? it.href.length : -1;
  return Math.max(-1, ...[it.href, ...(it.also ?? [])].map((h) => (under(path, h) ? h.length : -1)));
}

/**
 * The menu item to light up, for the sidebar and the phone's bottom tabs. While a page is loading (`pendingPath`) it's
 * the item being opened, if the link is one of the menu's. Only the most specific match is lit: on /admin/support,
 * "Support inbox" and not also "Super admin" (/admin).
 */
export function activeNavHref(sections: NavSection[], pathname: string, pendingPath: string | null): string | null {
  const items = sections.flatMap((sec) => sec.items);
  const at = pendingPath && items.some((it) => score(it, pendingPath) >= 0) ? pendingPath : pathname;
  let best: { href: string; s: number } | null = null;
  for (const it of items) {
    const s = score(it, at);
    if (s >= 0 && (!best || s > best.s)) best = { href: it.href, s };
  }
  return best?.href ?? null;
}
