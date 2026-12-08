import type { HomeLevel } from "@asr/core";
import type { NavSection } from "./icons";

/**
 * Sidebar for pages outside any one workspace (workspaces, your account, super admin), worded for the person's level
 * (docs/HIERARCHY.md "Where people land"): people who only work in client accounts never see agency wording.
 */
export function homeSections(level: HomeLevel, link: { href: string; label: string } | null): NavSection[] {
  const items: NavSection["items"] = [];
  if (link) items.push({ href: link.href, label: level === "account" ? "Your accounts" : "Workspaces", icon: "workspaces", exact: true });
  else if (level === "account") items.push({ href: "/", label: "Back to your account", icon: "dashboard", exact: true });
  if (level === "platform") items.push({ href: "/admin", label: "Super admin", icon: "admin" }, { href: "/admin/support", label: "Support inbox", icon: "inbox" }, { href: "/admin/help", label: "Help articles", icon: "help" });
  return items.length ? [{ items }] : [];
}
