import { reportDays, teamReport, teamTable } from "@asr/core";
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
  const days = reportDays(new URL(req.url).searchParams.get("days"));
  const report = await asUser((tx) => teamReport(tx, { agencyId: ctx.agency.id, subAccountId }, days));
  const body = `﻿${teamTable(report).map((r) => r.map(cell).join(",")).join("\r\n")}`;
  return new Response(body, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="team-${days}d.csv"`, "cache-control": "no-store" },
  });
}
