import { studentEvents, type RailBox, type StudentHome, type StudentSpace } from "@asr/core";
import { portalWords } from "@asr/core/portal-words";
import { AppWindow, Bell, BookOpen, Bookmark, CalendarDays, ChevronDown, Clapperboard, Ellipsis, ExternalLink, Gift, Hash, Lock, MessageCircle, MessagesSquare, Plus, Route, Rss, Search, Target, Trophy, Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { Fragment, Suspense, type ReactNode } from "react";
import { signOutAction } from "../actions";
import { portalBase, portalHome } from "@/lib/portal-base";
import { portalTx, portalViewer } from "@/lib/learn";
import { OnboardingDialog } from "./onboarding";
import { AccountMenu } from "./account-menu";
import { weekBoard } from "./board-data";
import { EngagementPulse } from "./engagement/pulse";
import { appsOnFor, growthNavFor, levelLooksFor, portalFor, recordingsOnFor, shellFor } from "./load";
import { PreviewAs } from "./preview-as";
import { NamedIcon } from "./icon";
import { Drawer, DrawerButton, MoreTab, ShellProvider, SidebarFrame } from "./shell-client";
import { LeaderboardWidget } from "./leaderboard-widget";
import { nameBadgesFor } from "./name-badges";
import { brandColor } from "./brand-color";
import { sectionTitle } from "./ui";

export type PortalTab = "community" | "groups" | "learning" | "calendar" | "members" | "chats" | "leaderboard" | "profile" | "search" | "saved" | "challenges" | "recordings" | "apps" | "journey" | "rewards";
/** The main tab a page sits under (Challenges, Journey and Rewards under Leaderboard, Recordings under Events, Apps under Feed). */
const mainTabOf = (tab: PortalTab): PortalTab =>
  tab === "challenges" || tab === "journey" || tab === "rewards" ? "leaderboard" : tab === "recordings" ? "calendar" : tab === "apps" ? "community" : tab;

export { brandColor };

const card = "rounded-[var(--radius-card,16px)] bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]";
const count = (n: number) => (n > 99 ? "99+" : String(n));

/**
 * The member portal's frame (docs/PORTAL-THEME.md "The portal shell"), drawn in the portal's one theme.
 *
 * Desktop (1024px and up): a sticky top bar (logo and name, the tabs Feed, Courses, Events and Leaderboard plus the
 * team's own menu tabs with a More overflow, search, the bell and the avatar menu), a collapsible left sidebar (Create
 * post, Feed, Messages, Members, Search, the groups with their channels and unread counts, locked groups with a lock
 * that opens their Upgrade page, the team's links and promo card), the page in the middle and, on feed pages, a right
 * rail with the leaderboard and upcoming events.
 *
 * Phones and tablets: a top bar (menu, logo, search, bell, avatar), the sidebar in a drawer from the left, the right
 * rail's cards under the page, and bottom tabs (Feed, Courses, Events, Leaderboard, More) above the home bar.
 */
export async function PortalShell({
  sub,
  tab,
  home,
  children,
  wide = false,
  rail,
  active,
}: {
  sub: string;
  tab: PortalTab;
  home: StudentHome;
  children: ReactNode;
  /** Pages that use the full width (a course, the Members tab). */
  wide?: boolean;
  /**
   * The right rail, in the team's order (docs/COMMUNITY.md "Right rail"): the feed gives its own cards by box; the
   * leaderboard and upcoming events are the shell's. Left out on pages without a rail (`false`); `true` shows only the
   * shell's two.
   */
  rail?: RailCards | boolean;
  /** The community and channel open in the middle, highlighted in the sidebar. */
  active?: { community?: string | null; channel?: string | null };
}) {
  const base = await portalBase(sub);
  const homeHref = portalHome(base);
  const color = brandColor(home);
  const words = portalWords(home.branding);
  const viewer = await portalViewer(sub);
  const showRail = rail !== undefined && rail !== false;
  const [{ shell, unread }, portal, recordings, apps, growth, looks] = await Promise.all([
    shellFor(sub),
    viewer ? portalFor(sub, viewer.contactId, viewer.preview) : Promise.resolve(null),
    recordingsOnFor(sub),
    appsOnFor(sub),
    growthNavFor(sub),
    showRail ? levelLooksFor(sub) : null,
  ]);
  const space: StudentSpace = portal?.space ?? { general: null, groups: [], courses: [] };
  const name = (home.student?.name ?? home.student?.first_name)?.trim() ?? "";

  const mainTabs: { key: PortalTab; label: string; href: string; icon: typeof BookOpen }[] = [
    { key: "community", label: "Feed", href: homeHref, icon: Rss },
    { key: "learning", label: "Courses", href: `${base}/learning`, icon: BookOpen },
    { key: "calendar", label: "Events", href: `${base}/calendar`, icon: CalendarDays },
    { key: "leaderboard", label: "Leaderboard", href: `${base}/leaderboard`, icon: Trophy },
  ];
  // The team's own tabs (Branding → Menu tabs, or set_portal_menu_tabs): two show, the rest under More.
  const menuTabs = shell.menu_tabs.map((t) => ({ ...t, href: t.url.startsWith("/") ? `${base}${t.url === "/" ? "" : t.url}` : t.url, external: !t.url.startsWith("/") }));
  const shown = menuTabs.slice(0, 2);
  const overflow = menuTabs.slice(2);
  // The menus' text, colours and backgrounds come from the theme (docs/PORTAL-THEME.md "Menu styling", globals.css).
  const tabClass = "portal-menu-item flex h-10 min-w-0 items-center gap-1.5 rounded-full px-3.5 whitespace-nowrap @max-[40rem]:px-2.5 transition duration-200";
  // The tabs always stay on one line: on a narrow bar the team's own tabs move under More, then the padding and the icons
  // go. The main tabs only shrink when nothing else is left (a fraction of a pixel short would cut a whole letter).
  const mainTab = `${tabClass} @min-[36rem]:shrink-0`;
  const tabIcon = "size-4 shrink-0 @max-[36rem]:hidden";
  const menuLink = (t: (typeof menuTabs)[number]) => ({ href: t.href, target: t.new_tab ? "_blank" : undefined, rel: t.new_tab || t.external ? "noopener noreferrer" : undefined });
  const phoneTab = "portal-menu-item my-1 flex min-h-12 min-w-11 flex-col items-center justify-center gap-0.5 rounded-xl transition duration-200";
  const iconButton = "relative flex size-11 items-center justify-center rounded-full text-[var(--muted)] transition duration-200 hover:bg-black/[0.05] hover:text-black";

  const sidebar = <SidebarNav sub={sub} base={base} homeHref={homeHref} tab={tab} space={space} home={home} unread={unread} shell={shell} active={active} words={words} recordings={recordings} apps={apps} growth={growth} />;

  return (
    <ShellProvider>
      <div data-portal-canvas data-portal-shell className="flex min-h-dvh flex-col text-[var(--portal-ink,#0b0b10)]" style={{ "--brand": color } as React.CSSProperties}>
        <a href="#portal-main" className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-lg focus:bg-white focus:px-3 focus:py-2">
          Skip to content
        </a>
        {home.onboarding?.welcome || home.onboarding?.guidelines ? (
          <OnboardingDialog sub={sub} onboarding={home.onboarding} firstName={home.student?.first_name ?? null} businessName={home.business_name} color={color} />
        ) : null}
        <header className="sticky top-0 z-30 border-b border-black/[0.07] bg-white/90 pt-[env(safe-area-inset-top)] backdrop-blur-md">
          <div data-portal-header className="mx-auto flex h-16 max-w-[1440px] items-center gap-2 pr-[max(0.5rem,env(safe-area-inset-right))] pl-[max(0.5rem,env(safe-area-inset-left))] lg:px-5">
            <DrawerButton className={`${iconButton} lg:hidden`} unread={home.unread_chats ?? 0} />
            <Link href={homeHref} className="flex min-w-0 items-center gap-2.5 rounded-lg py-1 pr-2 lg:w-[236px] lg:shrink-0" aria-label={`${home.business_name} home`}>
              {home.branding?.logoUrl ? (
                <PortalLogo logo={home.branding.logoUrl} dark={home.branding.logoDarkUrl} className="h-8 max-w-[110px] shrink-0 rounded-lg object-contain lg:h-11 lg:max-w-[150px]" />
              ) : (
                <span className="flex size-8 shrink-0 items-center justify-center rounded-[var(--radius-control,12px)] text-sm font-bold text-white lg:size-10" style={{ backgroundColor: color }}>
                  {home.business_name.charAt(0).toUpperCase()}
                </span>
              )}
              <span className="min-w-0 truncate text-[15px] font-semibold tracking-tight lg:text-base">{home.business_name}</span>
            </Link>
            <nav aria-label="Portal" data-portal-menu="top" className="@container hidden min-w-0 flex-1 justify-center lg:flex">
              <div data-portal-top-menu className="portal-menu-strip flex max-w-full min-w-0 items-center gap-1">
                {mainTabs.map((t) => (
                  <Link key={t.key} href={t.href} aria-current={t.key === mainTabOf(tab) ? "page" : undefined} className={mainTab}>
                    <t.icon className={tabIcon} aria-hidden="true" /> <span className="portal-menu-label truncate">{t.label}</span>
                  </Link>
                ))}
                {shown.map((t) => (
                  <a key={t.href} {...menuLink(t)} title={t.label} className={`${tabClass} max-w-44 @max-[48rem]:hidden`}>
                    <NamedIcon name={t.icon} className="size-4" /> <span className="portal-menu-label truncate">{t.label}</span>
                  </a>
                ))}
                {menuTabs.length ? (
                  <details className={`relative shrink-0 ${overflow.length ? "" : "@min-[48rem]:hidden"}`}>
                    <summary className={`${tabClass} cursor-pointer list-none [&::-webkit-details-marker]:hidden`}>
                      <span className="portal-menu-label">More</span> <ChevronDown className="size-3.5" aria-hidden="true" />
                    </summary>
                    <div className="absolute top-11 right-0 z-40 w-56 rounded-[var(--radius-card,16px)] bg-white p-1.5 shadow-xl ring-1 ring-black/10">
                      {menuTabs.map((t, i) => (
                        <a key={t.href} {...menuLink(t)} className={`flex min-h-11 items-center gap-2.5 rounded-lg px-3 text-sm hover:bg-black/[0.04] ${i < shown.length ? "@min-[48rem]:hidden" : ""}`}>
                          <NamedIcon name={t.icon} className="size-4 text-[var(--muted)]" /> {t.label}
                        </a>
                      ))}
                    </div>
                  </details>
                ) : null}
              </div>
            </nav>
            <div className="ml-auto flex shrink-0 items-center lg:ml-0">
              <Suspense fallback={null}>
                <PreviewAs sub={sub} path={tab === "leaderboard" ? "/leaderboard" : ""} className={iconButton} />
              </Suspense>
              <Link href={`${base}/search`} prefetch={false} aria-label="Search" className={`${iconButton} ${tab === "search" ? "text-black" : ""}`}>
                <Search className="size-[22px]" aria-hidden="true" />
              </Link>
              <Link href={`${base}/notifications`} prefetch={false} aria-label={home.unread_notifications ? `Notifications, ${home.unread_notifications} new` : "Notifications"} className={iconButton}>
                <Bell className="size-[22px]" aria-hidden="true" />
                {home.unread_notifications ? (
                  <span className="absolute top-0.5 right-0.5 flex h-5 min-w-5 items-center justify-center rounded-full px-1 text-xs leading-none font-bold text-white ring-2 ring-white" style={{ backgroundColor: color }}>
                    {home.unread_notifications > 9 ? "9+" : home.unread_notifications}
                  </span>
                ) : null}
              </Link>
              <AccountMenu sub={sub} base={base} name={name} email={home.student?.email ?? null} color={color} business={home.business_name} signOut={signOutAction.bind(null, sub)} />
            </div>
          </div>
        </header>
        <Drawer label="Menu">{sidebar}</Drawer>
        <div className="mx-auto flex w-full max-w-[1440px] flex-1">
          <SidebarFrame collapsedChildren={<CollapsedNav base={base} homeHref={homeHref} tab={tab} space={space} home={home} recordings={recordings} apps={apps} growth={growth} />}>{sidebar}</SidebarFrame>
          <div className="flex min-w-0 flex-1 flex-col pb-[calc(4.5rem+env(safe-area-inset-bottom))] lg:pb-0">
            <div className={showRail ? "lg:grid lg:grid-cols-[minmax(0,1fr)_280px] lg:gap-2 xl:grid-cols-[minmax(0,1fr)_300px] lg:pr-5" : ""}>
              <main id="portal-main" className="min-w-0">
                {children}
              </main>
              {showRail ? (
                <aside aria-label="More from the community" data-portal-rail className="space-y-4 px-2 pb-6 sm:px-4 lg:sticky lg:top-[calc(4rem+env(safe-area-inset-top))] lg:max-h-[calc(100dvh-4rem)] lg:-mr-2.5 lg:self-start lg:overflow-y-auto lg:pr-2.5 lg:pl-0 lg:pt-6">
                  {(looks?.rail ?? []).map((box) =>
                    !box.show ? null : box.key === "leaderboard" ? (
                      <Suspense key={box.key} fallback={<RailSkeleton />}>
                        {/* The feed has the short card at its top on phones (phone-leaderboard.tsx). */}
                        <div className={rail === true ? undefined : "hidden lg:block"}>
                          <RailLeaderboard sub={sub} base={base} color={color} />
                        </div>
                      </Suspense>
                    ) : box.key === "events" ? (
                      <Suspense key={box.key} fallback={<RailSkeleton />}>
                        <RailEvents sub={sub} base={base} />
                      </Suspense>
                    ) : rail === true ? null : (
                      <Fragment key={box.key}>{rail?.[box.key]}</Fragment>
                    ),
                  )}
                  {/* "+N points" toasts and celebrations, whether or not the leaderboard box shows. */}
                  <EngagementPulse sub={sub} shareUrl={`${base}/leaderboard`} />
                </aside>
              ) : null}
            </div>
            <footer className="mt-auto w-full px-2 pb-6 text-[13px] sm:px-4 xl:px-6">
              <div className="portal-sheet flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-[var(--radius-card,16px)] px-4 py-2.5">
                <span className="text-[var(--muted)]">© {new Date().getFullYear()} {home.business_name}</span>
                {home.legal ? <LegalLinks legal={home.legal} /> : null}
              </div>
            </footer>
          </div>
        </div>
        {/* Phones and tablets: the main tabs at the bottom, above the home bar. */}
        <nav aria-label="Portal" data-portal-bottom-tabs data-portal-menu="top" className="portal-menu-bar fixed inset-x-0 bottom-0 z-30 border-t border-black/[0.07] pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden">
          {/* Columns fit their labels, so "Leaderboard" isn't cut on a 320 px phone. */}
          <div className="mx-auto grid max-w-xl grid-cols-[repeat(5,auto)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)]">
            {mainTabs.map((t) => {
              const on = t.key === mainTabOf(tab);
              return (
                <Link key={t.key} href={t.href} aria-current={on ? "page" : undefined} className={phoneTab}>
                  <t.icon className="size-[22px] shrink-0" aria-hidden="true" />
                  <span className="portal-menu-label max-w-full truncate">{t.label}</span>
                </Link>
              );
            })}
            <MoreTab className={phoneTab}>
              <Ellipsis className="size-[22px]" aria-hidden="true" />
              <span className="portal-menu-label">More</span>
            </MoreTab>
          </div>
        </nav>
      </div>
    </ShellProvider>
  );
}

type ShellData = Awaited<ReturnType<typeof shellFor>>;
/** The feed page's own rail cards, by box. */
export type RailCards = Partial<Record<RailBox, ReactNode>>;

/** The sidebar (desktop) and the drawer (phones): where to go, the groups and their channels, the team's links and promo. */
function SidebarNav({
  sub: _sub,
  base,
  homeHref,
  tab,
  space,
  home,
  unread,
  shell,
  active,
  words,
  recordings,
  apps,
  growth,
}: {
  sub: string;
  base: string;
  homeHref: string;
  tab: PortalTab;
  space: StudentSpace;
  home: StudentHome;
  unread: ShellData["unread"];
  shell: ShellData["shell"];
  active?: { community?: string | null; channel?: string | null };
  words: ReturnType<typeof portalWords>;
  /** Engagement → Events & replays has the Recordings page on. */
  recordings: boolean;
  /** The community has mini apps (docs/COMMUNITY.md "Mini apps"). */
  apps: boolean;
  growth: { journey: boolean; rewards: boolean };
}) {
  // The current page's row is highlighted through aria-current (globals.css .portal-menu-item).
  const row = "portal-menu-item flex min-h-11 items-center gap-2.5 rounded-[var(--radius-control,12px)] px-3 transition duration-200";
  const badge = (n: number, label: string, chat = false) =>
    n > 0 ? (
      <span data-unread data-chat-unread={chat || undefined} aria-label={`${n} ${label}`} className="ml-auto flex h-5 min-w-5 shrink-0 items-center justify-center rounded-full bg-[var(--primary)] px-1.5 text-xs leading-none font-bold text-[var(--primary-fg)]">
        {count(n)}
      </span>
    ) : null;
  const general = space.general?.access ? space.general : null;
  const channelLink = (communityId: string, channelId: string) => (general && communityId === general.id ? `${homeHref}?c=${channelId}` : `${base}/groups/${communityId}?c=${channelId}`);
  const channelsOf = (communityId: string, channels: { id: string; name: string; emoji: string | null; icon: string | null }[]) =>
    channels.length > 1 ? (
      <ul className="mt-0.5 mb-1 ml-4 space-y-0.5 border-l border-black/[0.07] pl-2">
        {channels.map((c) => {
          const n = unread[communityId]?.[c.id] ?? 0;
          const on = active?.community === communityId && active?.channel === c.id;
          return (
            <li key={c.id}>
              <Link href={channelLink(communityId, c.id)} aria-current={on ? "page" : undefined} data-sidebar-channel={c.id} title={c.name} data-has-unread={n ? "" : undefined} className={`${row} portal-menu-sub min-h-10`}>
                <NamedIcon name={c.icon} emoji={c.emoji} fallback={<Hash className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />} className="size-3.5" />
                <span className="portal-menu-label min-w-0 flex-1 truncate">{c.name}</span>
                {badge(n, "unread")}
              </Link>
            </li>
          );
        })}
      </ul>
    ) : null;
  const total = (communityId: string) => Object.values(unread[communityId] ?? {}).reduce((a, b) => a + b, 0);
  return (
    <nav aria-label="Community" className="flex flex-1 flex-col gap-1 px-3 pb-3 lg:px-2">
      {general ? (
        <Link href={`${homeHref}?compose=1#compose`} data-create-post className="mb-2 flex h-11 items-center justify-center gap-2 rounded-[var(--radius-control,12px)] text-sm font-semibold text-white shadow-sm hover:opacity-90" style={{ backgroundColor: "var(--primary)" }}>
          <Plus className="size-4" aria-hidden="true" /> Create post
        </Link>
      ) : null}
      <Link href={homeHref} aria-current={tab === "community" && !active?.channel ? "page" : undefined} className={row}>
        <Rss className="size-[18px] shrink-0" aria-hidden="true" /> <span className="portal-menu-label min-w-0 flex-1 truncate">Feed</span>
        {general ? badge(total(general.id), "unread posts") : null}
      </Link>
      {general?.channels ? channelsOf(general.id, general.channels) : null}
      {home.unread_chats != null ? (
        <Link href={`${base}/messages`} aria-current={tab === "chats" ? "page" : undefined} className={row}>
          <MessageCircle className="size-[18px] shrink-0" aria-hidden="true" /> <span className="portal-menu-label min-w-0 flex-1 truncate">Messages</span>
          {badge(home.unread_chats, "unread messages", true)}
        </Link>
      ) : null}
      <Link href={`${base}/members`} aria-current={tab === "members" ? "page" : undefined} className={row}>
        <Users className="size-[18px] shrink-0" aria-hidden="true" /> <span className="portal-menu-label min-w-0 truncate">{words.Members}</span>
      </Link>
      <Link href={`${base}/saved`} data-saved-link aria-current={tab === "saved" ? "page" : undefined} className={row}><Bookmark className="size-[18px] shrink-0" aria-hidden="true" /> <span className="portal-menu-label min-w-0 truncate">Saved</span></Link>
      <Link href={`${base}/challenges`} data-nav-challenges aria-current={tab === "challenges" ? "page" : undefined} className={row}>
        <Target className="size-[18px] shrink-0" aria-hidden="true" /> <span className="portal-menu-label min-w-0 truncate">Challenges</span>
      </Link>
      {growth.journey ? (
        <Link href={`${base}/journey`} data-nav-journey aria-current={tab === "journey" ? "page" : undefined} className={row}>
          <Route className="size-[18px] shrink-0" aria-hidden="true" /> <span className="portal-menu-label min-w-0 truncate">My journey</span>
        </Link>
      ) : null}
      {growth.rewards ? (
        <Link href={`${base}/rewards`} data-nav-rewards aria-current={tab === "rewards" ? "page" : undefined} className={row}>
          <Gift className="size-[18px] shrink-0" aria-hidden="true" /> <span className="portal-menu-label min-w-0 truncate">Rewards</span>
        </Link>
      ) : null}
      {recordings ? (
        <Link href={`${base}/recordings`} data-nav-recordings aria-current={tab === "recordings" ? "page" : undefined} className={row}>
          <Clapperboard className="size-[18px] shrink-0" aria-hidden="true" /> <span className="portal-menu-label min-w-0 truncate">Recordings</span>
        </Link>
      ) : null}
      {apps ? (
        <Link href={`${base}/apps`} data-nav-apps aria-current={tab === "apps" ? "page" : undefined} className={row}>
          <AppWindow className="size-[18px] shrink-0" aria-hidden="true" /> <span className="portal-menu-label min-w-0 truncate">Apps</span>
        </Link>
      ) : null}
      <Link href={`${base}/search`} prefetch={false} aria-current={tab === "search" ? "page" : undefined} className={`${row} lg:hidden`}>
        <Search className="size-[18px] shrink-0" aria-hidden="true" /> <span className="portal-menu-label min-w-0 truncate">Search</span>
      </Link>
      {space.groups.length ? (
        <>
          <p className="portal-menu-heading mt-4 mb-1 px-3 tracking-wider uppercase">Groups</p>
          <ul className="space-y-0.5">
            {space.groups.map((g) => {
              const on = active?.community === g.id;
              const n = g.access ? total(g.id) : 0;
              const icon = (
                <span
                  className="flex size-7 shrink-0 items-center justify-center rounded-lg bg-cover bg-center text-white"
                  style={g.icon_url || g.cover_image_url ? { backgroundImage: `url(${JSON.stringify(g.icon_url || g.cover_image_url)})` } : { backgroundColor: g.access ? "var(--primary)" : "#a1a1aa" }}
                >
                  {g.icon_url || g.cover_image_url ? null : <Users className="size-3.5" aria-hidden="true" />}
                </span>
              );
              if (!g.access) {
                return (
                  <li key={g.id}>
                    <Link href={`${base}/groups/${g.id}`} data-locked-group aria-label={`${g.name} (locked: see how to join)`} aria-current={on ? "page" : undefined} className={row}>
                      {icon}
                      <span title={g.name} className="portal-menu-label min-w-0 flex-1 truncate">{g.name}</span>
                      <Lock className="size-3.5 shrink-0 opacity-70" aria-hidden="true" />
                    </Link>
                  </li>
                );
              }
              return (
                <li key={g.id}>
                  <Link href={`${base}/groups/${g.id}`} aria-current={on && !active?.channel ? "page" : undefined} className={row}>
                    {icon}
                    <span title={g.name} className="portal-menu-label min-w-0 flex-1 truncate">{g.name}</span>
                    {on ? null : badge(n, "unread posts")}
                  </Link>
                  {on && g.channels ? channelsOf(g.id, g.channels) : null}
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {shell.links.length ? (
        <>
          <p className="portal-menu-heading mt-4 mb-1 px-3 tracking-wider uppercase">Links</p>
          <ul className="space-y-0.5" data-sidebar-links>
            {shell.links.map((l, i) => {
              const href = l.url.startsWith("/") ? `${base}${l.url === "/" ? "" : l.url}` : l.url;
              const external = !l.url.startsWith("/");
              return (
                <li key={`${l.url}-${i}`}>
                  <a href={href} target={l.open_in_new_tab ? "_blank" : undefined} rel={external || l.open_in_new_tab ? "noopener noreferrer" : undefined} className={row}>
                    <NamedIcon name={l.icon} fallback={<ExternalLink className="size-4 shrink-0 opacity-70" aria-hidden="true" />} className="size-[18px]" />
                    <span title={l.label} className="portal-menu-label min-w-0 flex-1 truncate">{l.label}</span>
                    {l.open_in_new_tab ? <ExternalLink className="size-3.5 shrink-0 opacity-60" aria-label="Opens in a new tab" /> : null}
                  </a>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}
      {shell.promo ? (
        <div className="mt-auto pt-4">
          <div data-sidebar-promo className={`overflow-hidden ${card} !bg-[var(--surface-alt,#f6f6f8)]`}>
            {shell.promo.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- the team's own image
              <img src={shell.promo.image_url} alt="" loading="lazy" className="aspect-[16/9] w-full object-cover" />
            ) : null}
            <div className="p-3.5">
              <p className="text-sm font-semibold">{shell.promo.title}</p>
              {shell.promo.text ? <p className="mt-1 text-[13px] text-[var(--muted)]">{shell.promo.text}</p> : null}
              {shell.promo.button_label && shell.promo.button_url ? (
                <a
                  href={shell.promo.button_url.startsWith("/") ? `${base}${shell.promo.button_url}` : shell.promo.button_url}
                  target={shell.promo.button_url.startsWith("/") ? undefined : "_blank"}
                  rel={shell.promo.button_url.startsWith("/") ? undefined : "noopener noreferrer"}
                  className="mt-3 flex h-10 items-center justify-center rounded-[var(--radius-control,12px)] text-sm font-semibold"
                  style={{ backgroundColor: "var(--primary)", color: "var(--primary-fg)" }}
                >
                  {shell.promo.button_label}
                </a>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </nav>
  );
}

/** The collapsed sidebar: icons only, each with its name for screen readers and on hover. */
function CollapsedNav({
  base,
  homeHref,
  tab,
  space,
  home,
  recordings,
  apps,
  growth,
}: {
  base: string;
  homeHref: string;
  tab: PortalTab;
  space: StudentSpace;
  home: StudentHome;
  recordings: boolean;
  apps: boolean;
  growth: { journey: boolean; rewards: boolean };
}) {
  const item = "portal-menu-item flex size-11 items-center justify-center rounded-[var(--radius-control,12px)] transition duration-200";
  return (
    <nav aria-label="Community" className="flex flex-col items-center gap-1 px-2 pb-3">
      <Link href={homeHref} title="Feed" aria-label="Feed" aria-current={tab === "community" ? "page" : undefined} className={item}>
        <Rss className="size-5" aria-hidden="true" />
      </Link>
      {home.unread_chats != null ? (
        <Link href={`${base}/messages`} title="Messages" aria-label="Messages" aria-current={tab === "chats" ? "page" : undefined} className={item}>
          <MessageCircle className="size-5" aria-hidden="true" />
        </Link>
      ) : null}
      <Link href={`${base}/members`} title="Members" aria-label="Members" aria-current={tab === "members" ? "page" : undefined} className={item}>
        <Users className="size-5" aria-hidden="true" />
      </Link>
      <Link href={`${base}/groups`} title="Groups" aria-label="Groups" aria-current={tab === "groups" ? "page" : undefined} className={item}>
        <MessagesSquare className="size-5" aria-hidden="true" />
      </Link>
      <Link href={`${base}/challenges`} data-nav-challenges title="Challenges" aria-label="Challenges" aria-current={tab === "challenges" ? "page" : undefined} className={item}>
        <Target className="size-5" aria-hidden="true" />
      </Link>
      {growth.journey ? (
        <Link href={`${base}/journey`} data-nav-journey title="My journey" aria-label="My journey" aria-current={tab === "journey" ? "page" : undefined} className={item}>
          <Route className="size-5" aria-hidden="true" />
        </Link>
      ) : null}
      {growth.rewards ? (
        <Link href={`${base}/rewards`} data-nav-rewards title="Rewards" aria-label="Rewards" aria-current={tab === "rewards" ? "page" : undefined} className={item}>
          <Gift className="size-5" aria-hidden="true" />
        </Link>
      ) : null}
      {recordings ? (
        <Link href={`${base}/recordings`} data-nav-recordings title="Recordings" aria-label="Recordings" aria-current={tab === "recordings" ? "page" : undefined} className={item}>
          <Clapperboard className="size-5" aria-hidden="true" />
        </Link>
      ) : null}
      {apps ? (
        <Link href={`${base}/apps`} data-nav-apps title="Apps" aria-label="Apps" aria-current={tab === "apps" ? "page" : undefined} className={item}>
          <AppWindow className="size-5" aria-hidden="true" />
        </Link>
      ) : null}
      {space.groups.slice(0, 8).map((g) => (
        <Link key={g.id} href={`${base}/groups/${g.id}`} title={g.name} aria-label={g.access ? g.name : `${g.name} (locked)`} className="relative flex size-11 items-center justify-center">
          <span
            className="flex size-8 items-center justify-center rounded-lg bg-cover bg-center text-[13px] font-bold text-white"
            style={g.icon_url || g.cover_image_url ? { backgroundImage: `url(${JSON.stringify(g.icon_url || g.cover_image_url)})` } : { backgroundColor: g.access ? "var(--primary)" : "#a1a1aa" }}
          >
            {g.icon_url || g.cover_image_url ? null : g.name.charAt(0).toUpperCase()}
          </span>
          {g.access ? null : <Lock className="absolute right-0.5 bottom-0.5 size-3 rounded-full bg-white p-0.5 text-[var(--muted)]" aria-hidden="true" />}
        </Link>
      ))}
    </nav>
  );
}

/** The right rail's leaderboard (top 10 and the member's own rank). Streamed after the page. */
async function RailLeaderboard({ sub, base, color }: { sub: string; base: string; color: string }) {
  const [card, { levels }] = await Promise.all([weekBoard(sub), levelLooksFor(sub)]);
  return card ? <LeaderboardWidget sub={sub} initial={card} earned={nameBadgesFor(sub, card.top.map((r) => r.contact_id))} href={`${base}/leaderboard`} levels={levels} color={color} /> : null;
}

/** The right rail's next few events. Streamed after the page. */
async function RailEvents({ sub, base }: { sub: string; base: string }) {
  const viewer = await portalViewer(sub);
  if (!viewer) return null;
  const events = await portalTx((tx) => studentEvents(tx, sub, viewer.contactId)).catch((error) => {
    console.error("portal rail events failed", error);
    return null;
  });
  if (!events) return null;
  const now = Date.now();
  const upcoming = events.events.filter((e) => new Date(e.starts_at).getTime() + e.duration_minutes * 60_000 > now).slice(0, 5);
  const when = new Intl.DateTimeFormat("en-IN", { timeZone: events.timezone, weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
  return (
    <section aria-labelledby="rail-events" data-rail-events className={`${card} p-4`}>
      <h2 id="rail-events" className={`flex items-center gap-2 ${sectionTitle}`}>
        <CalendarDays className="size-4 text-[var(--primary-ink)]" aria-hidden="true" /> Upcoming events
      </h2>
      {upcoming.length ? (
        <ul className="mt-2 space-y-1">
          {upcoming.map((e) => (
            <li key={`${e.id}-${e.starts_at}`}>
              <Link href={`${base}/calendar/${e.id}?at=${encodeURIComponent(new Date(e.starts_at).toISOString())}`} className="-mx-1.5 flex min-h-11 flex-col justify-center rounded-lg px-1.5 py-1.5 hover:bg-black/[0.03]">
                <span className="truncate text-[15px] font-medium">{e.title}</span>
                <span className="text-[13px] text-[var(--muted)]">
                  {when.format(new Date(e.starts_at))}
                  {e.kind === "group" ? ` · ${e.community_name}` : ""}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-[var(--muted)]">No events coming up.</p>
      )}
      <Link href={`${base}/calendar`} className="mt-1 -mb-1 flex h-10 items-center justify-center rounded-[var(--radius-control,12px)] text-[13px] font-medium text-[var(--link,#4f46e5)] hover:bg-black/[0.03]">
        See the calendar
      </Link>
    </section>
  );
}

function RailSkeleton() {
  return (
    <div className={`${card} space-y-2.5 p-4`} aria-hidden="true">
      <div className="h-4 w-32 animate-pulse rounded bg-black/[0.07]" />
      {[0, 1, 2, 3].map((j) => (
        <div key={j} className="h-8 animate-pulse rounded-lg bg-black/[0.05]" />
      ))}
    </div>
  );
}

/**
 * The business's logo, and its dark logo when there is one: shown only when the portal's theme is dark (globals.css,
 * data-portal-dark).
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
    <p className={`flex items-center gap-3 text-[13px] text-[var(--muted)] ${className}`}>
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
