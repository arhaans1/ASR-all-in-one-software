import { canManage, listWorkflows, TRIGGER_TYPES, type TriggerType } from "@asr/core";
import { Workflow } from "lucide-react";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, EmptyState, Field, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createWorkflowAction } from "./actions";

export const metadata = { title: "Automations" };
const STATUS = { active: ["success", "On"], paused: ["warning", "Paused"], draft: ["neutral", "Draft"] } as const;

export default async function AutomationsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "automations");
  const list = await asUser((tx) => listWorkflows(tx, subAccountId));
  const create = canManage(ctx.level) ? (
    <FormDialog trigger="New workflow" title="New workflow" description="Pick a trigger and add steps on the next screen." action={createWorkflowAction.bind(null, subAccountId)} submitLabel="Create">
      <Field label="Name" name="name" required autoFocus placeholder="e.g. New lead follow-up" />
    </FormDialog>
  ) : null;
  return (
    <>
      <PageHeader
        title="Automations"
        description="Follow up automatically: when something happens, send messages, wait, tag and create deals."
        actions={
          <div className="flex flex-wrap gap-2">
            <Link href={`/s/${subAccountId}/automations/links`} className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-line px-3 text-sm font-medium text-ink hover:bg-surface-muted">
              Trigger links
            </Link>
            {create}
          </div>
        }
      />
      {list.length === 0 ? (
        <EmptyState icon={Workflow} title="No automations yet" action={create}>
          For example: when the consultation form is submitted, send a thank-you email, wait a day, then a WhatsApp reminder.
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Workflow</th>
                <th className={table.th}>Trigger</th>
                <th className={table.th}>Status</th>
                <th className={table.th}>In progress</th>
                <th className={table.th}>Completed</th>
              </tr>
            </thead>
            <tbody>
              {list.map((w) => {
                const [tone, label] = STATUS[w.status as "draft"] ?? STATUS.draft;
                return (
                  <tr key={w.id} className={table.row}>
                    <td className={table.td}>
                      <Link href={`/s/${subAccountId}/automations/${w.id}`} className="font-medium text-ink hover:underline">{w.name}</Link>
                    </td>
                    <td className={`${table.td} text-muted`}>{TRIGGER_TYPES[(w.trigger as { type: TriggerType }).type] ?? "—"}</td>
                    <td className={table.td}><Badge tone={tone}>{label}</Badge></td>
                    <td className={table.td}>{w.active}</td>
                    <td className={table.td}>{w.completed}</td>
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
