import { exportSubmissions, getForm, submissionsCsvRows, toCsv } from "@asr/core";
import { notFound } from "next/navigation";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";

/** docs/FORMS.md "Export submissions": every submission of the form as a CSV file (opens in Excel / Google Sheets). */
export async function GET(_: Request, { params }: { params: Promise<{ subAccountId: string; formId: string }> }) {
  const { subAccountId, formId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!/^[0-9a-f-]{36}$/i.test(formId)) notFound();
  const data = await asUser(async (tx) => {
    const form = await getForm(tx, subAccountId, formId);
    return form ? { form, rows: await exportSubmissions(tx, subAccountId, formId) } : null;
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
