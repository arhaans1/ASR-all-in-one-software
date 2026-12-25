"use client";

import { isOverdue, KIND_LABEL, type DocumentKind } from "@asr/core/document-math";
import { FileText } from "lucide-react";
import { useEffect, useState } from "react";
import { FormDialog } from "@/components/form-dialog";
import { IntentLink as Link } from "@/components/intent-link";
import { Checkbox, Field, SelectField } from "@/components/ui";
import { createDocumentAction } from "../payments/documents/actions";
import { StatusBadge } from "../payments/documents/status-badge";
import { dealDocumentsAction, type DealDocuments as Data } from "./deal-document-actions";

const money = (paise: number, currency: string) => new Intl.NumberFormat("en-IN", { style: "currency", currency, maximumFractionDigits: 2 }).format(paise / 100);

/**
 * The deal panel's "Proposals & invoices" (docs/DOCUMENTS.md "Deals"): the documents made for the deal, and its
 * contact's that aren't for any deal, with a new one started from the deal. Loaded when the panel opens; shown to people
 * who can open Payments.
 */
export function DealDocuments({ subAccountId, deal }: { subAccountId: string; deal: { id: string; title: string; value: number | string; currency: string; contactName: string } }) {
  const [data, setData] = useState<Data | null | "error">(null);
  useEffect(() => {
    let gone = false;
    dealDocumentsAction(subAccountId, deal.id)
      .then((d) => !gone && setData(d))
      .catch(() => !gone && setData("error"));
    return () => {
      gone = true;
    };
  }, [subAccountId, deal.id]);
  const loaded = data && data !== "error" ? data : null;
  const value = deal.currency === "INR" ? Number(deal.value) : 0;

  return (
    <section className="border-t border-line pt-4" aria-labelledby="deal-documents" data-deal-documents>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 id="deal-documents" className="text-sm font-medium text-ink">
          Proposals &amp; invoices
        </h3>
        {loaded?.canManage ? (
          <FormDialog
            trigger="+ New proposal"
            triggerLabel="New proposal or document for this deal"
            triggerVariant="secondary"
            triggerSize="sm"
            title="New document for this deal"
            description={`For ${deal.contactName}: their details are filled in. You can change everything on the next page.`}
            action={createDocumentAction.bind(null, subAccountId)}
            submitLabel="Create draft"
          >
            {/* Their own ids: the deal's form behind the dialog has a "title" too. */}
            <input type="hidden" name="dealId" value={deal.id} />
            <SelectField label="Type" id="deal-doc-kind" name="kind" defaultValue="proposal">
              {(Object.keys(KIND_LABEL) as DocumentKind[]).map((k) => (
                <option key={k} value={k}>
                  {KIND_LABEL[k]}
                </option>
              ))}
            </SelectField>
            {loaded.templates.length ? (
              <SelectField label="Or start from a template (it sets the type, tax and lines)" id="deal-doc-templateId" name="templateId" defaultValue="">
                <option value="">No template</option>
                {loaded.templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({KIND_LABEL[t.kind].toLowerCase()})
                  </option>
                ))}
              </SelectField>
            ) : null}
            <Field label="Title" id="deal-doc-title" name="title" defaultValue={deal.title} maxLength={200} />
            <SelectField label="Tax" id="deal-doc-gstMode" name="gstMode" defaultValue="gst">
              <option value="gst">GST bill (CGST + SGST or IGST, GSTINs shown)</option>
              <option value="non_gst">Non-GST bill (no tax lines)</option>
            </SelectField>
            {value > 0 ? <Checkbox name="dealValueLine" defaultChecked label={`Add the deal's value as a line (${money(Math.round(value * 100), "INR")}, before GST)`} /> : null}
          </FormDialog>
        ) : null}
      </div>
      {data === null ? (
        <p className="text-sm text-muted">Loading…</p>
      ) : data === "error" ? (
        <p className="text-sm text-muted">Couldn&apos;t load the documents. Close the deal and open it again.</p>
      ) : data.documents.length ? (
        <ul className="divide-y divide-line rounded-md border border-line">
          {data.documents.map((d) => (
            <li key={d.id}>
              <Link href={`/s/${subAccountId}/payments/documents/${d.id}`} className="flex items-center justify-between gap-3 px-3 py-2 text-sm hover:bg-surface-muted">
                <span className="flex min-w-0 items-center gap-2">
                  <FileText className="size-4 shrink-0 text-muted" />
                  <span className="min-w-0">
                    <span className="block truncate font-medium text-ink">
                      {KIND_LABEL[d.kind]} {d.number}
                    </span>
                    <span className="block truncate text-xs text-muted">
                      {[money(d.total, d.currency), d.title, d.linked ? null : "not linked to a deal"].filter(Boolean).join(" · ")}
                    </span>
                  </span>
                </span>
                <StatusBadge status={d.status} paid={d.paid} partlyPaid={d.amountPaid > 0} overdue={isOverdue({ ...d, paidAt: d.paid ? new Date() : null })} />
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-sm text-muted">Nothing for this deal yet.</p>
      )}
    </section>
  );
}
