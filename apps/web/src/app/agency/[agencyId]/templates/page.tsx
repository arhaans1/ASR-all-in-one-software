import { listSnapshots, listSubAccounts, snapshotAccounts, SNAPSHOT_CATEGORIES } from "@asr/core";
import { PageHeader } from "@/components/ui";
import { asUser, requireAgencySection } from "@/lib/session";
import { TemplatesManager } from "./templates-manager";

export const metadata = { title: "Templates" };

export default async function TemplatesPage({ params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const ctx = await requireAgencySection(agencyId, "templates");
  const { snaps, subs, copies } = await asUser(async (tx) => {
    const snaps = await listSnapshots(tx, agencyId);
    const subs = await listSubAccounts(tx, agencyId);
    const copies: Record<string, Awaited<ReturnType<typeof snapshotAccounts>>> = {};
    for (const s of snaps) if (s.accounts) copies[s.id] = await snapshotAccounts(tx, s.id);
    return { snaps, subs, copies };
  });
  return (
    <>
      <PageHeader
        title="Templates"
        description="Save a client account's setup as a template (fields, values, pipelines, forms, pages, funnels, automations) and start new accounts from it; refresh it and push the changes to accounts made from it. Never contacts, conversations, payments or connected accounts."
      />
      <TemplatesManager
        agencyId={agencyId}
        snapshots={snaps.map((s) => ({
          ...s,
          created_at: String(s.created_at),
          refreshed_at: s.refreshed_at ? String(s.refreshed_at) : null,
          copies: (copies[s.id] ?? []).map((c) => ({ id: c.sub_account_id, name: c.name, version: Number(c.version) })),
        }))}
        accounts={subs.map((s) => ({ id: s.id, name: s.name }))}
        categories={SNAPSHOT_CATEGORIES.map((c) => ({ key: c.key, label: c.label }))}
        canManage={ctx.role === "platform_admin" || ctx.permissions.includes("snapshots.manage")}
      />
    </>
  );
}
