import { listRegistrations } from "@asr/core";
import { notFound } from "next/navigation";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v instanceof Date ? v.toISOString() : v == null ? "" : String(v);
  // Quote everything; neutralise spreadsheet formulas.
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

/** Registrants as CSV (name, contact details, session, attendance, watch time, offer and handout clicks). */
export async function GET(_req: Request, { params }: { params: Promise<{ subAccountId: string; webinarId: string }> }) {
  const { subAccountId, webinarId } = await params;
  await requireModule(subAccountId, "webinars");
  if (!/^[0-9a-f-]{36}$/i.test(webinarId)) notFound();
  const regs = await asUser((tx) => listRegistrations(tx, webinarId));
  const head = ["Name", "Email", "Phone", "Session", "Registered at", "Attended", "Watched (minutes)", "Furthest point (minutes)", "Clicked offer", "Downloaded handout", "Watched replay", "Time zone"];
  const rows = regs.map((r) => [r.name, r.email, r.phone, r.sessionAt, r.registeredAt, r.attendedAt ? "Yes" : "No", Math.round(r.watchSeconds / 60), Math.round(r.maxOffsetSeconds / 60), r.offerClickedAt ? "Yes" : "No", r.handoutClickedAt ? "Yes" : "No", r.replayAt ? "Yes" : "No", r.viewerTimezone]);
  const csv = [head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  return new Response(`﻿${csv}`, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="webinar-registrants.csv"`, "cache-control": "no-store" } });
}
