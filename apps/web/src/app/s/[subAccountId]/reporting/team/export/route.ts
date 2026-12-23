import { dateRangeSlug, teamReport, teamTable } from "@asr/core";
import { reportDates } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v == null ? "" : String(v);
  // Quote everything; neutralise spreadsheet formulas (team members' names are typed by people).
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/** The team report as CSV, for the same range as the page. */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "reporting");
  const dates = await reportDates(subAccountId, Object.fromEntries(new URL(req.url).searchParams));
  const report = await asUser((tx) => teamReport(tx, { agencyId: ctx.agency.id, subAccountId }, dates));
  const body = `﻿${teamTable(report).map((r) => r.map(cell).join(",")).join("\r\n")}`;
  return new Response(body, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="team-${dateRangeSlug(dates)}.csv"`, "cache-control": "no-store" },
  });
}
