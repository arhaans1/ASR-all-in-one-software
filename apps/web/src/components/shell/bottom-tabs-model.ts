import type { NavIcon, NavItem, NavSection } from "./icons";

/** Whose unread count a tab shows (GET /api/nav-unread). */
export type TabBadge = "hub" | "inbox" | "chat";
export type BottomTab = { href: string; label: string; icon: NavIcon; badge?: TabBadge };

type Pick = { from: NavIcon; path?: string; label: string; icon?: NavIcon; badge?: TabBadge };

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

/**
 * The phone's bottom tabs (docs/UI.md "Bottom tabs on phones"), picked from the sidebar's own items, so a tab is there
 * exactly when the person has the menu item: nothing here decides access. An item that's locked (onboarding) has no tab.
 */
export function bottomTabs(kind: "agency" | "account", sections: NavSection[]): BottomTab[] {
  const items = sections.flatMap((s) => s.items).filter((i: NavItem) => !i.locked && !i.external);
  return (kind === "agency" ? AGENCY : ACCOUNT).flatMap((p) => {
    const item = items.find((i) => i.icon === p.from && (!p.path || i.href.endsWith(p.path)));
    if (!item) return [];
    // The agency's team assigned to an account has the Client Hub in Team Chat's place: that chat's count is the hub's.
    const badge = p.badge === "chat" && !item.href.endsWith("/team-chat") ? undefined : p.badge;
    return [{ href: item.href, label: p.label, icon: p.icon ?? p.from, ...(badge ? { badge } : {}) }];
  });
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
