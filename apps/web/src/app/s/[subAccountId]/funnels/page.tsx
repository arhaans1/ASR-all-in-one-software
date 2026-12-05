import { canManage, FUNNEL_KINDS, FUNNEL_TEMPLATES, isFunnelKind, listFunnels, nextEventStart, parseFunnelSettings, funnelMergeFields, type FunnelKind } from "@asr/core";
import { Filter } from "lucide-react";
import Link from "next/link";
import { Badge, EmptyState, formatDate, PageHeader, table } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { CreateFunnel } from "./create-funnel";

export const metadata = { title: "Funnels" };

export default async function FunnelsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const funnels = startLoading(asUser((tx) => listFunnels(tx, subAccountId)));
  const ctx = await requireModule(subAccountId, "funnels");
  const list = await funnels();
  const admin = canManage(ctx.level);
  const available = Object.keys(FUNNEL_TEMPLATES) as FunnelKind[];
  const scaffolds = available.filter((k) => !FUNNEL_TEMPLATES[k]?.ready);
  const create = admin ? <CreateFunnel subAccountId={subAccountId} available={available} scaffolds={scaffolds} defaultStart={nextEventStart()} /> : null;
  return (
    <>
      <PageHeader title="Funnels" description="Pick a funnel type and get its pages, form, automations and pipeline set up for you, as drafts with a checklist." actions={create} />
      {list.length === 0 ? (
        <EmptyState icon={Filter} title="No funnels yet" action={create}>
          {admin ? "Create a free webinar funnel to start: registration and thank-you pages, reminders, follow-ups and a pipeline." : "Ask an admin to create one."}
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Funnel</th>
                <th className={table.th}>Type</th>
                <th className={table.th}>Event</th>
                <th className={table.th}>Status</th>
              </tr>
            </thead>
            <tbody>
              {list.map((f) => {
                const merge = funnelMergeFields(f.name, parseFunnelSettings(f.settings));
                return (
                  <tr key={f.id} className={table.row}>
                    <td className={table.td}>
                      <Link href={`/s/${subAccountId}/funnels/${f.id}`} className="font-medium text-ink hover:underline">
                        {f.name}
                      </Link>
                      <span className="block text-xs text-muted">Created {formatDate(new Date(f.createdAt))}</span>
                    </td>
                    <td className={`${table.td} text-muted`}>{isFunnelKind(f.type) ? FUNNEL_KINDS[f.type].label : f.type}</td>
                    <td className={`${table.td} text-muted`}>{merge.event_start || "—"}</td>
                    <td className={table.td}>{f.status === "published" ? <Badge tone="success">Live</Badge> : <Badge>Draft</Badge>}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
