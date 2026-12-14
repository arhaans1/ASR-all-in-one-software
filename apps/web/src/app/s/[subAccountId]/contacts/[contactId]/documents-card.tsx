import { formatMoney, type listDocuments } from "@asr/core";
import { KIND_LABEL, type DocumentKind, isOverdue } from "@asr/core/document-math";
import { IntentLink as Link } from "@/components/intent-link";
import { ButtonLink, Card, CardBody, CardHeader } from "@/components/ui";
import { StatusBadge } from "../../payments/documents/status-badge";

/** The contact's proposals, estimates, contracts and invoices (docs/DOCUMENTS.md). */
export function DocumentsCard({ subAccountId, contactId, docs, canCreate }: { subAccountId: string; contactId: string; docs: Awaited<ReturnType<typeof listDocuments>>; canCreate: boolean }) {
  const base = `/s/${subAccountId}/payments/documents`;
  return (
    <Card>
      <CardHeader
        title="Proposals & invoices"
        actions={canCreate ? <ButtonLink href={`${base}?contact=${contactId}`} variant="secondary" size="sm">New</ButtonLink> : null}
      />
      <CardBody>
        {docs.length ? (
          <ul className="space-y-2 text-sm">
            {docs.map((d) => (
              <li key={d.id} className="flex flex-wrap items-center justify-between gap-2">
                <Link href={`${base}/${d.id}`} className="font-medium text-ink hover:text-brand hover:underline">
                  {KIND_LABEL[d.kind as DocumentKind]} {d.number}
                </Link>
                <span className="flex items-center gap-2">
                  <span className="tabular-nums text-muted">{formatMoney(d.total, d.currency)}</span>
                  <StatusBadge status={d.status} paid={Boolean(d.paidAt)} partlyPaid={d.amountPaid > 0} overdue={isOverdue(d)} />
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted">None yet.</p>
        )}
      </CardBody>
    </Card>
  );
}
