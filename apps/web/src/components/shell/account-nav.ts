import "server-only";
import { agencyChatOff, hasMyTeam, modulePath, visibleModules, type ModuleKey } from "@asr/core";
import { asUser, canUseLibrary, type SubAccountContext } from "@/lib/session";
import type { NavIcon, NavItem, NavSection } from "./icons";

/**
 * The account sidebar's groups and, within each, the order of its items: the same for every account, whatever it has
 * switched on (a module goes in the group its icon names; unknown ones end Workspace).
 */
const NAV_GROUPS = [
  { label: "", icons: ["dashboard"] },
  { label: "Customers", icons: ["contacts", "opportunities", "conversations", "calendars"] },
  { label: "Sites", icons: ["pages", "funnels", "websites", "forms"] },
  { label: "Campaigns", icons: ["broadcasts", "automations", "social", "meta_ads", "google_ads", "webinars", "reputation"] },
  { label: "Sell & teach", icons: ["payments", "courses", "community"] },
  { label: "Workspace", icons: ["team_chat", "project_studio", "media", "docs", "reporting"] },
] as const satisfies readonly { label: string; icons: readonly NavIcon[] }[];
/**
 * Sidebar items named differently from their module, whose label covers more than this one item: the pages item lists
 * every page, grouped by funnel and website; Broadcasts is an item of its own; Docs is only listed without the Library.
 */
const NAV_LABEL: Partial<Record<ModuleKey, string>> = { funnels: "All pages", conversations: "Conversations", docs: "Docs" };
function navGroupOf(icon: NavIcon): string {
  return NAV_GROUPS.find((g) => (g.icons as readonly NavIcon[]).includes(icon))?.label ?? "Workspace";
}
function navRank(icon: NavIcon): number {
  for (const g of NAV_GROUPS) {
    const i = (g.icons as readonly NavIcon[]).indexOf(icon);
    if (i >= 0) return i;
  }
  return 99;
}

/**
 * The client account's modules in the menu as this person sees them, for its frame (which adds links, settings and the
 * onboarding lock) and for My profile's bottom tabs (lib/home-tabs.ts). `teamChatUnread`: Team Chat's count.
 */
export async function accountSections(subAccountId: string, ctx: SubAccountContext, teamChatUnread: () => Promise<number>): Promise<NavSection[]> {
  // A self-managed account has no chat with the agency (docs/COMM-HUB.md "Self-managed accounts"): Team Chat is there for
  // whoever has My team, the account's own people.
  const chatOff = agencyChatOff(ctx.subAccount);
  const teamChat = !chatOff || (!ctx.agencyTeam && (await asUser((tx) => hasMyTeam(tx, subAccountId)).catch(() => false)));
  const base = `/s/${subAccountId}`;
  const visible = visibleModules(ctx.level, ctx.modules);
  // The Library sits in Workspace, after Project Studio (NAV_GROUPS), for everyone who can use it.
  const library = canUseLibrary(ctx);
  const moduleItems: NavItem[] = [
        // The Dashboard's widgets follow the modules they can open (docs/REPORTING.md "Dashboard").
        ...(visible.length
          ? [
              {
                href: `${base}/dashboard`,
                label: "Dashboard",
                icon: "dashboard" as NavIcon,
              },
            ]
          : []),
        // Client onboarding and Projects are tabs of the Dashboard (docs/ONBOARDING-REVAMP.md §2), not sidebar items;
        // docs and sheets live in the Library (docs/SHEETS.md "In the Library") for everyone who has it.
        // Courses and Community are one item, "Courses & Community" (docs/COURSES.md "Courses & Community area"): shown
        // once for whoever has either; its tabs follow the two permissions.
        ...visible.flatMap((m) => [
          ...(m.key === "community" && visible.some((v) => v.key === "courses") ? [] : (m.key === "courses" || m.key === "community") ? [{
            href: `${base}/learning`,
            label: "Courses & Community",
            icon: "courses" as NavIcon,
          }] : []),
          ...(m.key === "onboarding" || m.key === "projects" || m.key === "courses" || m.key === "community" || (m.key === "docs" && library) ? [] : [{
            href: `${base}/${modulePath(m.key)}`,
            label: NAV_LABEL[m.key] ?? m.label,
            icon:
              (
                {
                  funnels: "pages",
                  contacts: "contacts",
                  calendars: "calendars",
                  payments: "payments",
                  conversations: "conversations",
                  automations: "automations",
                  courses: "courses",
                  community: "community",
                  reputation: "reputation",
                  social: "social",
                  webinars: "webinars",
                  reporting: "reporting",
                  projects: "projects",
                  onboarding: "onboarding",
                  meta_ads: "meta_ads",
                  google_ads: "google_ads",
                  project_studio: "project_studio",
                  docs: "docs",
                } as Record<string, NavIcon>
              )[m.key] ?? ("opportunities" as NavIcon),
          }]),
          // Forms live under the same "Pages, Funnels & Forms" permission.
          ...(m.key === "funnels"
            ? [
                {
                  href: `${base}/funnels`,
                  label: "Funnels",
                  icon: "funnels" as NavIcon,
                },
                {
                  href: `${base}/websites`,
                  label: "Websites",
                  icon: "websites" as NavIcon,
                },
                {
                  href: `${base}/forms`,
                  label: "Forms",
                  icon: "forms" as NavIcon,
                },
              ]
            : []),
          // Email broadcasts live under the Conversations permission.
          ...(m.key === "conversations"
            ? [
                {
                  href: `${base}/broadcasts`,
                  label: "Broadcasts",
                  icon: "broadcasts" as NavIcon,
                },
              ]
            : []),
        ]),
        ...(library ? [{ href: `${base}/media`, label: "Library", icon: "media" as NavIcon }] : []),
        // The agency's team assigned to this account works with it in the agency's Client Hub (docs/COMM-HUB.md "Who sees which clients").
        // A self-managed account isn't in the Client Hub, so its agency's team has neither.
        ...(ctx.agencyTeam && !ctx.agencyMember && !chatOff
          ? [{ href: `/agency/${ctx.agency.id}/chat?c=${subAccountId}`, label: "Client Hub", icon: "team_chat" as NavIcon }]
          : teamChat ? [{ href: `${base}/team-chat`, label: "Team Chat", icon: "team_chat" as NavIcon, badge: await teamChatUnread() }] : []),
  ];
  // Grouped like a modern CRM's sidebar; empty groups are dropped (someone with no modules yet sees no empty heading).
  return NAV_GROUPS.map((g) => ({
    label: g.label,
    items: moduleItems.filter((i) => navGroupOf(i.icon) === g.label).sort((a, b) => navRank(a.icon) - navRank(b.icon)),
  })).filter(
    (section) => section.items.length > 0,
  );
}
