import { brandTones, homeLevel, homeLink, resolveBranding } from "@asr/core";
import { parseTheme } from "@/lib/theme";
import type { ReactNode } from "react";
import { getShellData } from "@/lib/session";
import type { NavSection } from "./icons";
import { UserMenu, WorkspaceSwitcher } from "./menus";
import { ThemeSync } from "./theme-menu";
import { Sidebar } from "./sidebar";
import { homeSections } from "./home-sections";
import { NavFeedback } from "../nav-feedback";
import { SupportChat, SupportChatButton } from "../support/support-chat";
import { RememberWorkspace } from "../remember-workspace";

/**
 * The signed-in app frame: sidebar (workspace switcher, nav, user menu) and the page area.
 * `branding` applies an agency's colour and logo (white-label). `sections="home"` is the sidebar for pages outside any
 * one workspace, worded for the person's level (agency, client account or super admin). `support` adds the Help chat
 * (docs/SUPPORT.md "Support chat") for people who can contact ASR support from this workspace; `who` is who answers
 * when they ask for a person. `back` (My profile) is the workspace they came from, first in a home sidebar. `lockedHref`:
 * the account is locked until onboarding is complete, so the user menu's My profile and Help open Onboarding instead.
 */
export async function AppShell({
  children,
  sections,
  current,
  currentHref,
  branding,
  support,
  back,
  lockedHref,
}: {
  children: ReactNode;
  sections: NavSection[] | "home";
  current: { name: string; subtitle: string };
  currentHref?: string;
  branding?: Record<string, unknown> | null;
  support?: { agencyId: string; subAccountId: string | null; helpBase: string; who: string } | null;
  back?: { href: string; label: string } | null;
  /** The account is locked until onboarding is complete: where My profile and Help send the client instead. */
  lockedHref?: string | null;
}) {
  // Workspaces, super admin, profile and saved theme: one query in one transaction (cached per request).
  const { user, workspaces, superAdmin, platformOwner, profile, prefs } = await getShellData();
  const brand = resolveBranding(branding);
  // The agency's colour in a light and a dark version, on the page root so dialogs and the help chat (rendered outside
  // this frame) get it too; globals.css (:root:has([data-brand])) picks the one for the mode. Hex values only.
  const tones = brand.primaryColor ? brandTones(brand.primaryColor) : null;
  const brandCss = tones ? `:root{--brand-light:${tones.light};--on-brand-light:${tones.onLight};--brand-dark:${tones.dark};--on-brand-dark:${tones.onDark}}` : null;
  const name = profile?.fullName ?? "";
  const level = homeLevel(workspaces, superAdmin);
  const home = homeLink(workspaces, superAdmin);
  // Super admins keep one title on every page outside a workspace (super admin, support, My profile, workspaces).
  const title = sections === "home" && superAdmin ? { ...current, subtitle: "Super admin" } : current;
  // An agency or client account's frame: remembered so My profile can lead back to it.
  const workspaceHref = currentHref && /^\/(s|agency)\/[0-9a-f-]{36}$/i.test(currentHref) ? currentHref : null;
  const helpHref = support?.helpBase ?? (currentHref && /^\/(s|agency)\/[^/]+$/.test(currentHref) ? `${currentHref}/help` : homeHelp(workspaces));

  return (
    <div data-brand={tones ? "" : undefined} className="min-h-screen">
      {brandCss ? <style>{brandCss}</style> : null}
      <NavFeedback>
      <ThemeSync saved={parseTheme(prefs.theme)} />
      <Sidebar
        sections={sections === "home" ? homeSections(level, home, { owner: platformOwner, back }) : sections}
        top={
          <WorkspaceSwitcher
            data={{
              current: { ...title, logoUrl: brand.logoUrl, logoUrlDark: brand.logoUrlDark },
              currentHref,
              home,
              accountOnly: level === "account",
              agencies: workspaces.agencies,
              ...switcherAccounts(workspaces.subAccounts, currentHref),
            }}
          />
        }
        bottom={
          <>
            {support ? <SupportChatButton /> : null}
            <UserMenu name={name} email={user.email ?? ""} superAdmin={superAdmin} home={home} helpHref={helpHref} theme={parseTheme(prefs.theme)} lockedHref={lockedHref} />
          </>
        }
      />
      {support ? <SupportChat agencyId={support.agencyId} subAccountId={support.subAccountId} helpBase={support.helpBase} who={support.who} /> : null}
      {workspaceHref ? <RememberWorkspace href={workspaceHref} /> : null}
      <div className="lg:pl-64 print:pl-0!">
        <main data-safe-area="main" className="mx-auto w-full max-w-7xl px-4 py-6 has-[[data-wide]]:max-w-none sm:px-6 lg:px-8 lg:py-8 print:max-w-none print:p-0! print:[print-color-adjust:exact]">{children}</main>
      </div>
      </NavFeedback>
    </div>
  );
}

/** Help articles from pages outside one workspace: their own agency's, else their first client account's. */
function homeHelp(ws: { agencies: { id: string; role: string }[]; subAccounts: { id: string }[] }): string | null {
  const agency = ws.agencies.find((a) => a.role !== "support");
  if (agency) return `/agency/${agency.id}/help`;
  return ws.subAccounts[0] ? `/s/${ws.subAccounts[0].id}/help` : null;
}

/**
 * The switcher lists at most this many client accounts (the open one always among them); the rest are a search away
 * on the "All workspaces" page. An agency with hundreds of clients doesn't send every name with every page.
 */
const SWITCHER_MAX = 30;

function switcherAccounts<T extends { id: string }>(subs: T[], currentHref?: string): { subAccounts: T[]; moreAccounts: number } {
  if (subs.length <= SWITCHER_MAX) return { subAccounts: subs, moreAccounts: 0 };
  const open = subs.find((s) => currentHref === `/s/${s.id}`);
  const keep = new Set(subs.filter((s) => s !== open).slice(0, open ? SWITCHER_MAX - 1 : SWITCHER_MAX));
  if (open) keep.add(open);
  return { subAccounts: subs.filter((s) => keep.has(s)), moreAccounts: subs.length - keep.size };
}
