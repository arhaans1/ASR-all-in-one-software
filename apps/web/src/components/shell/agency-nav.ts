import { canSeeAgencySection, type AgencySectionId } from "@asr/core";
import type { NavSection } from "./icons";

/** The agency's menu as this person sees it, for its frame and for My profile's bottom tabs (lib/home-tabs.ts). */
export function agencySections(agencyId: string, ctx: Parameters<typeof canSeeAgencySection>[0]): NavSection[] {
  const base = `/agency/${agencyId}`;
  // Each item shows only to people who can open that section (docs/HIERARCHY.md "Agency sections"); its page, actions
  // and MCP tools check the same key. Groups left empty are dropped.
  const can = (section: AgencySectionId) => canSeeAgencySection(ctx, section);
  const item = (section: AgencySectionId, entry: NavSection["items"][number]) => (can(section) ? [entry] : []);
  // Grouped like a SaaS admin: day-to-day work first, then selling and delivery, numbers, the team, support and settings.
  const sections: NavSection[] = [
    {
      items: [
        ...item("clients", { href: base, label: "Client accounts", icon: "clients", exact: true }),
        ...item("board", { href: `${base}/board`, label: "My board", icon: "board" }),
        ...item("chat", { href: `${base}/chat`, label: "Client Hub", icon: "conversations" }),
      ],
    },
    {
      label: "Sell & deliver",
      items: [
        ...item("plans", { href: `${base}/features`, label: "Plans & features", icon: "payments" }),
        ...item("templates", { href: `${base}/templates`, label: "Templates", icon: "snapshots" }),
        ...item("client_delivery", { href: `${base}/client-delivery`, label: "Client delivery", icon: "onboarding" }),
        ...item("prospecting", { href: `${base}/prospecting`, label: "Prospecting", icon: "link" }),
        ...item("meta_ads", { href: `${base}/meta-ads`, label: "Meta Ads", icon: "meta_ads" }),
        ...item("google_analytics", { href: `${base}/google-analytics`, label: "Google Analytics", icon: "google_analytics" }),
        ...item("google_ads", { href: `${base}/google-ads`, label: "Google Ads", icon: "google_ads" }),
      ],
    },
    {
      label: "Insights",
      items: [
        ...item("reports", { href: `${base}/reports`, label: "Reports", icon: "reporting" }),
        ...item("revenue", { href: `${base}/revenue`, label: "SaaS income", icon: "income" }),
        ...item("activity", { href: `${base}/activity`, label: "Activity", icon: "activity" }),
      ],
    },
    {
      label: "Team",
      items: [
        ...item("team", { href: `${base}/team`, label: "Team", icon: "team" }),
        ...item("roles", { href: `${base}/roles`, label: "Roles", icon: "roles" }),
      ],
    },
    {
      label: "Support",
      items: [
        ...item("client_tickets", { href: `${base}/help/clients`, label: "Tickets", icon: "tickets" }),
        ...item("support_access", { href: `${base}/support`, label: "Support access", icon: "admin" }),
        ...item("help", { href: `${base}/help`, label: "Help", icon: "help" }),
      ],
    },
    {
      label: "Settings",
      items: [
        // Agency admins see only its WhatsApp OTP, notetaker and AI answer check cards.
        ...item(can("settings") ? "settings" : can("whatsapp_otp") ? "whatsapp_otp" : "ai_lead_check", { href: `${base}/settings`, label: "Agency settings", icon: "settings" }),
        ...item("email", { href: `${base}/email`, label: "Email sending", icon: "email" }),
        // Lit on its sub-pages too (AI skills); AI spend, a longer path, lights its own item.
        ...(can("ai_settings")
          ? [{ href: `${base}/ai`, label: "AI settings", icon: "ai" as const }]
          : item("ai_skills", { href: `${base}/ai/skills`, label: "AI skills", icon: "ai" })),
        ...item("ai_spend", { href: `${base}/ai/spend`, label: "AI spend", icon: "spend" }),
        ...item("usage", { href: `${base}/usage`, label: "Plan & usage", icon: "usage" }),
      ],
    },
  ].filter((s) => s.items.length > 0);
  return sections;
}
