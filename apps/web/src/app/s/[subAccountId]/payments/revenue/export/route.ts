import { parseRevenueRange, revenueOrdersCsvRows, toCsv } from "@asr/core";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Paid orders in the chosen range as CSV (India time), read with the viewer's own permissions. */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  await requireModule(subAccountId, "payments");
  const q = new URL(req.url).searchParams;
  const range = parseRevenueRange({ range: q.get("range") ?? undefined, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined });
  const rows = await asUser((tx) => revenueOrdersCsvRows(tx, subAccountId, range));
  return new Response(`﻿${toCsv(rows)}`, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="revenue-${range.fromDay}-to-${range.toDay}.csv"`, "cache-control": "no-store" },
  });
}
