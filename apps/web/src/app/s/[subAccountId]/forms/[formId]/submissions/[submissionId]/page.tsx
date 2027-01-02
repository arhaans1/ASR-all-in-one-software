import { AI_CHECK_NOTES, canManage, formAnswerFiles, formFileSize, getContact, getForm, getSubmission, isSignatureValue, oneByOne, submissionCorrection } from "@asr/core";
import { ArrowLeft, Paperclip, UserRound } from "lucide-react";
import { notFound } from "next/navigation";
import { IntentLink as Link } from "@/components/intent-link";
import { WrongCallButton } from "@/components/forms/wrong-call";
import { AiCheckBadge } from "@/components/forms/ai-check-badge";
import { SignatureImage } from "@/components/forms/signature-image";
import { TrackingSnapshot, trackingSource } from "@/components/tracking-snapshot";
import { Badge, PageHeader } from "@/components/ui";
import { buttonClass } from "@/components/ui/button";
import { asUser, requireModule, startLoading } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { ApproveAnywayButton } from "./approve-anyway";
import { DeleteSubmissionButton } from "../delete-submissions";

export const metadata = { title: "Submission" };

/** One response to a form: every question and answer as submitted, files, where it came from, and the contact. */
export default async function SubmissionPage({ params }: { params: Promise<{ subAccountId: string; formId: string; submissionId: string }> }) {
  const { subAccountId, formId, submissionId } = await params;
  const valid = [formId, submissionId].every((id) => /^[0-9a-f-]{36}$/i.test(id));
  // The response loads while the access check runs (RLS applies).
  const loaded = startLoading(
    valid
      ? asUser(async (tx) => {
          const [form, row] = await oneByOne(() => getForm(tx, subAccountId, formId), () => getSubmission(tx, subAccountId, formId, submissionId));
          if (!form || !row) return null;
          const contact = row.contactId ? await getContact(tx, subAccountId, row.contactId) : null;
          return { form, row, contact, correction: row.aiCheck ? await submissionCorrection(tx, row.id) : null };
        })
      : Promise.resolve(null),
  );
  const ctx = await requireModule(subAccountId, "funnels");
  if (!valid) notFound();
  const data = await loaded();
  if (!data) notFound();
  const { form, row, contact, correction } = data;
  const name = contact ? [contact.firstName, contact.lastName].filter(Boolean).join(" ") || contact.email || contact.phone || "Contact" : null;
  const source = trackingSource(row.tracking, row.meta);

  return (
    <>
      <Link href={`/s/${subAccountId}/forms/${formId}/submissions`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="size-4" /> Submissions to {form.name}
      </Link>
      <PageHeader
        title={name ? `${name}'s answers` : "Submission"}
        description={`Sent ${zoneTime(row.createdAt, ctx.subAccount.timezone)} to “${form.name}”.`}
        actions={
          <>
            {contact ? (
              <Link href={`/s/${subAccountId}/contacts/${contact.id}`} className={buttonClass("secondary")}>
                <UserRound className="size-4" /> Open contact
              </Link>
            ) : null}
            {canManage(ctx.level) ? <DeleteSubmissionButton subAccountId={subAccountId} formId={formId} submissionId={row.id} /> : null}
          </>
        }
      />
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_300px]">
        <section className="rounded-xl border border-line bg-surface shadow-xs" aria-label="Answers">
          {row.disqualified ? (
            <p className="border-b border-line px-4 py-2.5 text-sm">
              <Badge tone="warning">Disqualified</Badge> <span className="ml-1 text-muted">An answer matched one of the form's disqualify rules.</span>
            </p>
          ) : null}
          {row.aiCheck ? (
            <div className="border-b border-line px-4 py-3 text-sm" data-testid="ai-check">
              <div className="flex flex-col items-start gap-2 sm:flex-row sm:flex-wrap sm:items-center sm:gap-x-3">
                <AiCheckBadge status={row.aiCheck} />
                <span className="min-w-0 text-muted sm:flex-1 sm:basis-60">
                  {row.aiApprovedAt
                    ? `Approved by the team on ${zoneTime(row.aiApprovedAt, ctx.subAccount.timezone)}.`
                    : row.aiCheck === "approved"
                      ? "The answers look real and fit what you asked for."
                      : row.aiCheck === "rejected"
                        ? row.aiNote === "team"
                          ? "Rejected by the team. They weren't told, and can't book a call."
                          : "They saw the reasons below and can't book a call."
                        : row.aiCheck === "skipped"
                          ? `The lead was let through without a check. ${AI_CHECK_NOTES[row.aiNote ?? ""] ?? ""}`
                          : "The answers are being checked now."}
                  {row.aiAttempts ? ` They changed their answers ${row.aiAttempts === 1 ? "once" : `${row.aiAttempts} times`}.` : ""}
                </span>
                {row.aiCheck === "pending" ? null : (
                  <div className="flex flex-wrap items-center gap-2">
                    <WrongCallButton key={`${row.aiCheck}:${correction?.shouldBe}:${correction?.reason}`} subAccountId={subAccountId} formId={formId} submissionId={row.id} aiCheck={row.aiCheck} saved={correction} />
                    {row.aiCheck === "rejected" ? <ApproveAnywayButton subAccountId={subAccountId} formId={formId} submissionId={row.id} /> : null}
                  </div>
                )}
              </div>
              {row.aiCheck === "rejected" && row.aiReasons.length ? (
                <ul className="mt-2 list-disc space-y-1 pl-5">
                  {row.aiReasons.map((r, i) => (
                    <li key={i} className="break-words">{r.label ? <span className="text-muted">{r.label}: </span> : null}{r.reason}</li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
          {row.answers.length ? (
            <dl className="divide-y divide-line" data-testid="submission-answers">
              {row.answers.map((a, i) => {
                const files = formAnswerFiles(a);
                return (
                  <div key={i} className="grid gap-1 px-4 py-3 text-sm sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:gap-4">
                    <dt className="break-words text-muted">{a.label || "Untitled question"}</dt>
                    <dd className="min-w-0 break-words whitespace-pre-wrap text-ink">
                      {files.length ? (
                        <span className="flex flex-col gap-1">
                          {files.map((file) => (
                            <a
                              key={file.path}
                              href={`/s/${subAccountId}/forms/${formId}/submissions/file?submission=${row.id}&path=${encodeURIComponent(file.path)}`}
                              className="inline-flex max-w-full items-center gap-1 font-medium text-brand hover:underline"
                              target="_blank"
                              rel="noopener noreferrer"
                            >
                              <Paperclip className="size-3.5 shrink-0" />
                              <span className="truncate">{file.name}</span>
                              <span className="shrink-0 font-normal text-muted">({formFileSize(file.size)})</span>
                            </a>
                          ))}
                        </span>
                      ) : !a.value.trim() ? (
                        <span className="text-subtle">—</span>
                      ) : isSignatureValue(a.value) ? (
                        <SignatureImage value={a.value} />
                      ) : (
                        a.value
                      )}
                    </dd>
                  </div>
                );
              })}
            </dl>
          ) : (
            <p className="px-4 py-3 text-sm text-muted">No answers were sent.</p>
          )}
        </section>
        <aside className="space-y-3">
          <section className="rounded-xl border border-line bg-surface p-4 shadow-xs">
            <h2 className="text-sm font-semibold text-ink">Where it came from</h2>
            <p className="mt-1 text-sm break-words text-muted">{source || "Direct (no campaign)"}</p>
            {row.meta.page ? <p className="mt-1 truncate text-xs text-muted" title={row.meta.page}>{row.meta.page}</p> : null}
            {Object.values(row.tracking).some(Boolean) ? (
              <div className="mt-3">
                <TrackingSnapshot tracking={row.tracking} />
              </div>
            ) : null}
          </section>
        </aside>
      </div>
    </>
  );
}
