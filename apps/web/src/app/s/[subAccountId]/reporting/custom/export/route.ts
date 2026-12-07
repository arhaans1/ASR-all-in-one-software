import { customReportSourcesFor, customReportTable, parseCustomReport, runCustomReport } from "@asr/core";
import { notFound } from "next/navigation";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Quote everything; neutralise spreadsheet formulas (sources, tags, product and form names are typed by people).
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/** The custom report as CSV, for the same choices as the page (docs/REPORTING.md "Custom reports"). */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "reporting");
  const input = parseCustomReport(Object.fromEntries(new URL(req.url).searchParams));
  if (!customReportSourcesFor(ctx).includes(input.source)) notFound();
  const report = await asUser((tx) => runCustomReport(tx, subAccountId, input));
  const body = `﻿${customReportTable(report).map((r) => r.map(cell).join(",")).join("\r\n")}`;
  const name = `${report.input.source}-${report.measure}-by-${report.input.by}-${report.input.days}d.csv`;
  return new Response(body, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" },
  });
}
