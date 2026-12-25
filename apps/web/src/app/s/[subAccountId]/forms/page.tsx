import { listForms } from "@asr/core";
import { ClipboardList } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, EmptyState, Field, formatDate, PageHeader, table } from "@/components/ui";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { createFormAction } from "./actions";
import { BuildFormWithAi } from "./build-with-ai";

export const metadata = { title: "Forms" };

export default async function FormsPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const formList = startLoading(asUser((tx) => listForms(tx, subAccountId)));
  await requireModule(subAccountId, "funnels");
  const list = await formList();
  const create = (
    <div className="flex flex-wrap gap-2">
      <BuildFormWithAi subAccountId={subAccountId} />
      <FormDialog trigger="New form" title="New form" description="Starts with name, email, phone and a message, and paused: turn it on when it's ready." action={createFormAction.bind(null, subAccountId)} submitLabel="Create form">
        <Field label="Form name" name="name" required autoFocus placeholder="e.g. Free consultation request" />
        <label className="flex items-start gap-2 text-sm text-ink">
          <input type="checkbox" name="acceptNow" className="mt-0.5 size-4 accent-brand" />
          <span>
            Accept responses right away
            <span className="block text-xs text-muted">Its link and any page it's on take answers as soon as it's created.</span>
          </span>
        </label>
      </FormDialog>
    </div>
  );
  return (
    <>
      <PageHeader title="Forms" description="Collect leads on your pages, with a link or embedded on any website. Every submission creates or updates a contact." actions={create} />
      {list.length === 0 ? (
        <EmptyState icon={ClipboardList} title="No forms yet" action={create}>
          Create a form, then add it to a page or share its link.
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Form</th>
                <th className={table.th}>Status</th>
                <th className={table.th}>Submissions</th>
                <th className={table.th}>Last submission</th>
              </tr>
            </thead>
            <tbody>
              {list.map((f) => (
                <tr data-click-row="" key={f.id} className={table.row}>
                  <td className={table.td}>
                    <RowLink href={`/s/${subAccountId}/forms/${f.id}`} className="font-medium text-ink hover:underline">
                      {f.name}
                    </RowLink>
                  </td>
                  <td className={table.td}>{f.status === "active" ? <Badge tone="success">Accepting</Badge> : <Badge>Paused</Badge>}</td>
                  <td className={table.td}>
                    <Link href={`/s/${subAccountId}/forms/${f.id}/submissions`} className="text-ink hover:underline">
                      {f.submissions}
                    </Link>
                  </td>
                  <td className={`${table.td} text-muted`}>{f.lastSubmissionAt ? formatDate(new Date(f.lastSubmissionAt)) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
