import { funnelSales, funnelSalesCsv, reportDays } from "@asr/core";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

/** The funnel's orders as CSV (docs/FUNNELS.md "Sales"), read with the viewer's own permissions (RLS: Payments). */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string; funnelId: string }> }) {
  const { subAccountId, funnelId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  if (!/^[0-9a-f-]{36}$/i.test(funnelId)) return new Response("Not found", { status: 404 });
  const days = reportDays(new URL(req.url).searchParams.get("days"));
  const sales = await asUser((tx) => funnelSales(tx, subAccountId, funnelId, days, 1000));
  const csv = funnelSalesCsv(sales, ctx.subAccount.timezone || "Asia/Kolkata");
  return new Response(`﻿${csv}`, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="funnel-sales-${days}d.csv"`, "cache-control": "no-store" },
  });
}
