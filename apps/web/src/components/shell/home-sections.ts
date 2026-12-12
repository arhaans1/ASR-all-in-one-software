import type { HomeLevel } from "@asr/core";
import type { NavItem, NavSection } from "./icons";

/**
 * Sidebar for pages outside any one workspace (workspaces, your account, super admin), worded for the person's level
 * (docs/HIERARCHY.md "Where people land"): people who only work in client accounts never see agency wording.
 * Super admins get every super admin page here (revenue and GST invoices for the platform owner only). `back` is the
 * workspace they came from (My profile), first in the list.
 */
export function homeSections(
  level: HomeLevel,
  link: { href: string; label: string } | null,
  o: { owner?: boolean; back?: { href: string; label: string } | null } = {},
): NavSection[] {
  const items: NavItem[] = [];
  if (o.back) items.push({ href: o.back.href, label: o.back.label, icon: "dashboard", exact: true });
  if (link) items.push({ href: link.href, label: level === "account" ? "Your accounts" : "Workspaces", icon: "workspaces", exact: true });
  else if (level === "account" && !o.back) items.push({ href: "/", label: "Back to your account", icon: "dashboard", exact: true });
  const sections: NavSection[] = items.length ? [{ items }] : [];
  if (level === "platform") {
    sections.push(
      {
        label: "Super admin",
        items: [
          { href: "/admin", label: "Agencies", icon: "admin" },
          ...(o.owner
            ? ([
                { href: "/admin/revenue", label: "Revenue", icon: "income" },
                { href: "/admin/gst", label: "GST invoices", icon: "payments" },
              ] satisfies NavItem[])
            : []),
        ],
      },
      {
        label: "Support",
        items: [
          { href: "/admin/support", label: "Support inbox", icon: "inbox" },
          { href: "/admin/support/staff", label: "Support team", icon: "team" },
          { href: "/admin/support/ai", label: "Help chat AI", icon: "ai" },
          { href: "/admin/help", label: "Help articles", icon: "help" },
        ],
      },
    );
  }
  return sections;
}
