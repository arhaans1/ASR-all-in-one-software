// A form's Submissions page and MCP: search, a date range, Disqualified only, pages, and deleting responses
// (docs/FORMS.md "Find and delete submissions"; GoHighLevel's submissions search, date filter and delete). Reads and
// deletes go as the person (RLS): everyone with Pages, funnels and forms reads them; only the account's admins
// (app.can_manage_sub_account, the form_submissions_delete policy) can delete. Deleting a response keeps its contact;
// its files go with the jobs tick's clean-up of files no response lists (form-files.ts).
import { formSubmissions, type UserTx } from "@asr/db";
import { and, count, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { datePreset, resolveDateFilter } from "./date-range";
import { UserFacingError } from "./errors";

export const SUBMISSIONS_PAGE_SIZE = 50;
export const MAX_DELETE_SUBMISSIONS = 500;

export type SubmissionFilter = {
  /** Words in any answer (name, email, a question's answer); digits also match phone numbers however they're written. */
  q?: string | null;
  /** A preset such as "this_week" or "30d" (date-range.ts), instead of from / to. */
  range?: string | null;
  /** YYYY-MM-DD, in the account's time zone, inclusive. */
  from?: string | null;
  to?: string | null;
  /** Only responses an answer disqualified. */
  disqualified?: boolean | null;
  /** Only responses the AI answer check turned down. */
  aiRejected?: boolean | null;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A time zone Postgres and the browser both know, else India's. */
function zone(tz: string | null | undefined): string {
  try {
    if (tz) {
      new Intl.DateTimeFormat("en", { timeZone: tz });
      return tz;
    }
  } catch {
    // fall through
  }
  return "Asia/Kolkata";
}

/** The filter as the page's address keeps it: blank and invalid parts dropped, the search trimmed and cut at 100. */
export function cleanSubmissionFilter(f: { q?: unknown; range?: unknown; from?: unknown; to?: unknown; disqualified?: unknown; aiRejected?: unknown }): SubmissionFilter {
  const q = typeof f.q === "string" ? f.q.trim().slice(0, 100) : "";
  const date = (v: unknown) => (typeof v === "string" && DATE.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) ? v : null);
  const preset = datePreset(f.range);
  let from = preset ? null : date(f.from);
  let to = preset ? null : date(f.to);
  if (from && to && from > to) [from, to] = [to, from];
  const dq = f.disqualified === true || f.disqualified === "1" || f.disqualified === "true";
  return { q: q || null, ...(preset && preset !== "all" ? { range: preset } : {}), from, to, disqualified: dq || null, ...(f.aiRejected === true || f.aiRejected === "1" || f.aiRejected === "true" ? { aiRejected: true } : {}) };
}

const like = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** The WHERE for one form's responses matching a filter (also the CSV export's). */
export function submissionConditions(subAccountId: string, formId: string, f: SubmissionFilter, timeZone: string | null | undefined): SQL {
  const parts: SQL[] = [eq(formSubmissions.subAccountId, subAccountId), eq(formSubmissions.formId, formId)];
  const tz = zone(timeZone);
  const dates = f.range ? resolveDateFilter(f, { tz }) : f;
  if (dates.from) parts.push(sql`${formSubmissions.createdAt} >= (${dates.from}::date)::timestamp at time zone ${tz}`);
  if (dates.to) parts.push(sql`${formSubmissions.createdAt} < ((${dates.to}::date + 1)::timestamp at time zone ${tz})`);
  if (f.disqualified) parts.push(eq(formSubmissions.disqualified, true));
  if (f.aiRejected) parts.push(eq(formSubmissions.aiCheck, "rejected"));
  if (f.q) {
    const digits = f.q.replace(/\D/g, "");
    const text = sql`exists (select 1 from jsonb_array_elements(${formSubmissions.answers}) a where a->>'value' ilike ${like(f.q)} or a->'file'->>'name' ilike ${like(f.q)})`;
    // "98450 12345" finds "+919845012345": the answer's digits contain the search's (only for 5 digits or more).
    const phone = digits.length >= 5 ? sql` or exists (select 1 from jsonb_array_elements(${formSubmissions.answers}) a where regexp_replace(coalesce(a->>'value', ''), '\\D', '', 'g') like ${like(digits)})` : sql``;
    parts.push(sql`(${text}${phone})`);
  }
  return and(...parts)!;
}

/** One page of a form's responses, newest first, with how many match in all (RLS: the person's own read). */
export async function findSubmissions(
  tx: UserTx,
  subAccountId: string,
  formId: string,
  filter: SubmissionFilter,
  opts: { limit?: number; offset?: number; timeZone?: string | null } = {},
) {
  if (!UUID.test(subAccountId) || !UUID.test(formId)) return { rows: [], total: 0 };
  const where = submissionConditions(subAccountId, formId, filter, opts.timeZone);
  const limit = Math.max(1, Math.min(opts.limit ?? SUBMISSIONS_PAGE_SIZE, 500));
  const offset = Math.max(0, Math.min(opts.offset ?? 0, 1_000_000));
  const rows = await tx.select().from(formSubmissions).where(where).orderBy(desc(formSubmissions.createdAt), desc(formSubmissions.id)).limit(limit).offset(offset);
  const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(formSubmissions).where(where);
  return { rows, total: Number(n) };
}

/**
 * Deletes responses of one form by id, as the person: only the account's admins may (RLS). Returns how many went.
 * Ids that aren't this form's are left alone. Their contacts stay; their files are cleaned up by the jobs tick.
 */
export async function deleteSubmissions(tx: UserTx, subAccountId: string, formId: string, ids: string[]): Promise<number> {
  const unique = [...new Set(ids)].filter((id) => UUID.test(id));
  if (!unique.length) throw new UserFacingError("Choose the responses to delete.");
  if (unique.length > MAX_DELETE_SUBMISSIONS) throw new UserFacingError(`Delete at most ${MAX_DELETE_SUBMISSIONS} responses at a time.`);
  if (!UUID.test(subAccountId) || !UUID.test(formId)) throw new UserFacingError("No form with that id.");
  const where = and(eq(formSubmissions.subAccountId, subAccountId), eq(formSubmissions.formId, formId), inArray(formSubmissions.id, unique))!;
  const gone = await tx.delete(formSubmissions).where(where).returning({ id: formSubmissions.id });
  if (gone.length) return gone.length;
  // Nothing went: either they're already gone, or the person can read them but not delete (not an admin).
  const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(formSubmissions).where(where);
  if (Number(n) > 0) throw new UserFacingError("Only the account's admins can delete responses.");
  throw new UserFacingError("Those responses are already gone.");
}
