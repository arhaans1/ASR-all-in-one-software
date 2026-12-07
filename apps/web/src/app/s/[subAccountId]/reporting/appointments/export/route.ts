import { appointmentDate, appointmentGroup, appointmentReport, appointmentTable, reportDays } from "@asr/core";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Quote everything; neutralise spreadsheet formulas (calendar and team names are typed by people).
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/** The appointment report as CSV, for the same range, date and grouping as the page. */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  await requireModule(subAccountId, "reporting");
  const q = new URL(req.url).searchParams;
  const days = reportDays(q.get("days"));
  const date = appointmentDate(q.get("date"));
  const group = appointmentGroup(q.get("by"));
  const report = await asUser((tx) => appointmentReport(tx, subAccountId, days, { date, group }));
  const body = `﻿${appointmentTable(report).map((r) => r.map(cell).join(",")).join("\r\n")}`;
  return new Response(body, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="appointments-${date}-${group}-${days}d.csv"`, "cache-control": "no-store" },
  });
}
