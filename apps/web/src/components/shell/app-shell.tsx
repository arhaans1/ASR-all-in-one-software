import { getMyProfile, getPreferences, getWorkspaces, resolveBranding } from "@asr/core";
import { parseTheme } from "@/lib/theme";
import type { CSSProperties, ReactNode } from "react";
import { asUser, isSuperAdmin, requireUser } from "@/lib/session";
import type { NavSection } from "./icons";
import { UserMenu, WorkspaceSwitcher } from "./menus";
import { ThemeSync } from "./theme-menu";
import { Sidebar } from "./sidebar";

/**
 * The signed-in app frame: sidebar (workspace switcher, nav, user menu) and the page area.
 * `branding` applies an agency's colour and logo (white-label).
 */
export async function AppShell({
  children,
  sections,
  current,
  currentHref,
  branding,
}: {
  children: ReactNode;
  sections: NavSection[];
  current: { name: string; subtitle: string };
  currentHref?: string;
  branding?: Record<string, unknown> | null;
}) {
  const user = await requireUser();
  const [workspaces, superAdmin, profile, prefs] = await Promise.all([
    asUser((tx) => getWorkspaces(tx, user.sub)),
    isSuperAdmin(),
    asUser((tx) => getMyProfile(tx, user.sub)),
    asUser((tx) => getPreferences(tx, user.sub)).catch(() => ({}) as Record<string, unknown>),
  ]);
  const brand = resolveBranding(branding);
  const style = brand.primaryColor ? ({ "--brand": brand.primaryColor } as CSSProperties) : undefined;
  const name = profile?.fullName ?? "";

  return (
    <div style={style} className="min-h-screen">
      <ThemeSync saved={parseTheme(prefs.theme)} />
      <Sidebar
        sections={sections}
        top={
          <WorkspaceSwitcher
            data={{
              current: { ...current, logoUrl: brand.logoUrl },
              currentHref,
              agencies: workspaces.agencies,
              subAccounts: workspaces.subAccounts,
            }}
          />
        }
        bottom={<UserMenu name={name} email={user.email ?? ""} superAdmin={superAdmin} theme={parseTheme(prefs.theme)} />}
      />
      <div className="lg:pl-64">
        <main className="mx-auto w-full max-w-7xl px-4 py-6 sm:px-6 lg:px-8 lg:py-8">{children}</main>
      </div>
    </div>
  );
}
