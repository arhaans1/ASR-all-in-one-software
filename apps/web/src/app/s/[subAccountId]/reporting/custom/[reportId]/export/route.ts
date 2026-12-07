import { customReportTable, getCustomReport, runCustomReport } from "@asr/core";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Quote everything; neutralise spreadsheet formulas (labels such as tags and sources are typed by people).
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/** A saved custom report as CSV, counted now as the viewer (RLS). */
export async function GET(_req: Request, { params }: { params: Promise<{ subAccountId: string; reportId: string }> }) {
  const { subAccountId, reportId } = await params;
  await requireModule(subAccountId, "reporting");
  const report = await asUser((tx) => getCustomReport(tx, subAccountId, reportId));
  if (!report) return new Response("Not found", { status: 404 });
  const result = await asUser((tx) => runCustomReport(tx, subAccountId, report.definition));
  const body = `﻿${customReportTable(result).map((r) => r.map(cell).join(",")).join("\r\n")}`;
  const file = report.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "report";
  return new Response(body, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${file}.csv"`, "cache-control": "no-store" },
  });
}
