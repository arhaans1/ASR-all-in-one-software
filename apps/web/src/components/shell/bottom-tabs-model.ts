import type { NavIcon, NavItem, NavSection } from "./icons";

/** Whose unread count a tab shows (GET /api/nav-unread). */
export type TabBadge = "hub" | "inbox" | "chat";
export type BottomTab = { href: string; label: string; icon: NavIcon; badge?: TabBadge };

/** `label`: a short one that fits a tab; without it, the menu item's own. */
type Pick = { from: NavIcon; path?: string; label?: string; icon?: NavIcon; badge?: TabBadge };

/** The agency's tabs, in order; "More" (the whole menu) is always last. */
const AGENCY: Pick[] = [
  { from: "conversations", label: "Hub", badge: "hub" },
  { from: "board", label: "Board" },
  { from: "clients", label: "Clients" },
  { from: "meta_ads", label: "Meta Ads" },
];
/** A client account's tabs. The inbox has its own icon here: in the menu it shares Team Chat's. */
const ACCOUNT: Pick[] = [
  { from: "conversations", label: "Inbox", icon: "inbox", badge: "inbox" },
  { from: "opportunities", path: "/opportunities", label: "Opportunities" },
  { from: "reporting", label: "Reporting" },
  { from: "team_chat", label: "Chat", badge: "chat" },
];
/** Pages outside any one workspace (super admin, workspaces, My profile without a workspace to go back to). */
const HOME: Pick[] = [
  { from: "dashboard", label: "Home" },
  { from: "workspaces" },
  { from: "admin", label: "Agencies" },
  { from: "income", label: "Revenue" },
  { from: "inbox", label: "Support" },
];
const PICKS = { agency: AGENCY, account: ACCOUNT, home: HOME };
const MAX_TABS = 4;

/**
 * The phone's bottom tabs (docs/UI.md "Bottom tabs on phones"), picked from the sidebar's own items, so a tab is there
 * exactly when the person has the menu item: nothing here decides access. An item that's locked (onboarding) has no tab.
 */
export function bottomTabs(kind: keyof typeof PICKS, sections: NavSection[]): BottomTab[] {
  const items = sections.flatMap((s) => s.items).filter((i: NavItem) => !i.locked && !i.external);
  const tabs = PICKS[kind].flatMap((p) => {
    const item = items.find((i) => i.icon === p.from && (!p.path || i.href.endsWith(p.path)));
    if (!item) return [];
    // The agency's team assigned to an account has the Client Hub in Team Chat's place: that chat's count is the hub's.
    const badge = p.badge === "chat" && !item.href.endsWith("/team-chat") ? undefined : p.badge;
    return [{ href: item.href, label: p.label ?? item.label, icon: p.icon ?? p.from, ...(badge ? { badge } : {}) }];
  });
  return tabs.slice(0, MAX_TABS);
}

/**
 * Whose unread counts the tabs show: the open workspace's, or on a page outside one (My profile) the workspace the tabs
 * lead to. Null when no tab has a count.
 */
export function unreadScope(tabs: BottomTab[], pathname: string): string | null {
  const counted = tabs.find((t) => t.badge);
  if (!counted) return null;
  const at = [pathname, counted.href].map((p) => p.match(/^\/(s|agency)\/([^/?]+)/)).find(Boolean);
  return at ? `${at[1] === "s" ? "account" : "agency"}=${at[2]}` : null;
}

/**
 * The menu to find the lit tab in. On My profile the tabs are another menu's items than the sidebar's: they're added
 * (exact, so only the tab itself lights) and a tapped tab lights at once there too.
 */
export function sectionsWithTabs(sections: NavSection[], tabs: BottomTab[]): NavSection[] {
  const listed = new Set(sections.flatMap((s) => s.items).map((i) => i.href));
  const items = tabs.filter((t) => !listed.has(t.href)).map((t) => ({ href: t.href, label: t.label, icon: t.icon, exact: true }));
  return items.length ? [...sections, { items }] : sections;
}

const ID = "[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}";
/**
 * Full-screen editors, and a contact's record, which has its own bar of actions at the bottom. Their lists and side
 * pages (history, submissions, analytics) keep the tabs.
 */
const FULL_SCREEN = new RegExp(`^/s/${ID}/(?:(?:pages|docs|sheets|forms|automations|contacts|build)/${ID}|broadcasts/templates/(?:new|${ID})|webinars/${ID}/live)/?$`, "i");

/** An open chat (its message box is at the bottom of the screen) or a full-screen editor: no bottom tabs there. */
export function hidesBottomTabs(pathname: string, search: { get(name: string): string | null }): boolean {
  if (FULL_SCREEN.test(pathname)) return true;
  if (/^\/agency\/[^/]+\/chat\/?$/.test(pathname)) return !!(search.get("c") || search.get("team") || search.get("notes"));
  if (/^\/s\/[^/]+\/conversations\/?$/.test(pathname)) return !!search.get("c");
  if (/^\/s\/[^/]+\/team-chat\/?$/.test(pathname)) {
    if (search.get("tab") === "team") return !!(search.get("channel") || search.get("with"));
    // The Agency tab opens on its chat; its Messages and Calls lists have no message box.
    return !["messages", "calls"].includes(search.get("view") ?? "");
  }
  return false;
}
