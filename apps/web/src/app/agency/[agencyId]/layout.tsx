import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import type { NavSection } from "@/components/shell/icons";
import { getAgencyBillingPause, hasAgencyVisit, isPlatformOwner, oneByOne, supportCanOpen } from "@asr/core";
import { AgencyPauseBanner } from "@/components/agency-billing-pause";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { buttonClass } from "@/components/ui/button";
import { asUser, preloadShellData, requireAgency, startLoading } from "@/lib/session";
import { ownerOpenAction } from "@/app/admin/actions";
import { agencyAppBrand } from "@asr/core";
import { appBrandQuery, appMetadataFor, appViewport } from "@/lib/pwa";
import { RememberAppBrand } from "@/components/remember-app-brand";

/** The installed app, favicon and home-screen icon carry the agency's name, logo and colour (docs/ARCHITECTURE.md "Installed app branding"). */
export async function generateMetadata({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgency(agencyId).catch(() => null);
  return ctx ? appMetadataFor(agencyAppBrand(ctx.agency)) : {};
}
export const viewport = appViewport;

const ROLE_LABEL = { owner: "Agency owner", staff: "Agency admin", platform_admin: "Super admin" };

export default async function AgencyLayout({ children, params }: { children: ReactNode; params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  preloadShellData(); // the frame's data loads alongside the access check
  // ASR's billing paused the agency for a failed renewal (RLS applies; the pay link only reaches owners).
  const pauseLoad = startLoading(asUser((tx) => getAgencyBillingPause(tx, agencyId)).catch(() => null));
  const ctx = await requireAgency(agencyId);
  // The Help chat (docs/SUPPORT.md "Support chat"): every agency member can contact ASR support.
  const canAskSupport = asUser((tx) => supportCanOpen(tx, agencyId, null)).catch(() => false);
  // Platform staff need an open support grant or owner visit; without one the agency's data is hidden by RLS.
  const [visit, owner] =
    ctx.role === "platform_admin"
      ? await asUser((tx) => oneByOne(() => hasAgencyVisit(tx, agencyId).then((open) => (open ? ("open" as const) : ("none" as const))), () => isPlatformOwner(tx)))
      : (["member", false] as const);
  const pause = visit === "none" ? null : await pauseLoad();
  const base = `/agency/${agencyId}`;
  const owner_ = ctx.role !== "staff";
  // AI settings and AI skills: only for people who can open them (the pages 404 otherwise).
  const aiSettings = ctx.role === "platform_admin" || ctx.permissions.includes("ai_settings.manage");
  // Grouped like a SaaS admin: day-to-day work first, then selling and delivery, numbers, the team, support and settings.
  const sections: NavSection[] = [
    {
      items: [
        { href: base, label: "Client accounts", icon: "clients", exact: true },
        { href: `${base}/board`, label: "My board", icon: "board" },
        { href: `${base}/projects`, label: "Projects", icon: "projects" },
        { href: `${base}/chat`, label: "Team chat", icon: "conversations" },
      ],
    },
    {
      label: "Sell & deliver",
      items: [
        { href: `${base}/features`, label: "Plans & features", icon: "payments" },
        { href: `${base}/templates`, label: "Templates", icon: "snapshots" },
        ...(ctx.permissions.includes("client_delivery.manage") ? [{ href: `${base}/client-delivery`, label: "Client delivery", icon: "onboarding" as const }] : []),
        { href: `${base}/prospecting`, label: "Prospecting", icon: "link" },
        { href: `${base}/meta-ads`, label: "Meta Ads", icon: "meta_ads" },
      ],
    },
    {
      label: "Insights",
      items: [
        { href: `${base}/reports`, label: "Reports", icon: "reporting" },
        { href: `${base}/revenue`, label: "SaaS income", icon: "income" },
        { href: `${base}/activity`, label: "Activity", icon: "activity" },
      ],
    },
    {
      label: "Team",
      items: [
        { href: `${base}/team`, label: "Team", icon: "team" },
        { href: `${base}/roles`, label: "Roles", icon: "roles" },
      ],
    },
    {
      label: "Support",
      items: [
        { href: `${base}/help/clients`, label: "Client tickets", icon: "tickets" },
        { href: `${base}/support`, label: "Support access", icon: "admin" },
        { href: `${base}/help`, label: "Help", icon: "help" },
      ],
    },
    {
      label: "Settings",
      items: [
        ...(owner_ ? [{ href: `${base}/settings`, label: "Agency settings", icon: "settings" as const }] : []),
        ...(owner_ ? [{ href: `${base}/email`, label: "Email sending", icon: "email" as const }] : []),
        // Lit on its sub-pages too (AI skills); AI spend, a longer path, lights its own item.
        ...(aiSettings
          ? [{ href: `${base}/ai`, label: "AI settings", icon: "ai" as const }]
          : ctx.permissions.includes("ai_skills.manage")
            ? [{ href: `${base}/ai/skills`, label: "AI skills", icon: "ai" as const }]
            : []),
        { href: `${base}/ai/spend`, label: "AI spend", icon: "spend" },
        { href: `${base}/usage`, label: "Plan & usage", icon: "usage" },
      ],
    },
  ];
  return (
    <AppShell
      sections={sections}
      current={{ name: ctx.agency.name, subtitle: ROLE_LABEL[ctx.role] }}
      currentHref={base}
      branding={ctx.agency.branding}
      support={(await canAskSupport) ? { agencyId, subAccountId: null, helpBase: `${base}/help`, who: "ASR support" } : null}
    >
      {ctx.role !== "platform_admin" ? <RememberAppBrand value={appBrandQuery(agencyAppBrand(ctx.agency))} /> : null}
      {visit === "open" ? (
        <div className="mb-6 rounded-lg border border-warning/30 bg-warning/10 px-4 py-2 text-sm text-warning">
          You're viewing this agency on a support visit (logged). It ends on its own; end it early from Super admin.
        </div>
      ) : null}
      {pause ? <AgencyPauseBanner agencyId={agencyId} pausedAt={pause.pausedAt} payUrl={pause.payUrl} canPay={ctx.permissions.includes("billing.manage")} /> : null}
      {visit === "none" ? (
        <div className="rounded-xl border border-line bg-surface p-6 text-sm">
          <p className="font-semibold text-ink">You can't see this agency's data right now</p>
          {owner ? (
            <>
              <p className="mt-1 text-muted">Open a 4-hour support visit to see its client accounts, team and settings. The visit is logged with you as the person who opened it.</p>
              <div className="mt-4 flex flex-wrap gap-2">
                <ActionForm action={ownerOpenAction.bind(null, agencyId)}>
                  <SubmitButton>Open a visit</SubmitButton>
                </ActionForm>
                <Link href={`/admin/agencies/${agencyId}`} className={buttonClass("secondary")}>
                  Open one client account instead
                </Link>
              </div>
            </>
          ) : (
            <p className="mt-1 text-muted">Platform staff see an agency only while it has given them support access. Ask the agency owner to grant it under Support access.</p>
          )}
        </div>
      ) : (
        children
      )}
    </AppShell>
  );
}
