import type { StudentHome } from "@asr/core";
import { portalWords } from "@asr/core/portal-words";
import { Bell, BookOpen, Search, CalendarDays, LayoutGrid, MessageCircle, MessagesSquare, Trophy, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import type { CSSProperties, ReactNode } from "react";
import { signOutAction } from "../actions";
import { ScrollRow } from "./scroll-row";
import { portalBase, portalHome } from "@/lib/portal-base";
import { OnboardingDialog } from "./onboarding";
import { AccountMenu } from "./account-menu";

export type PortalTab = "community" | "groups" | "learning" | "calendar" | "members" | "chats" | "leaderboard" | "profile" | "search";

export const brandColor = (home: Pick<StudentHome, "branding"> | null) => {
  const c = home?.branding?.primaryColor;
  return c && /^#[0-9a-f]{6}$/i.test(c) ? c : "#4f46e5";
};

/**
 * The member portal's frame (docs/COURSES.md "Portal on phones"): one header row (the business's logo and name, search,
 * the bell and the member's avatar, whose menu holds My profile, Install app, Theme and Sign out), a hairline, then the
 * tabs (Community, Groups, Learning, Calendar, Members, Chats when member chat is on, Leaderboard) in a row that scrolls
 * sideways on phones with a swipe hint. Header and tabs stay at the top; both pad for the notch and the home bar.
 */
export async function PortalShell({
  sub,
  tab,
  home,
  children,
  wide = false,
}: {
  sub: string;
  tab: PortalTab;
  home: StudentHome;
  children: ReactNode;
  /** true: a course's wider pages; "xl": the Members tab's card grid. */
  wide?: boolean | "xl";
}) {
  const base = await portalBase(sub);
  const color = brandColor(home);
  const tabs: { key: PortalTab; label: string; href: string; icon: typeof BookOpen; badge?: number }[] = [
    { key: "community", label: "Community", href: portalHome(base), icon: MessagesSquare },
    { key: "groups", label: "Groups", href: `${base}/groups`, icon: LayoutGrid },
    { key: "learning", label: "Learning", href: `${base}/learning`, icon: BookOpen },
    { key: "calendar", label: "Calendar", href: `${base}/calendar`, icon: CalendarDays },
    { key: "members", label: portalWords(home.branding).Members, href: `${base}/members`, icon: Users },
    // Member chat, once the team turns it on.
    ...(home.unread_chats != null ? [{ key: "chats" as const, label: "Chats", href: `${base}/chats`, icon: MessageCircle, badge: home.unread_chats }] : []),
    { key: "leaderboard", label: "Leaderboard", href: `${base}/leaderboard`, icon: Trophy },
  ];
  const width = wide === "xl" ? "max-w-7xl" : wide ? "max-w-6xl" : "max-w-5xl";
  const sides = "pl-[max(1rem,env(safe-area-inset-left))] pr-[max(0.25rem,env(safe-area-inset-right))] sm:pl-6 sm:pr-4";
  // Their full name in the account menu; the team's own from their app login (1160).
  const name = (home.student?.name ?? home.student?.first_name)?.trim() ?? "";
  const iconButton = "relative flex size-11 items-center justify-center rounded-full transition hover:bg-black/[0.05] hover:text-black";
  return (
    // --brand: the portal's main buttons (SubmitButton) in the business's own colour.
    <div className="flex min-h-dvh flex-col bg-[var(--portal-canvas,#f6f6f8)] text-[var(--portal-ink,#0b0b10)]" style={{ "--brand": color } as CSSProperties}>
      {home.onboarding?.welcome || home.onboarding?.guidelines ? (
        <OnboardingDialog sub={sub} onboarding={home.onboarding} firstName={home.student?.first_name ?? null} businessName={home.business_name} color={color} />
      ) : null}
      <header className="sticky top-0 z-30 border-b border-black/[0.07] bg-white/90 pt-[env(safe-area-inset-top)] backdrop-blur-md">
        <div className="border-b border-black/[0.06]">
          <div data-portal-header className={`mx-auto flex h-14 items-center gap-1 ${width} ${sides}`}>
            <Link href={portalHome(base)} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg py-1.5 pr-2" aria-label={`${home.business_name} home`}>
              {home.branding?.logoUrl ? (
                <PortalLogo logo={home.branding.logoUrl} dark={home.branding.logoDarkUrl} className="h-8 max-w-[96px] shrink-0 rounded-lg object-contain sm:max-w-[140px]" />
              ) : (
                <span className="flex size-8 shrink-0 items-center justify-center rounded-lg text-sm font-bold text-white" style={{ backgroundColor: color }}>
                  {home.business_name.charAt(0).toUpperCase()}
                </span>
              )}
              <span className="min-w-0 truncate text-[15px] font-semibold tracking-tight sm:text-base">{home.business_name}</span>
            </Link>
            <div className="flex shrink-0 items-center text-black/60">
              {/* One search across posts, comments, members, courses and lessons (docs/COURSES.md "Portal search"). */}
              <Link href={`${base}/search`} prefetch={false} aria-label="Search" className={`${iconButton} ${tab === "search" ? "text-black" : ""}`}>
                <Search className="size-[22px]" aria-hidden="true" />
              </Link>
              <Link href={`${base}/notifications`} prefetch={false} aria-label={home.unread_notifications ? `Notifications, ${home.unread_notifications} new` : "Notifications"} className={iconButton}>
                <Bell className="size-[22px]" aria-hidden="true" />
                {home.unread_notifications ? (
                  <span className="absolute top-1.5 right-1.5 flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-bold text-white ring-2 ring-white" style={{ backgroundColor: color }}>
                    {home.unread_notifications > 9 ? "9+" : home.unread_notifications}
                  </span>
                ) : null}
              </Link>
              <AccountMenu sub={sub} base={base} name={name} email={home.student?.email ?? null} color={color} business={home.business_name} signOut={signOutAction.bind(null, sub)} />
            </div>
          </div>
        </div>
        <ScrollRow label="Portal" what="tabs" outerClassName={`mx-auto ${width}`} className="flex gap-1 overflow-x-auto px-2 [scrollbar-width:none] sm:px-4">
          {tabs.map((t) => {
            const on = t.key === tab;
            return (
              <Link
                key={t.key}
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={`relative flex h-11 shrink-0 items-center gap-1.5 rounded-lg px-3 text-sm whitespace-nowrap transition ${on ? "font-semibold text-black" : "font-medium text-black/55 hover:text-black"}`}
              >
                <t.icon className="hidden size-4 sm:block" aria-hidden="true" /> {t.label}
                {t.badge ? (
                  <span data-chat-unread className="flex h-[18px] min-w-[18px] items-center justify-center rounded-full px-1 text-[10px] font-bold text-white" style={{ backgroundColor: color }} aria-label={`${t.badge} unread`}>
                    {t.badge > 9 ? "9+" : t.badge}
                  </span>
                ) : null}
                {on ? <span data-tab-indicator aria-hidden="true" className="absolute inset-x-3 bottom-0 h-[3px] rounded-t-full" style={{ backgroundColor: color }} /> : null}
              </Link>
            );
          })}
        </ScrollRow>
      </header>
      <div className="flex-1">{children}</div>
      <footer className={`mx-auto flex w-full flex-wrap items-center justify-between gap-2 pt-2 pb-[max(2rem,env(safe-area-inset-bottom))] text-xs text-black/40 ${width} pl-[max(1rem,env(safe-area-inset-left))] pr-[max(1rem,env(safe-area-inset-right))] sm:pl-6 sm:pr-6`}>
        <span>© {new Date().getFullYear()} {home.business_name}</span>
        {home.legal ? <LegalLinks legal={home.legal} /> : null}
      </footer>
    </div>
  );
}

/**
 * The business's logo, and its dark-mode logo when there is one: the stylesheet shows the one for the portal's theme
 * (globals.css, data-portal-theme).
 */
export function PortalLogo({ logo, dark, alt = "", className }: { logo: string; dark?: string | null; alt?: string; className: string }) {
  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={logo} alt={alt} data-portal-logo="light" className={className} />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      {dark ? <img src={dark} alt={alt} data-portal-logo="dark" className={className} /> : null}
    </>
  );
}

/**
 * The business's own privacy policy and terms (brand kit), never the platform's: the portal belongs to the client.
 * Nothing when the business hasn't added them (docs/COURSES.md "Portal branding").
 */
export function LegalLinks({ legal, className = "" }: { legal: { privacyUrl: string | null; termsUrl: string | null }; className?: string }) {
  const links = [
    legal.privacyUrl ? { href: legal.privacyUrl, label: "Privacy" } : null,
    legal.termsUrl ? { href: legal.termsUrl, label: "Terms" } : null,
  ].filter((l): l is { href: string; label: string } => !!l);
  if (!links.length) return null;
  return (
    <p className={`flex items-center gap-3 text-xs text-black/45 ${className}`}>
      {links.map((l) => (
        <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer" className="hover:text-black hover:underline">
          {l.label}
        </a>
      ))}
    </p>
  );
}

/** "You're in" after paying from the portal (?paid=1). */
export function PaidBanner({ show, what }: { show: boolean; what: string }) {
  if (!show) return null;
  return (
    <p role="status" className="rounded-2xl bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800 ring-1 ring-emerald-200">
      Payment received. You now have access to {what}. 🎉
    </p>
  );
}
