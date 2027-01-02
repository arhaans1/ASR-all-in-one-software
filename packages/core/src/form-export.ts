/**
 * "Export CSV" on a form's submissions (docs/FORMS.md "Export submissions"; GHL's form submissions export): every
 * submission as a row, one column per question (by label, in the order they were asked), then whether it was
 * disqualified, the contact and the visitor's tracking. Read as the signed-in person (RLS).
 */
import { formSubmissions, type UserTx } from "@asr/db";
import { and, desc, eq } from "drizzle-orm";
import { submissionConditions, type SubmissionFilter } from "./form-submission-list";
import { AI_CHECK_LABELS } from "./form-schema";
import { answerText } from "./form-signature";
import { TRACKING_FIELDS } from "./tracking-fields";

/** The most rows one download holds (newest first). */
export const SUBMISSIONS_EXPORT_LIMIT = 10_000;

export type ExportedSubmission = {
  createdAt: Date;
  contactId: string | null;
  disqualified: boolean;
  /** "AI answer check" and the reasons given (null: the form didn't use it). */
  aiCheck?: string | null;
  aiReasons?: { label: string | null; reason: string }[];
  answers: { label: string; value: string }[];
  meta: Record<string, string>;
  tracking: Record<string, string>;
};

/** With a filter (the Submissions page's search, dates, Disqualified), only the responses it shows. */
export async function exportSubmissions(tx: UserTx, subAccountId: string, formId: string, filter?: SubmissionFilter, timeZone?: string | null): Promise<ExportedSubmission[]> {
  if (!/^[0-9a-f-]{36}$/i.test(formId)) return [];
  return tx
    .select({
      createdAt: formSubmissions.createdAt,
      contactId: formSubmissions.contactId,
      disqualified: formSubmissions.disqualified,
      aiCheck: formSubmissions.aiCheck,
      aiReasons: formSubmissions.aiReasons,
      answers: formSubmissions.answers,
      meta: formSubmissions.meta,
      tracking: formSubmissions.tracking,
    })
    .from(formSubmissions)
    .where(filter ? submissionConditions(subAccountId, formId, filter, timeZone) : and(eq(formSubmissions.subAccountId, subAccountId), eq(formSubmissions.formId, formId)))
    .orderBy(desc(formSubmissions.createdAt))
    .limit(SUBMISSIONS_EXPORT_LIMIT);
}

/**
 * The CSV's rows (header first). Questions are the union of every submission's labels, in the order the oldest
 * submissions asked them (a question added later goes after the earlier ones); tracking columns only appear when
 * some submission has them. Signatures read "Signed (drawn signature)". Times are in the account's time zone.
 */
export function submissionsCsvRows(rows: ExportedSubmission[], timeZone: string, contactUrl: (id: string) => string): string[][] {
  const labels: string[] = [];
  for (const r of [...rows].reverse()) for (const a of Array.isArray(r.answers) ? r.answers : []) if (a?.label && !labels.includes(a.label)) labels.push(a.label);
  const tracking = TRACKING_FIELDS.filter((f) => rows.some((r) => r.tracking?.[f.key]));
  const ai = rows.some((r) => r.aiCheck);
  const page = rows.some((r) => r.meta?.page);
  const when = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const stamp = (d: Date) => {
    const p = Object.fromEntries(when.formatToParts(d).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
  };
  const header = ["Submitted", ...labels, "Disqualified", ...(ai ? ["AI check", "AI check reasons"] : []), ...(page ? ["Page"] : []), ...tracking.map((f) => f.label), "Contact"];
  const body = rows.map((r) => {
    const answers = new Map((Array.isArray(r.answers) ? r.answers : []).map((a) => [a.label, a.value]));
    return [
      stamp(r.createdAt),
      ...labels.map((l) => answerText(String(answers.get(l) ?? ""))),
      r.disqualified ? "Yes" : "",
      ...(ai ? [r.aiCheck ? (AI_CHECK_LABELS[r.aiCheck] ?? r.aiCheck) : "", (r.aiReasons ?? []).map((x) => (x.label ? `${x.label}: ${x.reason}` : x.reason)).join("; ")] : []),
      ...(page ? [r.meta?.page ?? ""] : []),
      ...tracking.map((f) => r.tracking?.[f.key] ?? ""),
      r.contactId ? contactUrl(r.contactId) : "",
    ];
  });
  return [header, ...body];
}
