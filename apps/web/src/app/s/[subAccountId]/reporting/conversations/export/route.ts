import { conversationGroup, conversationReport, conversationTable, dateRangeSlug } from "@asr/core";
import { reportDates } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Quote everything; neutralise spreadsheet formulas (team members' names are typed by people).
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/** The conversation report as CSV, for the same range and grouping as the page. */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  await requireModule(subAccountId, "reporting");
  const q = new URL(req.url).searchParams;
  const dates = await reportDates(subAccountId, Object.fromEntries(q));
  const group = conversationGroup(q.get("by"));
  const report = await asUser((tx) => conversationReport(tx, subAccountId, dates, { group }));
  const body = `﻿${conversationTable(report).map((r) => r.map(cell).join(",")).join("\r\n")}`;
  return new Response(body, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="conversations-${group}-${dateRangeSlug(dates)}.csv"`, "cache-control": "no-store" },
  });
}
