import { answerText, formAnswerFiles, formFileSize, getForm, isSignatureValue, listSubmissions, oneByOne } from "@asr/core";
import { FormTabs } from "../form-tabs";
import { ArrowLeft, Download, Inbox, Paperclip } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { Badge, EmptyState, PageHeader, table } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { SignatureImage } from "@/components/forms/signature-image";
import { TrackingSnapshot, trackingSource } from "@/components/tracking-snapshot";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";

export const metadata = { title: "Submissions" };

export default async function SubmissionsPage({ params }: { params: Promise<{ subAccountId: string; formId: string }> }) {
  const { subAccountId, formId } = await params;
  const validId = /^[0-9a-f-]{36}$/i.test(formId);
  // The form and its submissions load while the access check runs (RLS applies).
  const loaded = startLoading(
    validId
      ? asUser(async (tx) => {
          const [form, rows] = await oneByOne(() => getForm(tx, subAccountId, formId), () => listSubmissions(tx, subAccountId, formId, 200));
          return form ? { form, rows } : null;
        })
      : Promise.resolve(null),
  );
  const ctx = await requireModule(subAccountId, "funnels");
  if (!validId) notFound();
  const data = await loaded();
  if (!data) notFound();
  const { form, rows } = data;
  const labels = [...new Set(rows.flatMap((r) => r.answers.map((a) => a.label)))].slice(0, 6);

  return (
    <>
      <Link href={`/s/${subAccountId}/forms/${formId}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> {form.name}
      </Link>
      <PageHeader
        title="Submissions"
        description={`Latest ${rows.length} responses to “${form.name}”. Each one is also saved on the contact.`}
        actions={
          rows.length ? (
            // A plain link: the route answers with the file (every submission, not just the latest shown here).
            <a href={`/s/${subAccountId}/forms/${formId}/submissions/export`} className={buttonClass("secondary")} download>
              <Download className="size-4" /> Export CSV
            </a>
          ) : null
        }
      />
      <FormTabs subAccountId={subAccountId} formId={formId} current="/submissions" />
      {rows.length === 0 ? (
        <EmptyState icon={Inbox} title="No submissions yet">Share the form or add it to a page to start collecting leads.</EmptyState>
      ) : (
        <div className={`${table.wrap} overflow-x-auto`}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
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
                <tr key={r.id} className={table.row}>
                  <td className={`${table.td} whitespace-nowrap text-muted`}>
                    {zoneTime(r.createdAt, ctx.subAccount.timezone)}
                    {r.disqualified ? <Badge tone="warning" className="ml-2">Disqualified</Badge> : null}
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
      )}
    </>
  );
}
