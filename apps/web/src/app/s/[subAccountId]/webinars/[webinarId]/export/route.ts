import { listRegistrations, WATCH_BUCKETS, webinarWatchReport } from "@asr/core";
import { notFound } from "next/navigation";
import { asUser, requireModule } from "@/lib/session";

export const dynamic = "force-dynamic";

const cell = (v: unknown) => {
  const s = v instanceof Date ? v.toISOString() : v == null ? "" : String(v);
  // Quote everything; neutralise spreadsheet formulas.
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
};

const csvResponse = (rows: unknown[][], name: string) =>
  new Response(`\ufeff${rows.map((r) => r.map(cell).join(",")).join("\r\n")}`, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" } });

/**
 * Registrants as CSV (name, contact details, session, attendance, watch time, offer and handout
 * clicks), or with ?kind=watch the watch-time report (per attendee: minutes, % watched, pitch, joins).
 */
export async function GET(req: Request, { params }: { params: Promise<{ subAccountId: string; webinarId: string }> }) {
  const { subAccountId, webinarId } = await params;
  await requireModule(subAccountId, "webinars");
  if (!/^[0-9a-f-]{36}$/i.test(webinarId)) notFound();
  if (new URL(req.url).searchParams.get("kind") === "watch") {
    const report = await asUser((tx) => webinarWatchReport(tx, subAccountId, webinarId));
    if (!report) notFound();
    const group = Object.fromEntries(WATCH_BUCKETS.map((b) => [b.key, b.label]));
    const head = ["Name", "Email", "Session", "Watched (minutes)", "Watched (%)", "Furthest point (minutes)", "Reached pitch", "Left before pitch", "Joins", "Skips", "Watched replay", "Group", "Last seen"];
    const rows = report.attendees.map((r) => [r.name, r.email, r.sessionAt, Math.round(r.watchSeconds / 6) / 10, r.percent, Math.round(r.maxPositionSeconds / 60), r.reachedPitch ? "Yes" : "No", r.leftEarly ? "Yes" : "No", r.sessions, r.skips, r.replay ? "Yes" : "No", group[r.bucket], r.lastSeenAt]);
    return csvResponse([head, ...rows], "webinar-watch-time.csv");
  }
  const regs = await asUser((tx) => listRegistrations(tx, webinarId));
  const head = ["Name", "Email", "Phone", "Session", "Registered at", "Attended", "Watched (minutes)", "Furthest point (minutes)", "Clicked offer", "Downloaded handout", "Watched replay", "Time zone"];
  const rows = regs.map((r) => [r.name, r.email, r.phone, r.sessionAt, r.registeredAt, r.attendedAt ? "Yes" : "No", Math.round(r.watchSeconds / 60), Math.round(r.maxOffsetSeconds / 60), r.offerClickedAt ? "Yes" : "No", r.handoutClickedAt ? "Yes" : "No", r.replayAt ? "Yes" : "No", r.viewerTimezone]);
  return csvResponse([head, ...rows], "webinar-registrants.csv");
}
