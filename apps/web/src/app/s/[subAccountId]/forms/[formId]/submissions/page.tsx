import { answerText, canManage, cleanSubmissionFilter, FILTER_DATE_OPTIONS, findSubmissions, formAnswerFiles, formFileSize, getForm, isSignatureValue, oneByOne, pickedDates, resolveDateFilter, SUBMISSIONS_PAGE_SIZE } from "@asr/core";
import { FormTabs } from "../form-tabs";
import { ArrowLeft, ChevronLeft, ChevronRight, Download, Inbox, Paperclip, Search } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { notFound } from "next/navigation";
import { DateRangeInput } from "@/components/date-range-picker";
import { Badge, EmptyState, PageHeader, table } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { AiCheckBadge } from "@/components/forms/ai-check-badge";
import { SignatureImage } from "@/components/forms/signature-image";
import { TrackingSnapshot, trackingSource } from "@/components/tracking-snapshot";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { SubmissionsSelectionBar } from "./delete-submissions";
import { zoneTime } from "@/lib/zone-time";

export const metadata = { title: "Submissions" };

const field = "h-9 rounded-lg border border-line bg-surface px-2.5 text-sm text-ink outline-none focus:border-brand focus:ring-2 focus:ring-brand/20";

type Search = { q?: string; range?: string; from?: string; to?: string; dq?: string; ai?: string; page?: string };

export default async function SubmissionsPage({ params, searchParams }: { params: Promise<{ subAccountId: string; formId: string }>; searchParams: Promise<Search> }) {
  const { subAccountId, formId } = await params;
  const sp = await searchParams;
  // docs/FORMS.md "Find and delete submissions": search, dates (the account's time zone), Disqualified only, pages.
  const filter = cleanSubmissionFilter({ q: sp.q, range: sp.range, from: sp.from, to: sp.to, disqualified: sp.dq, aiRejected: sp.ai });
  const filtered = !!(filter.q || filter.range || filter.from || filter.to || filter.disqualified || filter.aiRejected);
  const pageNo = Math.max(1, Math.min(Number.parseInt(sp.page ?? "1", 10) || 1, 10_000));
  const validId = /^[0-9a-f-]{36}$/i.test(formId);
  // The form and its submissions (RLS applies). Without dates they load while the access check runs; dates need the
  // account's time zone first.
  const load = (timeZone: string | null) =>
    validId
      ? asUser(async (tx) => {
          const [form, found] = await oneByOne(
            () => getForm(tx, subAccountId, formId),
            () => findSubmissions(tx, subAccountId, formId, filter, { limit: SUBMISSIONS_PAGE_SIZE, offset: (pageNo - 1) * SUBMISSIONS_PAGE_SIZE, timeZone }),
          );
          return form ? { form, ...found } : null;
        })
      : Promise.resolve(null);
  const early = filter.range || filter.from || filter.to ? null : startLoading(load(null));
  const ctx = await requireModule(subAccountId, "funnels");
  if (!validId) notFound();
  const data = early ? await early() : await load(ctx.subAccount.timezone);
  if (!data) notFound();
  const { form, rows, total } = data;
  const admin = canManage(ctx.level);
  const query = (extra: Record<string, string | number | null>) => {
    const q = new URLSearchParams();
    if (filter.q) q.set("q", filter.q);
    if (filter.range) q.set("range", filter.range);
    if (filter.from) q.set("from", filter.from);
    if (filter.to) q.set("to", filter.to);
    if (filter.disqualified) q.set("dq", "1");
    if (filter.aiRejected) q.set("ai", "1");
    for (const [k, v] of Object.entries(extra)) if (v != null) q.set(k, String(v));
    const out = q.toString();
    return out ? `?${out}` : "";
  };
  const here = `/s/${subAccountId}/forms/${formId}/submissions`;
  const first = total ? (pageNo - 1) * SUBMISSIONS_PAGE_SIZE + 1 : 0;
  const last = (pageNo - 1) * SUBMISSIONS_PAGE_SIZE + rows.length;
  const pages = Math.max(1, Math.ceil(total / SUBMISSIONS_PAGE_SIZE));
  const labels = [...new Set(rows.flatMap((r) => r.answers.map((a) => a.label)))].slice(0, 6);

  return (
    <>
      <Link href={`/s/${subAccountId}/forms/${formId}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {form.name}
      </Link>
      <PageHeader
        title="Submissions"
        description={`Responses to “${form.name}”. Each one is also saved on the contact.`}
        actions={
          total ? (
            // A plain link: the route answers with the file (every matching submission, not just this page).
            <a href={`${here}/export${query({})}`} className={buttonClass("secondary")} download>
              <Download className="size-4" /> {filtered ? "Export these" : "Export CSV"}
            </a>
          ) : null
        }
      />
      <FormTabs subAccountId={subAccountId} formId={formId} current="/submissions" />
      <form method="get" action={here} role="search" aria-label="Find submissions" className="mb-4 flex flex-wrap items-end gap-3 text-sm">
        <label className="flex min-w-56 flex-1 flex-col gap-1">
          <span className="text-xs font-medium text-muted">Search answers</span>
          <span className="relative">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted" aria-hidden />
            <input name="q" type="search" defaultValue={filter.q ?? ""} placeholder="Name, email, phone or an answer" className={`${field} w-full pl-8`} />
          </span>
        </label>
        <div className="flex flex-col gap-1">
          <span className="text-xs font-medium text-muted">Dates</span>
          <DateRangeInput options={FILTER_DATE_OPTIONS} value={pickedDates(resolveDateFilter(filter, { tz: ctx.subAccount.timezone || "Asia/Kolkata" }))} label="Submission dates" align="start" />
        </div>
        <label className="flex h-9 items-center gap-2">
          <input name="dq" type="checkbox" value="1" defaultChecked={!!filter.disqualified} className="size-4 accent-[var(--color-brand)]" /> Disqualified only
        </label>
        {form.settings.aiCheck.enabled || filter.aiRejected || rows.some((r) => r.aiCheck) ? (
          <label className="flex h-9 items-center gap-2">
            <input name="ai" type="checkbox" value="1" defaultChecked={!!filter.aiRejected} className="size-4 accent-[var(--color-brand)]" /> AI rejected only
          </label>
        ) : null}
        <button type="submit" className={buttonClass("secondary")}>Apply</button>
        {filtered ? (
          <Link href={here} className="h-9 content-center text-sm font-medium text-brand hover:underline">
            Clear
          </Link>
        ) : null}
      </form>
      {rows.length === 0 ? (
        filtered ? (
          <EmptyState icon={Search} title="No responses match">
            Try other words or dates, or <Link href={here} className="font-medium text-brand hover:underline">clear the filters</Link>.
          </EmptyState>
        ) : (
          <EmptyState icon={Inbox} title="No submissions yet">Share the form or add it to a page to start collecting leads.</EmptyState>
        )
      ) : (
        <div id="submissions-list">
        {admin ? <SubmissionsSelectionBar subAccountId={subAccountId} formId={formId} containerId="submissions-list" /> : null}
        <p className="mb-2 text-xs text-muted" aria-live="polite">
          {total <= rows.length && pageNo === 1 ? `${total} ${total === 1 ? "response" : "responses"}` : `${first}–${last} of ${total}`}
          {filtered ? " matching" : ""}
        </p>
        <div className={`${table.wrap} overflow-x-auto`}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                {admin ? (
                  <th className={`${table.th} w-10`}>
                    <input type="checkbox" data-sub-all aria-label="Select every response on this page" className="size-4 accent-[var(--color-brand)]" />
                  </th>
                ) : null}
                <th className={table.th}>When</th>
                {labels.map((l) => (
                  <th key={l} className={table.th}>{l}</th>
                ))}
                <th className={table.th}>Source</th>
                <th className={table.th}>Tracking</th>
                <th className={table.th}><span className="sr-only">Contact</span></th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr data-click-row="" key={r.id} className={table.row}>
                  {admin ? (
                    <td className={`${table.td} w-10`}>
                      <input type="checkbox" data-sub-check value={r.id} aria-label={`Select the response from ${zoneTime(r.createdAt, ctx.subAccount.timezone)}`} className="size-4 accent-[var(--color-brand)]" />
                    </td>
                  ) : null}
                  <td className={`${table.td} whitespace-nowrap text-muted`}>
                    <RowLink href={`${here}/${r.id}`} className="font-medium text-ink hover:underline">{zoneTime(r.createdAt, ctx.subAccount.timezone)}</RowLink>
                    {r.disqualified ? <Badge tone="warning" className="ml-2">Disqualified</Badge> : null}
                    {r.aiCheck ? <AiCheckBadge status={r.aiCheck} className="ml-2" title={r.aiReasons.map((x) => x.reason).join("\n") || undefined} /> : null}
                  </td>
                  {labels.map((l) => {
                    const a = r.answers.find((x) => x.label === l);
                    const v = a?.value ?? "";
                    const files = formAnswerFiles(a);
                    return (
                      <td key={l} className={`${table.td} max-w-56 truncate`} title={files.length ? files.map((f) => `${f.name} (${formFileSize(f.size)})`).join(", ") : answerText(v)}>
                        {files.length ? (
                          <span className="flex flex-col gap-0.5">
                            {files.map((file) => (
                              <a
                                key={file.path}
                                href={`/s/${subAccountId}/forms/${formId}/submissions/file?submission=${r.id}&path=${encodeURIComponent(file.path)}`}
                                className="inline-flex max-w-full items-center gap-1 font-medium text-brand hover:underline"
                                target="_blank"
                                rel="noopener noreferrer"
                              >
                                <Paperclip className="size-3.5 shrink-0" />
                                <span className="truncate">{file.name}</span>
                              </a>
                            ))}
                          </span>
                        ) : isSignatureValue(v) ? (
                          <SignatureImage value={v} />
                        ) : (
                          v
                        )}
                      </td>
                    );
                  })}
                  <td className={`${table.td} max-w-48 truncate text-xs text-muted`}>{trackingSource(r.tracking, r.meta)}</td>
                  <td className={`${table.td} align-top`}>
                    <TrackingSnapshot tracking={r.tracking} />
                  </td>
                  <td className={`${table.td} text-right`}>
                    {r.contactId ? (
                      <Link href={`/s/${subAccountId}/contacts/${r.contactId}`} className="text-sm font-medium text-brand hover:underline">
                        Contact
                      </Link>
                    ) : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {pages > 1 ? (
          <nav aria-label="Pages" className="mt-3 flex items-center justify-between text-sm">
            {pageNo > 1 ? (
              <Link href={`${here}${query({ page: pageNo - 1 > 1 ? pageNo - 1 : null })}`} className={buttonClass("secondary")} rel="prev">
                <ChevronLeft className="size-4" /> Newer
              </Link>
            ) : (
              <span />
            )}
            <span className="text-muted">Page {Math.min(pageNo, pages)} of {pages}</span>
            {pageNo < pages ? (
              <Link href={`${here}${query({ page: pageNo + 1 })}`} className={buttonClass("secondary")} rel="next">
                Older <ChevronRight className="size-4" />
              </Link>
            ) : (
              <span />
            )}
          </nav>
        ) : null}
        </div>
      )}
    </>
  );
}
