import { documentContactChoices, listDocumentTemplates, listRecurringInvoices, recurringLabel, RECURRING_UNITS, type RecurringInvoiceRow } from "@asr/core";
import { todayInIndia } from "@asr/core/document-math";
import { ArrowLeft, Repeat } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, ButtonLink, Checkbox, EmptyState, Field, PageHeader, SelectField, table } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { createRecurringAction, updateRecurringAction } from "../actions";
import { DeleteRecurringButton, PauseRecurringButton } from "./recurring-buttons";

export const metadata = { title: "Recurring invoices" };

const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "UTC" });
const day = (iso: string) => DATE.format(new Date(`${iso}T12:00:00Z`));
const UNIT_NAME = { week: "weeks", month: "months", year: "years" } as const;

type Choice = { id: string; name: string; detail: string };

/** The fields of the new / edit dialogs. */
function Fields({ templates, contacts, r }: { templates: { id: string; name: string }[]; contacts: Choice[]; r?: RecurringInvoiceRow }) {
  const key = r?.id ?? "new";
  return (
    <>
      <SelectField label="Invoice template" name="templateId" id={`rt-${key}`} defaultValue={r?.templateId ?? templates[0]?.id ?? ""} required>
        {templates.map((t) => (
          <option key={t.id} value={t.id}>
            {t.name}
          </option>
        ))}
      </SelectField>
      <SelectField label="Client" name="contactId" id={`rc-${key}`} defaultValue={r?.contactId ?? ""} required>
        <option value="" disabled>
          Pick a contact
        </option>
        {contacts.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
            {c.detail ? ` (${c.detail})` : ""}
          </option>
        ))}
      </SelectField>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Every" name="every" id={`re-${key}`} type="number" min={1} max={12} defaultValue={r?.every ?? 1} required />
        <SelectField label="Period" name="unit" id={`ru-${key}`} defaultValue={r?.unit ?? "month"}>
          {RECURRING_UNITS.map((u) => (
            <option key={u} value={u}>
              {UNIT_NAME[u]}
            </option>
          ))}
        </SelectField>
      </div>
      <Field label="First invoice on" name="startOn" id={`rs-${key}`} type="date" min={r ? undefined : todayInIndia()} defaultValue={r?.startOn ?? todayInIndia()} required />
      <Field label="Stop after" name="maxCount" id={`rm-${key}`} type="number" min={1} max={120} hint="invoices; blank to keep going until stopped" defaultValue={r?.maxCount ?? ""} />
      <Checkbox name="autoSend" label="Email each invoice to the client automatically (otherwise it's saved as a draft to check and send)" defaultChecked={r?.autoSend ?? true} />
    </>
  );
}

/** Recurring invoices (docs/DOCUMENTS.md "Recurring invoices"). */
export default async function RecurringInvoicesPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "payments");
  const canManage = ctx.level === "platform_admin" || ctx.permissions.includes("payments.manage");
  const [rows, templates, contacts] = await Promise.all([
    asUser((tx) => listRecurringInvoices(tx, subAccountId)),
    canManage ? asUser((tx) => listDocumentTemplates(tx, subAccountId, { kind: "invoice" })) : [],
    canManage ? asUser((tx) => documentContactChoices(tx, subAccountId)) : [],
  ]);
  const base = `/s/${subAccountId}/payments/documents`;
  const choices = templates.map((t) => ({ id: t.id, name: t.name }));
  const newButton =
    canManage && templates.length ? (
      <FormDialog
        trigger="New recurring invoice"
        title="New recurring invoice"
        description="An invoice template sent to one client on a schedule. Each invoice is made on its date from the template as it is then, with merge fields filled for the client."
        action={createRecurringAction.bind(null, subAccountId)}
        submitLabel="Start"
      >
        <Fields templates={choices} contacts={contacts} />
      </FormDialog>
    ) : null;

  return (
    <>
      <PageHeader
        title="Recurring invoices"
        description="Bill a client every week, month or year. Each invoice is numbered from your series, dated its day, and emailed with a link to pay."
        actions={
          <>
            <ButtonLink href={base} variant="ghost">
              <ArrowLeft /> Proposals &amp; invoices
            </ButtonLink>
            {newButton}
          </>
        }
      />
      {rows.length === 0 ? (
        <EmptyState
          icon={Repeat}
          title="No recurring invoices yet"
          action={newButton ?? (canManage ? <ButtonLink href={`${base}/templates`} variant="secondary">Templates</ButtonLink> : null)}
        >
          {templates.length || !canManage
            ? "Pick an invoice template and a client, how often, and when to start."
            : "First save an invoice as a template (open an invoice, then Save as template). Then pick it here with a client and how often."}
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Client</th>
                <th className={table.th}>Schedule</th>
                <th className={table.th}>Next invoice</th>
                <th className={table.th}>Made</th>
                {canManage ? <th className={`${table.th} text-right`}>Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={table.row} data-recurring-row={r.contactName}>
                  <td className={table.td}>
                    <p className="font-medium text-ink">{r.contactName}</p>
                    <p className="text-xs text-muted">
                      {r.templateName}
                      {r.autoSend ? " · emailed automatically" : " · saved as a draft"}
                    </p>
                  </td>
                  <td className={table.td}>
                    {recurringLabel(r.every, r.unit)}
                    <p className="text-xs text-muted">from {day(r.startOn)}</p>
                  </td>
                  <td className={table.td}>
                    {r.status === "active" ? (
                      day(r.nextOn)
                    ) : r.status === "paused" ? (
                      <Badge tone="warning">Paused</Badge>
                    ) : (
                      <Badge tone="neutral">Finished</Badge>
                    )}
                    {r.lastError ? <p className="mt-1 max-w-xs text-xs text-danger">{r.lastError}</p> : null}
                  </td>
                  <td className={`${table.td} text-muted`}>
                    {r.count}
                    {r.maxCount ? ` of ${r.maxCount}` : ""}
                    {r.lastDocumentId && r.lastNumber ? (
                      <p className="text-xs">
                        Last:{" "}
                        <Link href={`${base}/${r.lastDocumentId}`} className="text-brand hover:underline">
                          {r.lastNumber}
                        </Link>
                      </p>
                    ) : null}
                  </td>
                  {canManage ? (
                    <td className={`${table.td} text-right`}>
                      <div className="flex items-center justify-end gap-1">
                        {r.status !== "ended" ? <PauseRecurringButton subAccountId={subAccountId} id={r.id} paused={r.status === "paused"} /> : null}
                        <FormDialog
                          trigger="Edit"
                          triggerVariant="ghost"
                          triggerSize="sm"
                          plusIcon={false}
                          title={`Recurring invoice for ${r.contactName}`}
                          description="A changed schedule starts from its next date from today. The client's details are taken from the contact again."
                          action={updateRecurringAction.bind(null, subAccountId, r.id)}
                          submitLabel="Save"
                        >
                          <Fields templates={choices.some((c) => c.id === r.templateId) ? choices : [{ id: r.templateId, name: r.templateName }, ...choices]} contacts={contacts} r={r} />
                        </FormDialog>
                        <DeleteRecurringButton subAccountId={subAccountId} id={r.id} name={r.contactName} />
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
