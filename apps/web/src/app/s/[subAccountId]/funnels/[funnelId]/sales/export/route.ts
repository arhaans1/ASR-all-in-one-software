import { funnelSales, funnelSalesCsv, dateRangeSlug } from "@asr/core";
import { reportDates } from "@/lib/report-dates";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** The funnel's orders as CSV (docs/FUNNELS.md "Sales"), read with the viewer's own permissions (RLS: Payments). */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string; funnelId: string }> }) {
  const { subAccountId, funnelId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!/^[0-9a-f-]{36}$/i.test(funnelId)) return new Response("Not found", { status: 404 });
  const dates = await reportDates(subAccountId, Object.fromEntries(new URL(req.url).searchParams));
  const sales = await asUser((tx) => funnelSales(tx, subAccountId, funnelId, dates, 1000));
  const csv = funnelSalesCsv(sales, ctx.subAccount.timezone || "Asia/Kolkata");
  return new Response(`﻿${csv}`, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="funnel-sales-${dateRangeSlug(dates)}.csv"`, "cache-control": "no-store" },
  });
}
