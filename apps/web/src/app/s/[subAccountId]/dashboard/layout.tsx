import { projectStatusLabel } from "@asr/core";
import type { ReactNode } from "react";
import { DashboardTabs, type DashboardTabKey } from "@/components/dashboard/tabs";
import { PageHeader } from "@/components/ui";
import { dashboardTabs, isClientView, loadWorkspace } from "@/lib/dashboard-tabs";
import { requireSubAccount } from "@/lib/session";

/** The client account's home: Dashboard | Onboarding | Project overview (docs/ONBOARDING-REVAMP.md §2). */
export default async function DashboardLayout({ children, params }: { children: ReactNode; params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  // Locked until onboarding is complete (docs/ONBOARDING-REVAMP.md "Onboarding lock"): the client sees the Onboarding tab only.
  const tabs: DashboardTabKey[] = ctx.onboardingLocked ? ["onboarding"] : dashboardTabs(ctx);
  const ws = tabs.includes("project") || ctx.onboardingLocked ? await loadWorkspace(subAccountId) : null;
  const client = isClientView(ctx);
  const description = ws
    ? [ws.project ? ws.project.name : ws.funnelTypeName ? `${ws.funnelTypeName} funnel` : null, ws.project ? projectStatusLabel(ws.project.status) : null, ws.project?.operatorName ? `Project manager: ${ws.project.operatorName}` : null]
        .filter(Boolean)
        .join(" · ")
    : `Today in ${ctx.subAccount.name}.`;
  return (
    <>
      <PageHeader title={ctx.subAccount.name} description={description || undefined} />
      <DashboardTabs
        base={`/s/${subAccountId}`}
        tabs={tabs}
        badges={ws ? { onboarding: ws.onboardingDone ? undefined : `${ws.checklist.filter((c) => c.done).length}/${ws.checklist.length} steps`, project: ws.locked ? (client ? "locked" : "client-hidden") : undefined } : {}}
      />
      {children}
    </>
  );
}
