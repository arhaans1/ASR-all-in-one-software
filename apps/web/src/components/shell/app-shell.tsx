import { homeLevel, homeLink, resolveBranding } from "@asr/core";
import { parseTheme } from "@/lib/theme";
import type { CSSProperties, ReactNode } from "react";
import { getShellData } from "@/lib/session";
import type { NavSection } from "./icons";
import { UserMenu, WorkspaceSwitcher } from "./menus";
import { ThemeSync } from "./theme-menu";
import { Sidebar } from "./sidebar";
import { homeSections } from "./home-sections";
import { NavFeedback } from "../nav-feedback";
import { SupportChat } from "../support/support-chat";

/**
 * The signed-in app frame: sidebar (workspace switcher, nav, user menu) and the page area.
 * `branding` applies an agency's colour and logo (white-label). `sections="home"` is the sidebar for pages outside any
 * one workspace, worded for the person's level (agency, client account or super admin). `support` adds the Help chat
 * (docs/SUPPORT.md "Support chat") for people who can contact ASR support from this workspace.
 */
export async function AppShell({
  children,
  sections,
  current,
  currentHref,
  branding,
  support,
}: {
  children: ReactNode;
  sections: NavSection[] | "home";
  current: { name: string; subtitle: string };
  currentHref?: string;
  branding?: Record<string, unknown> | null;
  support?: { agencyId: string; subAccountId: string | null; helpBase: string } | null;
}) {
  // Workspaces, super admin, profile and saved theme: one query in one transaction (cached per request).
  const { user, workspaces, superAdmin, profile, prefs } = await getShellData();
  const brand = resolveBranding(branding);
  const style = brand.primaryColor ? ({ "--brand": brand.primaryColor } as CSSProperties) : undefined;
  const name = profile?.fullName ?? "";
  const level = homeLevel(workspaces, superAdmin);
  const home = homeLink(workspaces, superAdmin);

  return (
    <div style={style} className="min-h-screen">
      <NavFeedback>
      <ThemeSync saved={parseTheme(prefs.theme)} />
      <Sidebar
        sections={sections === "home" ? homeSections(level, home) : sections}
        top={
          <WorkspaceSwitcher
            data={{
              current: { ...current, logoUrl: brand.logoUrl },
              currentHref,
              home,
              accountOnly: level === "account",
              agencies: workspaces.agencies,
              subAccounts: workspaces.subAccounts,
            }}
          />
        }
        bottom={
          <>
            {support ? <SupportChat agencyId={support.agencyId} subAccountId={support.subAccountId} helpBase={support.helpBase} /> : null}
            <UserMenu name={name} email={user.email ?? ""} superAdmin={superAdmin} home={home} theme={parseTheme(prefs.theme)} />
          </>
        }
      />
      <div className="lg:pl-64 print:pl-0!">
        <main data-safe-area="main" className="mx-auto w-full max-w-7xl px-4 py-6 has-[[data-wide]]:max-w-none sm:px-6 lg:px-8 lg:py-8 print:max-w-none print:p-0! print:[print-color-adjust:exact]">{children}</main>
      </div>
      </NavFeedback>
    </div>
  );
}
