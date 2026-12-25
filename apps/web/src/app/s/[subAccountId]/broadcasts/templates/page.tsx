import { listEmailTemplates, STARTER_EMAIL_TEMPLATES } from "@asr/core";
import { LayoutTemplate } from "lucide-react";
import { RowLink } from "@/components/row-link";
import { ButtonLink, Card, CardBody, EmptyState, PageHeader, table } from "@/components/ui";
import { asUser } from "@/lib/session";
import { requireEmailSender } from "./access";

export const metadata = { title: "Email templates" };

export default async function EmailTemplatesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const { ctx, canEdit } = await requireEmailSender(subAccountId);
  const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: ctx.subAccount.timezone, dateStyle: "medium" });
  const list = await asUser((tx) => listEmailTemplates(tx, subAccountId));
  const base = `/s/${subAccountId}/broadcasts/templates`;
  const create = canEdit ? <ButtonLink href={`${base}/new`}>New template</ButtonLink> : null;
  return (
    <>
      <PageHeader
        back={{ href: `/s/${subAccountId}/broadcasts`, label: "Broadcasts" }}
        title="Email templates"
        description="Saved email designs to start broadcasts and automation emails from. Using a template copies it, so changing a template later doesn't change emails already set up."
        actions={create}
      />
      {list.length === 0 ? (
        <EmptyState icon={LayoutTemplate} title="No saved templates yet" action={create}>
          Start from one of the designs below, or use "Save as template" in any designed email.
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Template</th>
                <th className={table.th}>Subject</th>
                <th className={table.th}>Design</th>
                <th className={table.th}>Updated</th>
              </tr>
            </thead>
            <tbody>
              {list.map((t) => (
                <tr data-click-row="" key={t.id} className={table.row}>
                  <td className={table.td}>
                    <RowLink href={`${base}/${t.id}`} className="font-medium text-ink hover:text-brand">{t.name}</RowLink>
                  </td>
                  <td className={`${table.td} max-w-xs truncate text-muted`}>{t.subject || "—"}</td>
                  <td className={`${table.td} tabular-nums`}>{"html" in t.design ? "HTML" : t.design.blocks.length}</td>
                  <td className={`${table.td} text-muted`}>{TIME.format(t.updatedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <h2 className="mb-3 mt-8 text-sm font-semibold text-ink">Starter designs</h2>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {STARTER_EMAIL_TEMPLATES.map((s) => (
          <Card key={s.key} className="flex flex-col">
            <CardBody className="flex flex-1 flex-col gap-2">
              <p className="font-medium text-ink">{s.name}</p>
              <p className="line-clamp-2 text-xs text-muted">{s.subject}</p>
              {canEdit ? (
                <ButtonLink size="sm" variant="secondary" className="mt-auto self-start" href={`${base}/new?starter=${s.key}`}>
                  Customise
                </ButtonLink>
              ) : null}
            </CardBody>
          </Card>
        ))}
      </div>
    </>
  );
}
