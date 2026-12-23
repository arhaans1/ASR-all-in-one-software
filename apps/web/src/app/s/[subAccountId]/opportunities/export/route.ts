import { canExportDeals, dateRangeValue, dealTable, exportOpportunities, listCustomFields, resolveDateFilter, toCsv, type DealStatus } from "@asr/core";
import type { NextRequest } from "next/server";
import { asUser, requireModule } from "@/lib/session";

const STATUSES = new Set<DealStatus>(["open", "won", "lost", "abandoned"]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Downloads deals as a CSV file (opens in Excel / Google Sheets): ?pipeline= one pipeline (else all), ?status= one status
 * (else all), ?range= (or from and to) when they were added. Needs "Export contacts", since each row carries the contact's email and phone.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "opportunities");
  const sp = request.nextUrl.searchParams;
  const pipelineId = UUID.test(sp.get("pipeline") ?? "") ? sp.get("pipeline") : null;
  const statusParam = sp.get("status") as DealStatus | null;
  const status = statusParam && STATUSES.has(statusParam) ? statusParam : null;
  const added = dateRangeValue(resolveDateFilter(Object.fromEntries(sp), { tz: "Asia/Kolkata" }));

  const data = await asUser(async (tx) => {
    if (!(await canExportDeals(tx, subAccountId))) return null;
    return {
      rows: await exportOpportunities(tx, subAccountId, { pipelineId, status, added }),
      fields: await listCustomFields(tx, subAccountId, "opportunity"),
    };
  });
  if (!data) return new Response("You don't have permission to export contacts and deals.", { status: 403 });

  const tz = ctx.subAccount.timezone || "Asia/Kolkata";
  const slug = ctx.subAccount.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "account";
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  // Byte-order mark so Excel reads Indian names and ₹ correctly.
  return new Response(`﻿${toCsv(dealTable(data.rows, data.fields, tz))}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-deals-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
