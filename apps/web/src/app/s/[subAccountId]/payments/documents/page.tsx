import { dateRangeValue, documentContactChoices, documentProductChoices, FILTER_DATE_OPTIONS, formatMoney, listDocuments, listDocumentTemplates, pickedDates, resolveDateFilter, type DateRangeQuery } from "@asr/core";
import { DOCUMENT_KINDS, KIND_PLURAL, type DocumentKind, isOverdue } from "@asr/core/document-math";
import { ArrowLeft, FileText, LayoutTemplate, Repeat, Search, Settings } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { DateRangePicker } from "@/components/date-range-picker";
import { ButtonLink, EmptyState, Input, PageHeader, table } from "@/components/ui";
import { cn } from "@/components/ui/cn";
import { asUser, requireModule, requireSubAccount, startLoading } from "@/lib/session";
import { NewDocumentButton } from "./new-document";
import { StatusBadge } from "./status-badge";

export const metadata = { title: "Proposals & invoices" };

const DATE = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeZone: "Asia/Kolkata" });

/** Proposals, estimates, contracts and invoices (docs/DOCUMENTS.md). */
export default async function DocumentsPage({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<DateRangeQuery & { kind?: string; q?: string; contact?: string }> }) {
  const { subAccountId } = await params;
  const sp = await searchParams;
  const kind = DOCUMENT_KINDS.includes(sp.kind as DocumentKind) ? (sp.kind as DocumentKind) : undefined;
  const q = sp.q ?? "";
  // By the date on the document. "Today" needs the account's time zone, which comes with the access check.
  const dates = requireSubAccount(subAccountId).then((c) => resolveDateFilter(sp, { tz: c.subAccount.timezone || "Asia/Kolkata" }));
  const documents = startLoading(dates.then((issued) => asUser((tx) => listDocuments(tx, subAccountId, { kind, q, issued }))));
  const ctx = await requireModule(subAccountId, "payments");
  const canManage = ctx.level === "platform_admin" || ctx.permissions.includes("payments.manage");
  const canEditSettings = ctx.level === "platform_admin" || ctx.permissions.includes("settings.edit");
  // The contact picker is checked row by row by RLS, so it gets its own transaction next to the list.
  const [rows, issued, contacts, products, templates] = await Promise.all([
    documents(),
    dates,
    canManage ? asUser((tx) => documentContactChoices(tx, subAccountId)) : [],
    canManage ? asUser((tx) => documentProductChoices(tx, subAccountId)) : [],
    canManage ? asUser((tx) => listDocumentTemplates(tx, subAccountId, { kind })) : [],
  ]);
  const base = `/s/${subAccountId}/payments/documents`;
  const picked = dateRangeValue(issued);
  const link = (k: DocumentKind | undefined, keep: Record<string, string | undefined> = picked) => {
    const s = new URLSearchParams({ ...(k ? { kind: k } : {}), ...keep }).toString();
    return s ? `${base}?${s}` : base;
  };
  const newButton = canManage ? <NewDocumentButton subAccountId={subAccountId} kind={kind} contacts={contacts} products={products} contactId={sp.contact} templates={templates.map((t) => ({ id: t.id, name: t.name, kind: t.kind }))} /> : null;
  const tab = (k: DocumentKind | undefined, label: string) => (
    <Link
      key={label}
      href={link(k)}
      aria-current={kind === k ? "page" : undefined}
      className={cn("rounded-lg px-3 py-1.5 text-sm font-medium", kind === k ? "bg-surface-muted text-ink" : "text-muted hover:text-ink")}
    >
      {label}
    </Link>
  );

  return (
    <>
      <PageHeader
        title="Proposals & invoices"
        description="Send a proposal, then an estimate and contract to sign, then the invoice. Each one converts to the next with its lines and client."
        actions={
          <>
            <ButtonLink href={`/s/${subAccountId}/payments`} variant="ghost">
              <ArrowLeft /> Payments
            </ButtonLink>
            <ButtonLink href={`${base}/templates`} variant="secondary">
              <LayoutTemplate /> Templates
            </ButtonLink>
            <ButtonLink href={`${base}/recurring`} variant="secondary">
              <Repeat /> Recurring
            </ButtonLink>
            {canEditSettings ? (
              <ButtonLink href={`${base}/settings`} variant="secondary">
                <Settings /> Settings
              </ButtonLink>
            ) : null}
            {newButton}
          </>
        }
      />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Document types" className="flex flex-wrap gap-1">
          {tab(undefined, "All")}
          {DOCUMENT_KINDS.map((k) => tab(k, KIND_PLURAL[k]))}
        </nav>
        <div className="flex flex-wrap items-center gap-2">
        <DateRangePicker options={FILTER_DATE_OPTIONS} value={pickedDates(issued)} label="Document dates" />
        <form className="flex max-w-xs items-center gap-2" role="search">
          {kind ? <input type="hidden" name="kind" value={kind} /> : null}
          {Object.entries(picked).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <Input name="q" defaultValue={q} placeholder="Search number, title or client" aria-label="Search documents" />
        </form>
        </div>
      </div>
      {rows.length === 0 ? (
        q || issued.preset !== "all" ? (
          <EmptyState icon={Search} title="Nothing matches" action={<ButtonLink href={link(kind, {})} variant="secondary">Clear search</ButtonLink>}>
            Try other dates, a number, a title or the client&apos;s name.
          </EmptyState>
        ) : (
          <EmptyState icon={FileText} title={kind ? `No ${KIND_PLURAL[kind].toLowerCase()} yet` : "No documents yet"} action={newButton}>
            Start with a proposal for a contact. Their billing details fill in the client; products fill in the lines, and you can change any price for this client.
          </EmptyState>
        )
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Number</th>
                <th className={table.th}>Client</th>
                <th className={table.th}>Status</th>
                <th className={table.th}>Date</th>
                <th className={`${table.th} text-right`}>Total</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((d) => (
                <tr data-click-row="" key={d.id} className={table.row}>
                  <td className={table.td}>
                    <RowLink href={`${base}/${d.id}`} className="font-medium text-ink hover:text-brand hover:underline">
                      {d.number}
                    </RowLink>
                    <p className="text-xs text-muted">
                      {d.kind.charAt(0).toUpperCase() + d.kind.slice(1)}
                      {d.gstMode === "non_gst" ? " · non-GST" : ""}
                      {d.title ? ` · ${d.title}` : ""}
                    </p>
                  </td>
                  <td className={table.td}>{d.client.companyName || d.client.name || <span className="text-muted">—</span>}</td>
                  <td className={table.td}>
                    <StatusBadge status={d.status} paid={Boolean(d.paidAt)} partlyPaid={d.amountPaid > 0} overdue={isOverdue(d)} />
                  </td>
                  <td className={`${table.td} text-muted`}>{DATE.format(new Date(`${d.issueDate}T12:00:00+05:30`))}</td>
                  <td className={`${table.td} text-right tabular-nums`}>{formatMoney(d.total, d.currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
