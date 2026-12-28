import type { ReactNode } from "react";
import { AppShell } from "@/components/shell/app-shell";
import { CallDock } from "@/components/comm-calls/call-dock";
import { UploadTray } from "@/components/uploads/upload-tray";
import { bottomTabs } from "@/components/shell/bottom-tabs-model";
import { agencySections } from "@/components/shell/agency-nav";
import { agencyAppBrand, canSeeAgencySection, getAgencyBillingPause, hasAgencyVisit, isPlatformOwner, oneByOne, supportCanOpen } from "@asr/core";
import { AgencyPauseBanner } from "@/components/agency-billing-pause";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { buttonClass } from "@/components/ui/button";
import type { AgencySectionId } from "@asr/core";
import { asUser, preloadShellData, requireAgencyHub, startLoading } from "@/lib/session";
import { ownerOpenAction } from "@/app/admin/actions";
import { appBrandQuery, appMetadataFor, appViewport } from "@/lib/pwa";
import { RememberAppBrand } from "@/components/remember-app-brand";
import { NotificationsGate } from "@/components/notifications-gate";
import { notificationsGateKey } from "@/lib/notifications-gate";
import { hidePlanPurchases } from "@/lib/native-app";

/** The installed app, favicon and home-screen icon carry the agency's name, logo and colour (docs/ARCHITECTURE.md "Installed app branding"). */
export async function generateMetadata({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgencyHub(agencyId).catch(() => null);
  return ctx ? appMetadataFor(agencyAppBrand(ctx.agency)) : {};
}
export const viewport = appViewport;

const ROLE_LABEL = { owner: "Agency owner", staff: "Agency admin", platform_admin: "Super admin" };

export default async function AgencyLayout({ children, params }: { children: ReactNode; params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  preloadShellData(); // the frame's data loads alongside the access check
  // ASR's billing paused the agency for a failed renewal (RLS applies; the pay link only reaches owners).
  const pauseLoad = startLoading(asUser((tx) => getAgencyBillingPause(tx, agencyId)).catch(() => null));
  const ctx = await requireAgencyHub(agencyId);
  // The Help chat (docs/SUPPORT.md "Support chat"): every agency member can contact ASR support.
  const canAskSupport = asUser((tx) => supportCanOpen(tx, agencyId, null)).catch(() => false);
  // Platform staff need an open support grant or owner visit; without one the agency's data is hidden by RLS.
  const [visit, owner] =
    ctx.role === "platform_admin"
      ? await asUser((tx) => oneByOne(() => hasAgencyVisit(tx, agencyId).then((open) => (open ? ("open" as const) : ("none" as const))), () => isPlatformOwner(tx)))
      : (["member", false] as const);
  const pause = visit === "none" ? null : await pauseLoad();
  const base = `/agency/${agencyId}`;
  const can = (section: AgencySectionId) => canSeeAgencySection(ctx, section);
  const sections = agencySections(agencyId, ctx);
  const gateKey = await notificationsGateKey(ctx.role);
  return (
    <AppShell
      sections={sections}
      tabs={visit === "none" ? [] : bottomTabs("agency", sections)}
      current={{ name: ctx.agency.name, subtitle: ctx.role === "staff" && ctx.roleName ? ctx.roleName : ROLE_LABEL[ctx.role] }}
      currentHref={base}
      branding={ctx.agency.branding}
      support={can("help") && (await canAskSupport) ? { agencyId, subAccountId: null, helpBase: `${base}/help`, who: "ASR support" } : null}
    >
      {ctx.role !== "platform_admin" ? <RememberAppBrand value={appBrandQuery(agencyAppBrand(ctx.agency))} /> : null}
      <div data-shell-notices="">
      {visit === "open" ? (
        <div className="mb-6 rounded-lg border border-warning/30 bg-warning/10 px-4 py-2 text-sm text-warning">
          You're viewing this agency on a support visit (logged). It ends on its own; end it early from Super admin.
        </div>
      ) : null}
      {pause ? <AgencyPauseBanner agencyId={agencyId} pausedAt={pause.pausedAt} payUrl={pause.payUrl} canPay={ctx.permissions.includes("billing.manage")} noPay={await hidePlanPurchases()} /> : null}
      </div>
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
        // Client calls ring on any agency page (docs/COMM-HUB.md "Calls"); notifications must be on to use it.
        <>
          <CallDock me={ctx.userId}>{children}</CallDock>
          <UploadTray me={ctx.userId} />
          {gateKey ? <NotificationsGate publicKey={gateKey} me={ctx.userId} /> : null}
        </>
      )}
    </AppShell>
  );
}
