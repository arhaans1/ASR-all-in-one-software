import type { StudentHome } from "@asr/core";
import { portalWords } from "@asr/core/portal-words";
import { Bell, BookOpen, Search, CalendarDays, LayoutGrid, MessageCircle, MessagesSquare, Trophy, UserRound, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import type { CSSProperties, ReactNode } from "react";
import { signOutAction } from "../actions";
import { ScrollRow } from "./scroll-row";
import { portalBase, portalHome } from "@/lib/portal-base";
import { OnboardingDialog } from "./onboarding";
import { InstallAppButton } from "./install-app";

export type PortalTab = "community" | "groups" | "learning" | "calendar" | "members" | "chats" | "leaderboard" | "profile" | "search";

export const brandColor = (home: Pick<StudentHome, "branding"> | null) => {
  const c = home?.branding?.primaryColor;
  return c && /^#[0-9a-f]{6}$/i.test(c) ? c : "#4f46e5";
};

/**
 * The member portal's frame: the business's name, then the tabs (Community, Groups, Learning,
 * Calendar, Members, Chats when member chat is on, Leaderboard, Profile). Mobile first: the tabs sit in one row that scrolls sideways on
 * small screens.
 */
export async function PortalShell({ sub, tab, home, children, wide = false }: { sub: string; tab: PortalTab; home: StudentHome; children: ReactNode; wide?: boolean }) {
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
    { key: "profile", label: "Profile", href: `${base}/account`, icon: UserRound },
  ];
  const initial = (home.student?.first_name ?? home.student?.email ?? "?").trim().charAt(0).toUpperCase();
  return (
    // --brand: the portal's main buttons (SubmitButton) in the business's own colour.
    <div className="min-h-screen bg-[var(--portal-canvas,#f6f6f8)] text-[var(--portal-ink,#0b0b10)]" style={{ "--brand": color } as CSSProperties}>
      {home.onboarding?.welcome || home.onboarding?.guidelines ? (
        <OnboardingDialog sub={sub} onboarding={home.onboarding} firstName={home.student?.first_name ?? null} businessName={home.business_name} color={color} />
      ) : null}
      <header className="sticky top-0 z-20 border-b border-black/5 bg-white/95 backdrop-blur">
        <div className={`mx-auto flex items-center gap-3 px-4 pt-3 sm:px-5 ${wide ? "max-w-6xl" : "max-w-5xl"}`}>
          {home.branding?.logoUrl ? (
            <PortalLogo logo={home.branding.logoUrl} dark={home.branding.logoDarkUrl} className="h-8 max-w-[140px] rounded-lg object-contain" />
          ) : (
            <span className="flex size-8 items-center justify-center rounded-lg text-sm font-bold text-white" style={{ backgroundColor: color }}>
              {home.business_name.charAt(0).toUpperCase()}
            </span>
          )}
          <p className="min-w-0 truncate font-semibold">{home.business_name}</p>
          <div className="ml-auto flex items-center gap-3">
            {/* Installs this portal as its own app, in the business's name (docs/COURSES.md "Install the portal as an app"). */}
            <InstallAppButton base={base} name={home.business_name} color={color} />
            {/* One search across posts, comments, members, courses and lessons (docs/COURSES.md "Portal search"). */}
            <Link href={`${base}/search`} prefetch={false} aria-label="Search" className={`flex size-8 items-center justify-center rounded-full hover:bg-black/5 hover:text-black ${tab === "search" ? "text-black" : "text-black/60"}`}>
              <Search className="size-5" aria-hidden="true" />
            </Link>
            <Link href={`${base}/notifications`} prefetch={false} aria-label={home.unread_notifications ? `Notifications, ${home.unread_notifications} new` : "Notifications"} className="relative flex size-8 items-center justify-center rounded-full text-black/60 hover:bg-black/5 hover:text-black">
              <Bell className="size-5" aria-hidden="true" />
              {home.unread_notifications ? (
                <span className="absolute -top-0.5 -right-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white" style={{ backgroundColor: color }}>
                  {home.unread_notifications > 9 ? "9+" : home.unread_notifications}
                </span>
              ) : null}
            </Link>
            <form action={signOutAction.bind(null, sub)}>
              <button className="text-sm text-black/50 hover:text-black">Sign out</button>
            </form>
            <Link href={`${base}/account`} aria-label="Your profile" className="flex size-8 items-center justify-center rounded-full bg-black/5 text-sm font-semibold">
              {initial}
            </Link>
          </div>
        </div>
        <ScrollRow label="Portal" what="tabs" outerClassName={`mx-auto ${wide ? "max-w-6xl" : "max-w-5xl"}`} className="flex gap-1 overflow-x-auto px-2 [scrollbar-width:none] sm:px-3">
          {tabs.map((t) => {
            const on = t.key === tab;
            return (
              <Link
                key={t.key}
                href={t.href}
                aria-current={on ? "page" : undefined}
                className={`flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2.5 text-[13px] whitespace-nowrap sm:px-3 sm:text-sm ${on ? "font-semibold text-black" : "border-transparent text-black/55 hover:text-black"}`}
                style={on ? { borderColor: color } : undefined}
              >
                <t.icon className="hidden size-4 sm:block" aria-hidden="true" /> {t.label}
                {t.badge ? (
                  <span data-chat-unread className="flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold text-white" style={{ backgroundColor: color }} aria-label={`${t.badge} unread`}>
                    {t.badge > 9 ? "9+" : t.badge}
                  </span>
                ) : null}
              </Link>
            );
          })}
        </ScrollRow>
      </header>
      {children}
      <footer className={`mx-auto flex flex-wrap items-center justify-between gap-2 px-4 pt-4 pb-8 text-xs text-black/40 sm:px-5 ${wide ? "max-w-6xl" : "max-w-5xl"}`}>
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
