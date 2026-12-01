import { canManage, listChannels, listTemplates, TEMPLATE_STATUS_LABEL } from "@asr/core";
import { ArrowLeft, MessageSquareText, Plus, RefreshCw } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, ButtonLink, EmptyState, PageHeader, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { refreshTemplatesAction } from "./actions";
import { STATUS_TONE } from "./status";

export const metadata = { title: "WhatsApp templates" };

export default async function TemplatesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "conversations");
  const admin = canManage(ctx.level);
  const { list, wa } = await asUser(async (tx) => ({
    list: await listTemplates(tx, subAccountId),
    wa: (await listChannels(tx, subAccountId)).find((c) => c.kind === "whatsapp") ?? null,
  }));
  const base = `/s/${subAccountId}/conversations/templates`;
  const ready = !!wa && !!(wa.settings as { wabaId?: string }).wabaId;
  const actions = admin ? (
    <div className="flex gap-2">
      {ready ? (
        <ActionForm action={refreshTemplatesAction.bind(null, subAccountId)}>
          <SubmitButton variant="secondary" size="sm"><RefreshCw /> Refresh from Meta</SubmitButton>
        </ActionForm>
      ) : null}
      <ButtonLink href={`${base}/new`} size="sm"><Plus /> New template</ButtonLink>
    </div>
  ) : null;
  return (
    <>
      <Link href={`/s/${subAccountId}/conversations/channels`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Channels
      </Link>
      <PageHeader title="WhatsApp templates" description="Pre-approved messages for the official WhatsApp API. They're the only way to message someone who hasn't written to you in the last 24 hours. Meta reviews each one, usually within minutes." actions={actions} />
      {!wa ? (
        <p className="mb-4 rounded-lg bg-warning/10 p-3 text-sm text-warning">Connect the WhatsApp API under Channels first.</p>
      ) : !ready ? (
        <p className="mb-4 rounded-lg bg-warning/10 p-3 text-sm text-warning">Add your WhatsApp Business Account ID under Channels → WhatsApp to submit and refresh templates. You can write drafts now.</p>
      ) : null}
      {list.length === 0 ? (
        <EmptyState icon={MessageSquareText} title="No templates yet" action={actions}>
          For example a thank-you after an enquiry, an appointment reminder, or an offer. Already have approved templates in WhatsApp Manager? Click Refresh from Meta.
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Name</th>
                <th className={table.th}>Language</th>
                <th className={table.th}>Category</th>
                <th className={table.th}>Status</th>
                <th className={table.th}>Message</th>
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <tr key={t.id} className={table.row}>
                  <td className={table.td}>
                    <Link href={`${base}/${t.id}`} className="font-medium text-ink hover:underline">{t.name}</Link>
                  </td>
                  <td className={table.td}>{t.language}</td>
                  <td className={table.td}>{t.category.toLowerCase()}</td>
                  <td className={table.td}>
                    <Badge tone={STATUS_TONE[t.status] ?? "neutral"}>{TEMPLATE_STATUS_LABEL[t.status] ?? t.status}</Badge>
                    {t.status === "rejected" && t.rejectionReason ? <p className="mt-1 text-xs text-danger">{t.rejectionReason.replace(/_/g, " ").toLowerCase()}</p> : null}
                  </td>
                  <td className={`${table.td} max-w-md truncate text-muted`} title={t.body}>{t.body}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
