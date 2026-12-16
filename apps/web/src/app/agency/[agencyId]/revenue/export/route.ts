import { canSeeAgencySection, parseRevenueRange, revenueOrdersCsvRows, saasScope, toCsv } from "@asr/core";
import { asUser, requireAgency } from "@/lib/session";

export const dynamic = "force-dynamic";

/** The agency's client-plan sales in the chosen range as CSV (India time), read with the viewer's own permissions. */
export async function GET(req: Request, { params }: { params: Promise<{ agencyId: string }> }) {
  const { agencyId } = await params;
  const access = await requireAgency(agencyId);
  if (!canSeeAgencySection(access, "revenue")) return new Response("You don't have access to this part of the agency.", { status: 403 });
  const q = new URL(req.url).searchParams;
  const range = parseRevenueRange({ range: q.get("range") ?? undefined, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined });
  const rows = await asUser((tx) => revenueOrdersCsvRows(tx, saasScope(agencyId), range));
  return new Response(`﻿${toCsv(rows)}`, {
    headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="saas-income-${range.fromDay}-to-${range.toDay}.csv"`, "cache-control": "no-store" },
  });
}
