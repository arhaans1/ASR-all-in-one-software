import { brandTones, chatAccent, homeLevel, homeLink, resolveBranding, soleAgency, switcherPrefs } from "@asr/core";
import { parseTheme } from "@/lib/theme";
import type { ReactNode } from "react";
import { getImpersonation, getShellData } from "@/lib/session";
import { bottomTabs, type BottomTab } from "./bottom-tabs-model";
import type { NavSection } from "./icons";
import { AccountSwitcher } from "./account-switcher";
import { UserMenu } from "./menus";
import { ThemeSync } from "./theme-menu";
import { Sidebar } from "./sidebar";
import { homeSections } from "./home-sections";
import { NativeAppBridge } from "../native-app-bridge";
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
  tabs,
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
  /**
   * The phone's bottom tabs (docs/UI.md "Bottom tabs on phones"); the bar is on every page of this frame. Empty (closed
   * or paused pages): only "More". Left out: picked from the home sidebar.
   */
  tabs?: BottomTab[] | null;
}) {
  // Workspaces, super admin, profile and saved theme: one query in one transaction (cached per request).
  const { user, workspaces, superAdmin, platformOwner, profile, prefs } = await getShellData();
  const brand = resolveBranding(branding);
  // The agency's colour in a light and a dark version, on the page root so dialogs and the help chat (rendered outside
  // this frame) get it too; globals.css (:root:has([data-brand])) picks the one for the mode. Hex values only.
  const tones = brand.primaryColor ? brandTones(brand.primaryColor) : null;
  const chat = brand.primaryColor ? chatAccent(brand.primaryColor) : null;
  const brandCss = tones && chat ? `:root{--chat-accent-light:${chat.light};--chat-accent-dark:${chat.dark};--brand-light:${tones.light};--on-brand-light:${tones.onLight};--brand-dark:${tones.dark};--on-brand-dark:${tones.onDark}}` : null;
  const name = profile?.fullName ?? "";
  const level = homeLevel(workspaces, superAdmin);
  const home = homeLink(workspaces, superAdmin);
  // One agency and not platform staff: no "Workspaces" / "All workspaces" in the sidebar, user menu or switcher.
  const sole = soleAgency(workspaces, superAdmin);
  const navHome = sole ? null : home;
  // Super admins keep one title on every page outside a workspace (super admin, support, My profile, workspaces).
  const title = sections === "home" && superAdmin ? { ...current, subtitle: "Super admin" } : current;
  // An agency or client account's frame: remembered so My profile can lead back to it.
  const workspaceHref = currentHref && /^\/(s|agency)\/[0-9a-f-]{36}$/i.test(currentHref) ? currentHref : null;
  // The client account open now, remembered for the switcher's Recent list unless it's already the latest there.
  const { pins, recent } = switcherPrefs(prefs);
  const openAccount = currentHref?.match(/^\/s\/([0-9a-f-]{36})$/i)?.[1] ?? null;
  const helpHref = support?.helpBase ?? (currentHref && /^\/(s|agency)\/[^/]+$/.test(currentHref) ? `${currentHref}/help` : homeHelp(workspaces));

  // Push and taps in the ASR CRM phone app (docs/MOBILE-APP.md); in a browser it does nothing. The page itself decides, not
  // the request's user agent: a request can arrive without the app's (its service worker's did), and then nothing on the
  // page took the tapped notification. Not while viewing as someone else.
  const phoneBridge = !(await getImpersonation());

  const menu = sections === "home" ? homeSections(level, navHome, { owner: platformOwner, back, agency: sole }) : sections;

  return (
    <div data-brand={tones ? "" : undefined} data-app-shell="" className="min-h-screen">
      {brandCss ? <style>{brandCss}</style> : null}
      <NavFeedback>
      {phoneBridge ? <NativeAppBridge /> : null}
      <ThemeSync saved={parseTheme(prefs.theme)} />
      <Sidebar
        tabs={tabs ?? (sections === "home" ? bottomTabs("home", menu) : [])}
        sections={menu}
        top={
          <AccountSwitcher
            data={{
              current: { ...title, logoUrl: brand.logoUrl, logoUrlDark: brand.logoUrlDark },
              currentHref,
              home: navHome,
              accountOnly: level === "account",
              agencies: workspaces.agencies,
              accounts: switcherAccounts(workspaces.subAccounts, [openAccount, ...pins, ...recent.slice(0, 3)]),
              total: workspaces.subAccounts.length,
              pins,
              recent,
            }}
          />
        }
        bottom={
          <>
            {support ? <SupportChatButton /> : null}
            <UserMenu name={name} email={user.email ?? ""} superAdmin={superAdmin} home={navHome} helpHref={helpHref} theme={parseTheme(prefs.theme)} lockedHref={lockedHref} />
          </>
        }
      />
      {support ? <SupportChat agencyId={support.agencyId} subAccountId={support.subAccountId} helpBase={support.helpBase} who={support.who} /> : null}
      {workspaceHref ? <RememberWorkspace href={workspaceHref} accountId={openAccount && recent[0] !== openAccount ? openAccount : null} /> : null}
      <div data-app-content="" className="lg:pl-64 print:pl-0!">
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
 * The client accounts sent with the page for the switcher: the first ones by name and the open, pinned and recent ones
 * (so those show at once). The rest load when it opens: an agency with hundreds of clients doesn't send every name with
 * every page.
 */
const SWITCHER_FIRST = 30;

function switcherAccounts<T extends { id: string }>(subs: T[], keep: (string | null)[]): T[] {
  if (subs.length <= SWITCHER_FIRST) return subs;
  const want = new Set(keep.filter((id): id is string => !!id));
  return subs.filter((s, i) => i < SWITCHER_FIRST || want.has(s.id));
}
