import { funnelLabel, projectStatusLabel } from "@asr/core";
import type { ReactNode } from "react";
import { DashboardTabs } from "@/components/dashboard/tabs";
import { PageHeader } from "@/components/ui";
import { dashboardTabs, isClientView, loadWorkspace } from "@/lib/dashboard-tabs";
import { requireSubAccount } from "@/lib/session";

/** The client account's home: Dashboard | Onboarding | Project overview | Library | Docs (docs/ONBOARDING-REVAMP.md §2). */
export default async function DashboardLayout({ children, params }: { children: ReactNode; params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireSubAccount(subAccountId);
  const tabs = dashboardTabs(ctx);
  const ws = tabs.includes("project") ? await loadWorkspace(subAccountId) : null;
  const client = isClientView(ctx);
  const description = ws
    ? [ws.project ? ws.project.name : funnelLabel(ws.funnelType) ? `${funnelLabel(ws.funnelType)} funnel` : null, ws.project ? projectStatusLabel(ws.project.status) : null, ws.project?.operatorName ? `Project manager: ${ws.project.operatorName}` : null]
        .filter(Boolean)
        .join(" · ")
    : `Today in ${ctx.subAccount.name}.`;
  return (
    <>
      <PageHeader title={ctx.subAccount.name} description={description || undefined} />
      <DashboardTabs
        base={`/s/${subAccountId}`}
        tabs={tabs}
        badges={ws ? { onboarding: ws.onboardingDone ? undefined : `${ws.checklist.filter((c) => c.done).length}/${ws.checklist.length}`, project: ws.locked && (client || !ws.project) ? "locked" : undefined } : {}}
      />
      {children}
    </>
  );
}
