import { isPlatformOwner, parseRevenueRange, platformInvoicesCsvRows, toCsv } from "@asr/core";
import { notFound } from "next/navigation";
import { asUser, requireSuperAdmin } from "@/lib/session";

export const dynamic = "force-dynamic";

/** ASR's invoices to agencies in the chosen range as CSV (platform owner only). */
export async function GET(req: Request) {
  await requireSuperAdmin();
  const q = new URL(req.url).searchParams;
  const range = parseRevenueRange({ range: q.get("range") ?? undefined, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined });
  const rows = await asUser(async (tx) => ((await isPlatformOwner(tx)) ? platformInvoicesCsvRows(tx, range) : null));
  if (!rows) notFound();
  return new Response(`﻿${toCsv(rows)}`, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="asr-invoices-${range.fromDay}-to-${range.toDay}.csv"`, "cache-control": "no-store" },
  });
}
