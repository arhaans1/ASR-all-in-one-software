import {
  agencyChatOff,
  commClientUnread,
  hasMyTeam,
  canManage,
  isPaused,
  listTeamNotifications,
  supportCanChat,
  getOnboardingVideoFor,
  menuLinkUrl,
  MODULES,
  onboardingLockHref,
  modulePath,
  type ModuleKey,
  PAUSE_REASONS,
  visibleModules,
} from "@asr/core";
import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { CallDock } from "@/components/comm-calls/call-dock";
import { UploadTray } from "@/components/uploads/upload-tray";
import type { NavIcon, NavItem, NavSection } from "@/components/shell/icons";
import { TeamAlerts } from "@/components/team-alerts";
import { AgencyPausedPage, AgencyPauseBanner } from "@/components/agency-billing-pause";
import {
  asUser,
  canUseLibrary,
  preloadShellData,
  requireSubAccount,
  startLoading,
} from "@/lib/session";
import { agencyAppBrand } from "@asr/core";
import { appBrandQuery, appMetadataFor, appViewport } from "@/lib/pwa";
import { RememberAppBrand } from "@/components/remember-app-brand";
import { NotificationsGate } from "@/components/notifications-gate";
import { notificationsGateKey } from "@/lib/notifications-gate";
import { hidePlanPurchases } from "@/lib/native-app";
import { OnboardingVideoOverlay } from "@/components/projects/onboarding-video";
import { TeamChatCoachmark } from "@/components/shell/team-chat-coachmark";
import { dismissOnboardingVideoAction } from "./onboarding/lock-actions";

/** The installed app, favicon and home-screen icon carry the agency's name, logo and colour (docs/ARCHITECTURE.md "Installed app branding"). */
export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId).catch(() => null);
  return ctx ? appMetadataFor(agencyAppBrand(ctx.agency)) : {};
}
export const viewport = appViewport;

const LEVEL_LABEL = {
  platform_admin: "Super admin",
  agency_owner: "Agency owner",
  agency_staff: "Agency admin",
  admin: "Admin",
  user: "Team member",
};

/** White-label shell for one client account: agency colour/logo, menu built from permissions. */
/**
 * The account sidebar's groups and, within each, the order of its items: the same for every account, whatever it has
 * switched on (a module goes in the group its icon names; unknown ones end Workspace).
 */
const NAV_GROUPS = [
  { label: "", icons: ["dashboard"] },
  { label: "Customers", icons: ["contacts", "opportunities", "conversations", "calendars"] },
  { label: "Sites", icons: ["pages", "funnels", "websites", "forms"] },
  { label: "Campaigns", icons: ["broadcasts", "automations", "social", "meta_ads", "google_ads", "webinars", "reputation"] },
  { label: "Sell & teach", icons: ["payments", "courses", "community"] },
  { label: "Workspace", icons: ["team_chat", "project_studio", "media", "docs", "reporting"] },
] as const satisfies readonly { label: string; icons: readonly NavIcon[] }[];
/**
 * Sidebar items named differently from their module, whose label covers more than this one item: the pages item lists
 * every page, grouped by funnel and website; Broadcasts is an item of its own; Docs is only listed without the Library.
 */
const NAV_LABEL: Partial<Record<ModuleKey, string>> = { funnels: "All pages", conversations: "Conversations", docs: "Docs" };
function navGroupOf(icon: NavIcon): string {
  return NAV_GROUPS.find((g) => (g.icons as readonly NavIcon[]).includes(icon))?.label ?? "Workspace";
}
function navRank(icon: NavIcon): number {
  for (const g of NAV_GROUPS) {
    const i = (g.icons as readonly NavIcon[]).indexOf(icon);
    if (i >= 0) return i;
  }
  return 99;
}

export default async function SubAccountLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ subAccountId: string }>;
}) {
  const { subAccountId } = await params;
  preloadShellData(); // the frame's data loads alongside the access check
  // The person's unread alerts here (a WhatsApp (QR) number unlinked or disconnected), with a link to fix it. Started
  // alongside the access check (RLS applies) and only shown once it passed.
  const alertsLoad = startLoading(
    asUser((tx, user) =>
      listTeamNotifications(tx, subAccountId, user.sub),
    ).catch(() => []),
  );
  const ctx = await requireSubAccount(subAccountId);
  // Team Chat's unread badge (docs/COMM-HUB.md), read through RLS.
  const teamChatUnread = startLoading(asUser((tx) => commClientUnread(tx, subAccountId)).then((n) => n.agency + n.team).catch(() => 0));
  // The Help chat: the agency's people (ASR's assistant), or the account's own people when their agency turned the
  // client chat on (the agency's assistant, on the agency's own AI key). Tickets are on the Help page either way.
  const supportLoad = startLoading(asUser((tx) => supportCanChat(tx, ctx.agency.id, subAccountId)).catch(() => false));
  // A self-managed account has no chat with the agency (docs/COMM-HUB.md "Self-managed accounts"): Team Chat is there for
  // whoever has My team, the account's own people.
  const chatOff = agencyChatOff(ctx.subAccount);
  const teamChat = !chatOff || (!ctx.agencyTeam && (await asUser((tx) => hasMyTeam(tx, subAccountId)).catch(() => false)));
  const base = `/s/${subAccountId}`;
  const visible = visibleModules(ctx.level, ctx.modules);
  // The Library sits in Workspace, after Project Studio (NAV_GROUPS), for everyone who can use it.
  const library = canUseLibrary(ctx);
  const moduleItems: NavItem[] = [
        // The Dashboard's widgets follow the modules they can open (docs/REPORTING.md "Dashboard").
        ...(visible.length
          ? [
              {
                href: `${base}/dashboard`,
                label: "Dashboard",
                icon: "dashboard" as NavIcon,
              },
            ]
          : []),
        // Client onboarding and Projects are tabs of the Dashboard (docs/ONBOARDING-REVAMP.md §2), not sidebar items;
        // docs and sheets live in the Library (docs/SHEETS.md "In the Library") for everyone who has it.
        // Courses and Community are one item, "Courses & Community" (docs/COURSES.md "Courses & Community area"): shown
        // once for whoever has either; its tabs follow the two permissions.
        ...visible.flatMap((m) => [
          ...(m.key === "community" && visible.some((v) => v.key === "courses") ? [] : (m.key === "courses" || m.key === "community") ? [{
            href: `${base}/learning`,
            label: "Courses & Community",
            icon: "courses" as NavIcon,
          }] : []),
          ...(m.key === "onboarding" || m.key === "projects" || m.key === "courses" || m.key === "community" || (m.key === "docs" && library) ? [] : [{
            href: `${base}/${modulePath(m.key)}`,
            label: NAV_LABEL[m.key] ?? m.label,
            icon:
              (
                {
                  funnels: "pages",
                  contacts: "contacts",
                  calendars: "calendars",
                  payments: "payments",
                  conversations: "conversations",
                  automations: "automations",
                  courses: "courses",
                  community: "community",
                  reputation: "reputation",
                  social: "social",
                  webinars: "webinars",
                  reporting: "reporting",
                  projects: "projects",
                  onboarding: "onboarding",
                  meta_ads: "meta_ads",
                  google_ads: "google_ads",
                  project_studio: "project_studio",
                  docs: "docs",
                } as Record<string, NavIcon>
              )[m.key] ?? ("opportunities" as NavIcon),
          }]),
          // Forms live under the same "Pages, Funnels & Forms" permission.
          ...(m.key === "funnels"
            ? [
                {
                  href: `${base}/funnels`,
                  label: "Funnels",
                  icon: "funnels" as NavIcon,
                },
                {
                  href: `${base}/websites`,
                  label: "Websites",
                  icon: "websites" as NavIcon,
                },
                {
                  href: `${base}/forms`,
                  label: "Forms",
                  icon: "forms" as NavIcon,
                },
              ]
            : []),
          // Email broadcasts live under the Conversations permission.
          ...(m.key === "conversations"
            ? [
                {
                  href: `${base}/broadcasts`,
                  label: "Broadcasts",
                  icon: "broadcasts" as NavIcon,
                },
              ]
            : []),
        ]),
        ...(library ? [{ href: `${base}/media`, label: "Library", icon: "media" as NavIcon }] : []),
        // The agency's team assigned to this account works with it in the agency's Client Hub (docs/COMM-HUB.md "Who sees which clients").
        // On a self-managed one that's its projects, Library and tickets, not a chat (so not the phone's Chat tab either).
        ...(ctx.agencyTeam && !ctx.agencyMember
          ? [{ href: `/agency/${ctx.agency.id}/chat?c=${subAccountId}`, label: "Client Hub", icon: (chatOff ? "clients" : "team_chat") as NavIcon }]
          : teamChat ? [{ href: `${base}/team-chat`, label: "Team Chat", icon: "team_chat" as NavIcon, badge: await teamChatUnread() }] : []),
  ];
  // Grouped like a modern CRM's sidebar; empty groups are dropped (someone with no modules yet sees no empty heading).
  const sections: NavSection[] = NAV_GROUPS.map((g) => ({
    label: g.label,
    items: moduleItems.filter((i) => navGroupOf(i.icon) === g.label).sort((a, b) => navRank(a.icon) - navRank(b.icon)),
  })).filter(
    (section) => section.items.length > 0,
  );
  // Modules the plan has locked: listed with an upgrade prompt (hidden ones aren't listed at all).
  const locked = MODULES.filter(
    (m) => m.available && ctx.features[m.key] === "locked",
  );
  // In the iPhone app nothing offers or links to a plan (hidePlanPurchases): locked modules just aren't listed.
  const noPlans = await hidePlanPurchases();
  if (locked.length && !noPlans) {
    sections.push({
      label: "Upgrade",
      items: locked.map((m) => ({
        href: `${base}/upgrade?feature=${m.key}`,
        label: `${m.key === "docs" ? "Docs & sheets" : m.label} (locked)`,
        icon: "usage" as NavIcon,
      })),
    });
  }
  // The agency's custom menu links meant for this account (docs/HIERARCHY.md "Custom menu links").
  if (ctx.menuLinks.length) {
    sections.push({
      label: "Links",
      items: ctx.menuLinks.map((l) =>
        l.openIn === "embed"
          ? {
              href: `${base}/links/${l.id}`,
              label: l.label,
              icon: "link" as NavIcon,
            }
          : {
              href: menuLinkUrl(l.url, ctx.subAccount),
              label: l.label,
              icon: "link" as NavIcon,
              external: true,
            },
      ),
    });
  }
  if (!canManage(ctx.level) && ctx.permissions.includes("users.view")) {
    sections.push({
      label: "Manage",
      items: [{ href: `${base}/team`, label: "Team", icon: "team" }],
    });
  }
  if (canManage(ctx.level)) {
    // One Settings item for all the account's settings tabs (account-settings-tabs.tsx); it stays lit on each of them.
    sections.push({
      label: "Manage",
      items: [
        { href: `${base}/profile`, label: "Settings", icon: "settings", also: [`${base}/settings`, `${base}/custom-values`, `${base}/team`] },
        { href: `${base}/activity`, label: "Activity", icon: "activity" },
      ],
    });
  }
  // Help articles are a link in the help chat and the user menu, not a menu item.

  // Onboarding lock (docs/ONBOARDING-REVAMP.md "Onboarding lock"): the client sees Onboarding first and everything
  // else with a lock, but Team Chat and the Library (the Dashboard not at all); each locked item opens Onboarding with the note. The plan's upgrade
  // prompts wait until the app opens.
  const lockedNav: NavSection[] | null = ctx.onboardingLocked
    ? [
        { label: "", items: [{ href: `${base}/dashboard/onboarding`, label: "Onboarding", icon: "onboarding" }] },
        ...sections
          .filter((sec) => sec.label !== "Upgrade")
          .map((sec) => ({
            label: sec.label,
            // Team Chat stays open: the client can talk to the agency while onboarding.
            // Highlighted too, with a coachmark pointing at it (TeamChatCoachmark) until onboarding is done.
            // The Library stays open as well (listed only for people who can use it), for the client's own files.
            items: sec.items
              .filter((i) => i.icon !== "dashboard")
              .map((i) =>
                i.icon === "team_chat" ? { ...i, highlight: true } : i.icon === "media" ? i : { href: onboardingLockHref(subAccountId), label: i.label, icon: i.icon, locked: true },
              ),
          }))
          .filter((sec) => sec.items.length > 0),
      ]
    : null;
  // Team Chat, as the locked menu lists it (the client's own chat with the agency), for the coachmark.
  const teamChatHref = lockedNav?.flatMap((sec) => sec.items).find((i) => i.icon === "team_chat" && i.href === `${base}/team-chat`)?.href ?? null;
  // The agency's onboarding video over the app, the first time this client opens it (docs/ONBOARDING-REVAMP.md
  // "Onboarding video"); kept mounted after that so the Onboarding tab can replay it.
  const onboardingVideo = ctx.onboardingLocked ? await asUser((tx, user) => getOnboardingVideoFor(tx, user.sub, subAccountId)).catch(() => null) : null;

  // SaaS mode: paused for the client's own people (agency staff keep access), or about to be.
  const paused = isPaused(ctx.billing);
  const lockedOut = paused && ctx.permissions.length === 0;
  const pauseDate = ctx.billing.pausedAt?.toLocaleDateString("en-IN", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: ctx.subAccount.timezone,
  });
  const banner = lockedOut ? null : paused ? (
    <div
      role="status"
      className="mb-6 rounded-xl border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-ink"
    >
      This account is paused for its client&apos;s team (
      {PAUSE_REASONS[ctx.billing.reason ?? "manual"].toLowerCase()}). You can
      still open it because you&apos;re agency staff.
    </div>
  ) : ctx.billing.pausedAt ? (
    <div
      role="status"
      className="mb-6 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-ink"
    >
      The latest payment for this account didn&apos;t go through. It will be
      paused on {pauseDate} unless the payment is made. Contact{" "}
      {ctx.agency.name} if you need help.
    </div>
  ) : null;

  // ASR's billing paused the whole agency for a failed renewal: every membership is closed here (app.can_uncached);
  // platform support visits keep working, with a banner.
  const agencyPaused = ctx.agencyBilling.paused;
  const agencyLockedOut = agencyPaused && ctx.level !== "platform_admin";
  const agencyWho = ctx.level === "agency_owner" ? "owner" : ctx.agencyMember ? "staff" : "client";
  // The paused pages' billing code is loaded only here (./paused-billing), so payments and gateway code stay out of
  // every normal page's bundle.
  const agencyPayUrl = agencyLockedOut && agencyWho === "owner" && !noPlans ? await (await import("./paused-billing")).agencyPausePayUrl(ctx.agency.id) : null;

  const alerts = lockedOut || agencyLockedOut ? [] : await alertsLoad();
  // Paused for a failed payment or an ended subscription: someone with Billing rights here can pay for a plan to bring it
  // back (docs/HIERARCHY.md "Paying for an existing account"); the database decides who may see the plans.
  const PausedPlanPicker =
    !noPlans && lockedOut && !agencyLockedOut && (ctx.billing.reason === "payment_failed" || ctx.billing.reason === "cancelled") && ctx.subAccount.kind === "client"
      ? (await import("./paused-billing")).PausedPlanPicker
      : null;

  const gateKey = await notificationsGateKey(ctx.level);
  return (
    <AppShell
      sections={lockedNav ?? sections}
      tabs={lockedOut || agencyLockedOut ? null : "account"}
      current={{
        name: ctx.subAccount.name,
        // The agency's own team see the agency and their agency role (a custom one by its name), plus their own role
        // in this account when they have one too: they hold the permissions of both. People who only work in this
        // account see their role, not the agency behind it (white-label). In a client account the agency runs, that's
        // "Client" for the client's own people, whatever they can change here.
        subtitle: ctx.agencyMember && ctx.roleNames.agency
          ? `${ctx.agency.name} · ${ctx.roleNames.agency}${ctx.roleNames.account ? ` + ${ctx.roleNames.account} here` : ""}`
          : ctx.level === "admin" || ctx.level === "user"
            ? ctx.subAccount.kind === "client" && ctx.subAccount.management === "managed"
              ? "Client"
              : LEVEL_LABEL[ctx.level]
            : `${ctx.agency.name} · ${LEVEL_LABEL[ctx.level]}`,
      }}
      currentHref={base}
      branding={ctx.agency.branding}
      lockedHref={ctx.onboardingLocked ? onboardingLockHref(subAccountId) : null}
      support={
        (await supportLoad())
          ? // Agency people reach ASR's support team; the account's own people reach their agency (white-label).
            { agencyId: ctx.agency.id, subAccountId, helpBase: `${base}/help`, who: ctx.agencyMember || ctx.level === "platform_admin" ? "ASR support" : `the ${ctx.agency.name} team` }
          : null
      }
    >
      {ctx.level !== "platform_admin" ? <RememberAppBrand value={appBrandQuery(agencyAppBrand(ctx.agency))} /> : null}
      {agencyLockedOut ? (
        <AgencyPausedPage agencyId={ctx.agency.id} agencyName={ctx.agency.name} pausedAt={ctx.agencyBilling.pausedAt} payUrl={agencyPayUrl} who={agencyWho} noPay={noPlans} />
      ) : lockedOut ? (
        <div className="mx-auto mt-16 max-w-md rounded-xl border border-line bg-surface p-6 text-center shadow-xs">
          <h1 className="text-lg font-semibold text-ink">
            This account is paused
          </h1>
          <p className="mt-2 text-sm text-muted">
            {ctx.billing.reason === "manual"
              ? `${ctx.agency.name} has paused this account.`
              : ctx.billing.reason === "cancelled"
                ? "The subscription for this account has ended."
                : "The payment for this account didn't go through."}{" "}
            Your data is kept safe. Contact {ctx.agency.name} to turn it back
            on.
          </p>
          {PausedPlanPicker ? <PausedPlanPicker subAccountId={subAccountId} accountName={ctx.subAccount.name} /> : null}
        </div>
      ) : (
        <>
          <div data-shell-notices="">
          {agencyPaused && ctx.agencyBilling.pausedAt ? <AgencyPauseBanner agencyId={ctx.agency.id} pausedAt={ctx.agencyBilling.pausedAt} payUrl={null} canPay={false} noPay={noPlans} /> : null}
          {banner}
          <TeamAlerts
            subAccountId={subAccountId}
            alerts={alerts.map((a) => ({
              id: a.id,
              kind: a.kind,
              title: a.title,
              body: a.body,
              link: a.link,
            }))}
          />
          </div>
          {/* Calls with the Account Manager ring on any page of the account (docs/COMM-HUB.md "Calls"). */}
          <CallDock me={ctx.userId} myTeam={!ctx.agencyTeam}>{children}</CallDock>
          <UploadTray me={ctx.userId} />
          {gateKey ? <NotificationsGate publicKey={gateKey} me={ctx.userId} /> : null}
          {/* Points the onboarding client at Team Chat (docs/ONBOARDING-REVAMP.md "Onboarding lock"); gone once it opens. */}
          {ctx.onboardingLocked && teamChatHref ? <TeamChatCoachmark subAccountId={subAccountId} teamChatHref={teamChatHref} /> : null}
          {onboardingVideo?.url ? <OnboardingVideoOverlay subAccountId={subAccountId} url={onboardingVideo.url} posterUrl={onboardingVideo.posterUrl} initiallyOpen={!onboardingVideo.seen} dismiss={dismissOnboardingVideoAction} /> : null}
        </>
      )}
    </AppShell>
  );
}
