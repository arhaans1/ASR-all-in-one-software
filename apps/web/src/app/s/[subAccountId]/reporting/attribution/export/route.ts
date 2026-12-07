import { attributionGroup, attributionModel, attributionReport, attributionTable, reportDays } from "@asr/core";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Quote everything; neutralise spreadsheet formulas (labels come from visitors' links).
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/** The attribution report as CSV, for the same range, model and grouping as the page. */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  await requireModule(subAccountId, "reporting");
  const q = new URL(req.url).searchParams;
  const days = reportDays(q.get("days"));
  const model = attributionModel(q.get("model"));
  const group = attributionGroup(q.get("by"));
  const report = await asUser((tx) => attributionReport(tx, subAccountId, days, { model, group }));
  const body = `﻿${attributionTable(report).map((r) => r.map(cell).join(",")).join("\r\n")}`;
  return new Response(body, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="attribution-${model}-${group}-${days}d.csv"`, "cache-control": "no-store" },
  });
}
