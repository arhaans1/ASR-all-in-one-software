import { answerText, getForm, isSignatureValue, listSubmissions, oneByOne } from "@asr/core";
import { ArrowLeft, Inbox } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Badge, EmptyState, PageHeader, table } from "@/components/ui";
import { SignatureImage } from "@/components/forms/signature-image";
import { TrackingSnapshot, trackingSource } from "@/components/tracking-snapshot";
import { asUser, requireModule, startLoading } from "@/lib/session";

export const metadata = { title: "Submissions" };
const TIME = new Intl.DateTimeFormat("en-IN", { dateStyle: "medium", timeStyle: "short" });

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
  await requireModule(subAccountId, "funnels");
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
      <PageHeader title="Submissions" description={`Latest ${rows.length} responses to “${form.name}”. Each one is also saved on the contact.`} />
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
                    {TIME.format(r.createdAt)}
                    {r.disqualified ? <Badge tone="warning" className="ml-2">Disqualified</Badge> : null}
                  </td>
                  {labels.map((l) => {
                    const v = r.answers.find((a) => a.label === l)?.value ?? "";
                    return (
                      <td key={l} className={`${table.td} max-w-56 truncate`} title={answerText(v)}>
                        {isSignatureValue(v) ? <SignatureImage value={v} /> : v}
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
