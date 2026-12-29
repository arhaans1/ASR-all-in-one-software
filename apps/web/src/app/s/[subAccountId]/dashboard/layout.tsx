import { projectStatusLabel } from "@asr/core";
import { unstable_rethrow } from "next/navigation";
import { Suspense, type ReactNode } from "react";
import { DashboardTabs, type DashboardTabKey } from "@/components/dashboard/tabs";
import { PageHeader } from "@/components/ui";
import { dashboardTabs, isClientView, loadWorkspace } from "@/lib/dashboard-tabs";
import { requireSubAccount } from "@/lib/session";

/** The account's project and onboarding for the frame; null when it couldn't be read (the page itself still opens). */
const frameWorkspace = (subAccountId: string) =>
  loadWorkspace(subAccountId).catch((error: unknown) => {
    unstable_rethrow(error);
    console.error("dashboard frame's project failed", error);
    return null;
  });

/**
 * The client account's home: Dashboard | Onboarding | Project overview (docs/ONBOARDING-REVAMP.md §2). The project's name
 * and the tabs' badges stream in: a page starts only once its layout is done, so waiting here would hold up every widget.
 */
export default async function DashboardLayout({ children, params }: { children: ReactNode; params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  // Locked until onboarding is complete (docs/ONBOARDING-REVAMP.md "Onboarding lock"): the client sees the Onboarding tab only.
  const tabs: DashboardTabKey[] = ctx.onboardingLocked ? ["onboarding"] : dashboardTabs(ctx);
  const hasWorkspace = tabs.includes("project") || ctx.onboardingLocked;
  const base = `/s/${subAccountId}`;
  return (
    <>
      <PageHeader
        title={ctx.subAccount.name}
        description={
          hasWorkspace ? (
            <Suspense fallback={"\u00a0"}>
              <ProjectLine subAccountId={subAccountId} />
            </Suspense>
          ) : (
            `Today in ${ctx.subAccount.name}.`
          )
        }
      />
      {hasWorkspace ? (
        <Suspense fallback={<DashboardTabs base={base} tabs={tabs} />}>
          <TabsWithBadges subAccountId={subAccountId} base={base} tabs={tabs} client={isClientView(ctx)} />
        </Suspense>
      ) : (
        <DashboardTabs base={base} tabs={tabs} />
      )}
      {children}
    </>
  );
}

async function ProjectLine({ subAccountId }: { subAccountId: string }) {
  const ws = await frameWorkspace(subAccountId);
  if (!ws) return "\u00a0";
  return (
    [ws.project ? ws.project.name : ws.funnelTypeName ? `${ws.funnelTypeName} funnel` : null, ws.project ? projectStatusLabel(ws.project.status) : null, ws.project?.operatorName ? `Project manager: ${ws.project.operatorName}` : null]
      .filter(Boolean)
      .join(" · ") || "\u00a0"
  );
}

async function TabsWithBadges({ subAccountId, base, tabs, client }: { subAccountId: string; base: string; tabs: DashboardTabKey[]; client: boolean }) {
  const ws = await frameWorkspace(subAccountId);
  return (
    <DashboardTabs
      base={base}
      tabs={tabs}
      badges={ws ? { onboarding: ws.onboardingDone ? undefined : `${ws.checklist.filter((c) => c.done).length}/${ws.checklist.length} steps`, project: ws.locked ? (client ? "locked" : "client-hidden") : undefined } : {}}
    />
  );
}
