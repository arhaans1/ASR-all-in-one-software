import { formatMoney, type listDocuments } from "@asr/core";
import { KIND_LABEL, type DocumentKind, isOverdue } from "@asr/core/document-math";
import { FileText, Plus } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { buttonClass } from "@/components/ui";
import { StatusBadge } from "../../payments/documents/status-badge";
import { LinkedCard } from "./record-shell";

/** The contact's proposals, estimates, contracts and invoices (docs/DOCUMENTS.md). */
export function DocumentsCard({
  subAccountId,
  contactId,
  userId,
  docs,
  canCreate,
}: {
  subAccountId: string;
  contactId: string;
  userId: string;
  docs: Awaited<ReturnType<typeof listDocuments>>;
  canCreate: boolean;
}) {
  const base = `/s/${subAccountId}/payments/documents`;
  return (
    <LinkedCard
      id="documents"
      userId={userId}
      title="Proposals & invoices"
      icon={<FileText />}
      meta={docs.length ? String(docs.length) : undefined}
      defaultOpen={docs.length > 0}
      actions={
        canCreate ? (
          <Link href={`${base}?contact=${contactId}`} aria-label="New proposal or invoice" title="New proposal or invoice" className={buttonClass("ghost", "icon")}>
            <Plus />
          </Link>
        ) : null
      }
    >
      {docs.length ? (
        <ul className="divide-y divide-line text-sm">
          {docs.map((d) => (
            <li key={d.id} className="flex items-center justify-between gap-2 px-4 py-2.5">
              <Link href={`${base}/${d.id}`} className="min-w-0 truncate font-medium text-ink hover:text-brand hover:underline">
                {KIND_LABEL[d.kind as DocumentKind]} {d.number}
              </Link>
              <span className="flex shrink-0 items-center gap-2">
                <span className="text-muted tabular-nums">{formatMoney(d.total, d.currency)}</span>
                <StatusBadge status={d.status} paid={Boolean(d.paidAt)} partlyPaid={d.amountPaid > 0} overdue={isOverdue(d)} />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-3 text-sm text-muted">No proposals, estimates or invoices yet.</p>
      )}
    </LinkedCard>
  );
}
