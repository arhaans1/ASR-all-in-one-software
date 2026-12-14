"use client";

import { ClipboardList, EyeOff, LayoutDashboard, Lock, Rocket } from "lucide-react";
import { IntentLink } from "@/components/intent-link";
import { usePathname } from "next/navigation";
import { cn } from "@/components/ui/cn";

export type DashboardTabKey = "dashboard" | "onboarding" | "project";

const TABS: Record<DashboardTabKey, { label: string; path: string; icon: typeof LayoutDashboard }> = {
  dashboard: { label: "Dashboard", path: "", icon: LayoutDashboard },
  onboarding: { label: "Onboarding", path: "/onboarding", icon: ClipboardList },
  project: { label: "Project overview", path: "/project", icon: Rocket },
};

/**
 * The client account's top tabs (docs/ONBOARDING-REVAMP.md §2): Dashboard | Onboarding | Project overview.
 * Which ones show follows the person's modules (worked out on the server). `badges` adds a small count, a lock (the
 * client's view: locked until onboarding is done) or, for the team, an eye (open to you, hidden from the client).
 */
export function DashboardTabs({ base, tabs, badges = {} }: { base: string; tabs: DashboardTabKey[]; badges?: Partial<Record<DashboardTabKey, string | "locked" | "client-hidden">> }) {
  const pathname = usePathname();
  if (tabs.length < 2) return null;
  return (
    <nav className="mb-6 -mx-1 flex gap-1 overflow-x-auto border-b border-line px-1" aria-label="Dashboard sections">
      {tabs.map((key) => {
        const t = TABS[key];
        const href = `${base}/dashboard${t.path}`;
        const active = t.path ? pathname === href || pathname.startsWith(`${href}/`) : pathname === href;
        const badge = badges[key];
        return (
          <IntentLink
            key={key}
            href={href}
            aria-current={active ? "page" : undefined}
            data-tab={key}
            className={cn(
              "-mb-px inline-flex items-center gap-1.5 border-b-2 px-3 py-2.5 text-sm whitespace-nowrap transition-colors",
              active ? "border-brand font-medium text-ink" : "border-transparent text-muted hover:text-ink",
            )}
          >
            <t.icon className="size-4" aria-hidden />
            {t.label}
            {badge === "locked" ? (
              <Lock className="size-3.5 text-subtle" aria-label="Locked until onboarding is complete" />
            ) : badge === "client-hidden" ? (
              <span title="Your client can't open this until onboarding is done">
                <EyeOff className="size-3.5 text-subtle" aria-label="Hidden from the client until onboarding is complete" />
              </span>
            ) : badge ? (
              <span className="rounded-full bg-brand-soft px-1.5 text-xs font-medium text-brand tabular-nums">{badge}</span>
            ) : null}
          </IntentLink>
        );
      })}
    </nav>
  );
}
