import { listSnapshots, listSubAccounts, SNAPSHOT_CATEGORIES } from "@asr/core";
import { PageHeader } from "@/components/ui";
import { asUser, requireAgency } from "@/lib/session";
import { TemplatesManager } from "./templates-manager";

export const metadata = { title: "Templates" };

export default async function TemplatesPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgency(agencyId);
  const { snaps, subs } = await asUser(async (tx) => ({ snaps: await listSnapshots(tx, agencyId), subs: await listSubAccounts(tx, agencyId) }));
  return (
    <>
      <PageHeader
        title="Templates"
        description="Save a client account's setup as a template (fields, values, pipelines, forms, pages, funnels, automations) and start new accounts from it. Never contacts, conversations, payments or connected accounts."
      />
      <TemplatesManager
        agencyId={agencyId}
        snapshots={snaps.map((s) => ({ ...s, created_at: String(s.created_at) }))}
        accounts={subs.map((s) => ({ id: s.id, name: s.name }))}
        categories={SNAPSHOT_CATEGORIES.map((c) => ({ key: c.key, label: c.label }))}
        canManage={ctx.role === "platform_admin" || ctx.permissions.includes("snapshots.manage")}
      />
    </>
  );
}
