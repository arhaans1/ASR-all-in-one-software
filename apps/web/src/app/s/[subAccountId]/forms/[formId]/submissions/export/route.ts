import { cleanSubmissionFilter, exportSubmissions, getForm, submissionsCsvRows, toCsv } from "@asr/core";
import { notFound } from "next/navigation";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/**
 * docs/FORMS.md "Export submissions": every submission of the form as a CSV file (opens in Excel / Google Sheets); with
 * the Submissions page's search, dates or Disqualified in the address, only the ones it shows.
 */
export async function GET(request: Request, { params }: { params: Promise<{ subAccountId: string; formId: string }> }) {
  const { subAccountId, formId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!/^[0-9a-f-]{36}$/i.test(formId)) notFound();
  const sp = new URL(request.url).searchParams;
  const filter = cleanSubmissionFilter({ q: sp.get("q"), range: sp.get("range"), from: sp.get("from"), to: sp.get("to"), disqualified: sp.get("dq"), aiRejected: sp.get("ai") });
  const filtered = !!(filter.q || filter.range || filter.from || filter.to || filter.disqualified || filter.aiRejected);
  const data = await asUser(async (tx) => {
    const form = await getForm(tx, subAccountId, formId);
    return form ? { form, rows: await exportSubmissions(tx, subAccountId, formId, filtered ? filter : undefined, ctx.subAccount.timezone) } : null;
  });
  if (!data) notFound();

  const timeZone = ctx.subAccount.timezone || "Asia/Kolkata";
  const origin = (await requestOrigin()).replace(/\/+$/, "");
  const rows = submissionsCsvRows(data.rows, timeZone, (id) => `${origin}/s/${subAccountId}/contacts/${id}`);
  const slug = data.form.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "form";
  const date = new Intl.DateTimeFormat("en-CA", { timeZone }).format(new Date());
  // Byte-order mark so Excel reads Indian names and ₹ correctly.
  return new Response(`﻿${toCsv(rows)}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-submissions-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
