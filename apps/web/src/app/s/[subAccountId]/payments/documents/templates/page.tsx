import { documentContactChoices, formatMoney, listDocumentTemplates } from "@asr/core";
import { KIND_LABEL } from "@asr/core/document-math";
import { ArrowLeft, LayoutTemplate } from "lucide-react";
import { FormDialog } from "@/components/form-dialog";
import { ButtonLink, Checkbox, EmptyState, Field, Label, PageHeader, Textarea, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { updateTemplateAction } from "../actions";
import { NewDocumentButton } from "../new-document";
import { LookFields } from "../look-fields";
import { DeleteTemplateButton } from "./template-buttons";

export const metadata = { title: "Document templates" };

/** Reusable proposals, estimates, contracts and invoices (docs/DOCUMENTS.md "Templates"). */
export default async function DocumentTemplatesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "payments");
  const canManage = ctx.level === "platform_admin" || ctx.permissions.includes("payments.manage");
  const [templates, contacts] = await Promise.all([
    asUser((tx) => listDocumentTemplates(tx, subAccountId)),
    canManage ? asUser((tx) => documentContactChoices(tx, subAccountId)) : [],
  ]);
  const base = `/s/${subAccountId}/payments/documents`;

  return (
    <>
      <PageHeader
        title="Document templates"
        description="Save a proposal, estimate, contract or invoice you send often, then start new ones from it. Merge fields like {{contact.first_name}} fill in for the client."
        actions={
          <>
            <ButtonLink href={base} variant="ghost">
              <ArrowLeft /> Proposals &amp; invoices
            </ButtonLink>
            <ButtonLink href={`${base}/recurring`} variant="secondary">
              Recurring invoices
            </ButtonLink>
          </>
        }
      />
      {templates.length === 0 ? (
        <EmptyState icon={LayoutTemplate} title="No templates yet" action={<ButtonLink href={base} variant="secondary">Open a document</ButtonLink>}>
          Open any document and click Save as template. Its lines, text and settings are kept; the client, number and dates aren&apos;t.
        </EmptyState>
      ) : (
        <>
          <div className={table.wrap}>
            <table className={table.table}>
              <thead className={table.head}>
                <tr>
                  <th className={table.th}>Template</th>
                  <th className={table.th}>Lines</th>
                  <th className={table.th}>Due</th>
                  {canManage ? <th className={`${table.th} text-right`}>Actions</th> : null}
                </tr>
              </thead>
              <tbody>
                {templates.map((t) => {
                  const subtotal = t.lines.reduce((sum, l) => sum + Math.round(l.qty * l.unitPrice), 0);
                  return (
                    <tr key={t.id} className={table.row} data-template-row={t.name}>
                      <td className={table.td}>
                        <p className="font-medium text-ink">{t.name}</p>
                        <p className="text-xs text-muted">
                          {KIND_LABEL[t.kind]}
                          {t.gstMode === "non_gst" ? " · non-GST" : ""}
                          {t.title ? ` · ${t.title}` : ""}
                          {t.paymentSchedule?.length ? ` · ${t.paymentSchedule.length} parts` : ""}
                        </p>
                      </td>
                      <td className={`${table.td} text-muted`}>
                        {t.lines.length ? `${t.lines.length} ${t.lines.length === 1 ? "line" : "lines"} · ${formatMoney(subtotal, "INR")} before tax` : "—"}
                      </td>
                      <td className={`${table.td} text-muted`}>{t.dueDays === null ? "—" : t.dueDays === 0 ? "On the day" : `${t.dueDays} days after`}</td>
                      {canManage ? (
                        <td className={`${table.td} text-right`}>
                          <div className="flex items-center justify-end gap-1">
                            <NewDocumentButton
                              subAccountId={subAccountId}
                              kind={t.kind}
                              contacts={contacts}
                              products={[]}
                              templates={[{ id: t.id, name: t.name, kind: t.kind }]}
                              templateId={t.id}
                              triggerVariant="secondary"
                              label="Use"
                            />
                            <FormDialog
                              trigger="Edit"
                              triggerVariant="ghost"
                              triggerSize="sm"
                              plusIcon={false}
                              title={`Edit ${t.name}`}
                              description="To change its lines, start a document from it, edit them there, then Save as template and pick this one to replace."
                              action={updateTemplateAction.bind(null, subAccountId, t.id)}
                              submitLabel="Save template"
                            >
                              <Field label="Name" name="name" defaultValue={t.name} maxLength={80} required />
                              <Field label="Title" name="title" hint="optional; merge fields work" defaultValue={t.title ?? ""} maxLength={200} />
                              <LookFields scope="template" id={`tl-${t.id}`} values={t} subtitle={t.kind !== "invoice"} />
                              {t.kind === "contract" ? null : (
                                <Field label="Due (days after the document's date)" name="dueDays" type="number" min={0} max={365} hint="blank for no due date" defaultValue={t.dueDays ?? ""} />
                              )}
                              <div>
                                <Label htmlFor={`tn-${t.id}`} hint="optional">Notes</Label>
                                <Textarea id={`tn-${t.id}`} name="notes" defaultValue={t.notes ?? ""} maxLength={5000} />
                              </div>
                              <div>
                                <Label htmlFor={`tt-${t.id}`} hint="optional">Terms</Label>
                                <Textarea id={`tt-${t.id}`} name="terms" defaultValue={t.terms ?? ""} maxLength={20000} />
                              </div>
                              <div className="flex flex-col gap-2">
                                <Checkbox name="showBankDetails" label="Show our bank details" defaultChecked={t.showBankDetails} />
                                {t.kind === "proposal" ? null : <Checkbox name="paymentLink" label="Add a Razorpay payment link" defaultChecked={t.paymentLink} />}
                                {t.kind === "proposal" || t.kind === "estimate" ? <Checkbox name="requiresSignature" label="Ask the client to sign when they accept" defaultChecked={t.requiresSignature} /> : null}
                              </div>
                            </FormDialog>
                            <DeleteTemplateButton subAccountId={subAccountId} templateId={t.id} name={t.name} />
                          </div>
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-sm text-muted">To change a template&apos;s lines, start a document from it, edit them, then click Save as template on that document and replace this one.</p>
        </>
      )}
    </>
  );
}
