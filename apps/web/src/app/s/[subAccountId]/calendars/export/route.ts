import { appointmentsCsvRows, listRangeBounds, parseListParams, searchAppointments, toCsv, type AppointmentSearchRow } from "@asr/core";
import type { NextRequest } from "next/server";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

const MAX_ROWS = 20_000;
const BATCH = 2_000;

/** The appointment list with its filters (?range=, ?cal=, ?user=, ?status=, ?q=, ?sort=) as CSV, read with the viewer's own permissions. */
export async function GET(request: NextRequest, { params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "calendars");
  const tz = ctx.subAccount.timezone;
  const p = parseListParams(Object.fromEntries(request.nextUrl.searchParams));
  const rows = await asUser(async (tx) => {
    const all: AppointmentSearchRow[] = [];
    while (all.length < MAX_ROWS) {
      const { rows: batch } = await searchAppointments(tx, subAccountId, { ...listRangeBounds(p, tz), calendarIds: p.calendarIds, user: p.user, statuses: p.statuses, q: p.q, sort: p.sort, dir: p.dir, limit: BATCH, offset: all.length });
      all.push(...batch);
      if (batch.length < BATCH) break;
    }
    return all;
  });
  const slug = ctx.subAccount.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "appointments";
  const date = new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
  // Byte-order mark so Excel reads Indian names correctly.
  return new Response(`﻿${toCsv(appointmentsCsvRows(rows, tz))}`, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${slug}-appointments-${date}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
