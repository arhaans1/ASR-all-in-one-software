import { canManage, MODULES, modulePath, visibleModules } from "@asr/core";
import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import type { NavIcon, NavSection } from "@/components/shell/icons";
import { requireSubAccount } from "@/lib/session";
import { appMetadata } from "@/lib/pwa";

export const metadata = appMetadata;

const LEVEL_LABEL = {
  platform_admin: "Super admin",
  agency_owner: "Agency owner",
  agency_staff: "Agency admin",
  admin: "Admin",
  user: "Team member",
};

/** White-label shell for one client account: agency colour/logo, menu built from permissions. */
export default async function SubAccountLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ subAccountId: string }>;
}) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  const base = `/s/${subAccountId}`;
  const visible = visibleModules(ctx.level, ctx.modules);
  // The media library follows Project Studio (or Pages & websites when there's no Studio).
  const mediaAfter = visible.some((m) => m.key === "project_studio") ? "project_studio" : "funnels";
  const sections: NavSection[] = [
    {
      label: "CRM",
      items: visible.flatMap((m) => [
        {
          href: `${base}/${modulePath(m.key)}`,
          label: m.label,
          icon: ({ funnels: "pages", contacts: "contacts", calendars: "calendars", payments: "payments", conversations: "conversations", automations: "automations", courses: "courses", community: "community", webinars: "webinars", reporting: "reporting", projects: "projects", onboarding: "onboarding", meta_ads: "meta_ads", project_studio: "project_studio" } as Record<string, NavIcon>)[m.key] ?? ("opportunities" as NavIcon),
        },
        // Forms live under the same "Pages & websites" permission.
        ...(m.key === "funnels"
          ? [
              { href: `${base}/funnels`, label: "Funnels", icon: "funnels" as NavIcon },
              { href: `${base}/forms`, label: "Forms", icon: "forms" as NavIcon },
            ]
          : []),
        // Email broadcasts live under the Conversations permission.
        ...(m.key === "conversations" ? [{ href: `${base}/broadcasts`, label: "Broadcasts", icon: "broadcasts" as NavIcon }] : []),
        ...(m.key === mediaAfter ? [{ href: `${base}/media`, label: "Media library", icon: "media" as NavIcon }] : []),
      ]),
    },
  ];
  // Modules the plan has locked: listed with an upgrade prompt (hidden ones aren't listed at all).
  const locked = MODULES.filter((m) => m.available && ctx.features[m.key] === "locked");
  if (locked.length) {
    sections.push({
      label: "Upgrade",
      items: locked.map((m) => ({ href: `${base}/upgrade?feature=${m.key}`, label: `${m.label} (locked)`, icon: "usage" as NavIcon })),
    });
  }
  if (canManage(ctx.level)) {
    sections.push({
      label: "Manage",
      items: [
        { href: `${base}/team`, label: "Team", icon: "team" },
        { href: `${base}/profile`, label: "Business profile", icon: "settings" },
        { href: `${base}/custom-values`, label: "Custom values", icon: "values" },
        { href: `${base}/activity`, label: "Activity", icon: "activity" },
      ],
    });
  }

  return (
    <AppShell
      sections={sections}
      current={{ name: ctx.subAccount.name, subtitle: `${ctx.agency.name} · ${LEVEL_LABEL[ctx.level]}` }}
      currentHref={base}
      branding={ctx.agency.branding}
    >
      {children}
    </AppShell>
  );
}
