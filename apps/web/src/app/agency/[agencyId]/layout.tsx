import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import type { NavSection } from "@/components/shell/icons";
import { requireAgency } from "@/lib/session";
import { appMetadata } from "@/lib/pwa";

export const metadata = appMetadata;

const ROLE_LABEL = { owner: "Agency owner", staff: "Agency admin", platform_admin: "Super admin" };

export default async function AgencyLayout({ children, params }: { children: ReactNode; params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgency(agencyId);
  const base = `/agency/${agencyId}`;
  const sections: NavSection[] = [
    {
      items: [
        { href: base, label: "Client accounts", icon: "clients", exact: true },
        { href: `${base}/board`, label: "My board", icon: "projects" },
        { href: `${base}/chat`, label: "Team chat", icon: "conversations" },
        { href: `${base}/projects`, label: "Projects", icon: "projects" },
        { href: `${base}/team`, label: "Team", icon: "team" },
        { href: `${base}/roles`, label: "Roles", icon: "values" },
        { href: `${base}/features`, label: "Plans & features", icon: "payments" },
        { href: `${base}/templates`, label: "Templates", icon: "snapshots" },
        { href: `${base}/support`, label: "Support access", icon: "admin" },
        { href: `${base}/ai`, label: "AI settings", icon: "project_studio", exact: true },
        { href: `${base}/ai/spend`, label: "AI spend", icon: "usage" },
        { href: `${base}/reports`, label: "Reports", icon: "reporting" },
        { href: `${base}/revenue`, label: "SaaS income", icon: "payments" },
        { href: `${base}/meta-ads`, label: "Meta Ads", icon: "meta_ads" },
        { href: `${base}/activity`, label: "Activity", icon: "activity" },
        { href: `${base}/usage`, label: "Plan & usage", icon: "usage" },
        ...(ctx.role !== "staff" ? [{ href: `${base}/settings`, label: "Settings", icon: "settings" as const }] : []),
      ],
    },
  ];
  return (
    <AppShell
      sections={sections}
      current={{ name: ctx.agency.name, subtitle: ROLE_LABEL[ctx.role] }}
      currentHref={base}
      branding={ctx.agency.branding}
    >
      {ctx.role === "platform_admin" ? (
        <div className="mb-6 rounded-lg border border-warning/30 bg-warning/10 px-4 py-2 text-sm text-warning">
          You're viewing this agency as super admin.
        </div>
      ) : null}
      {children}
    </AppShell>
  );
}
