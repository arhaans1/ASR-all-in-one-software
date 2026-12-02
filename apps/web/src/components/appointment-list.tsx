import type { listAppointments } from "@asr/core";
import Link from "next/link";
import { AppointmentActions } from "./appointment-actions";
import { Badge } from "./ui";

type Row = Awaited<ReturnType<typeof listAppointments>>[number];
const TONE = { booked: "brand", completed: "success", no_show: "warning", cancelled: "neutral" } as const;
const LABEL = { booked: "Booked", completed: "Completed", no_show: "No-show", cancelled: "Cancelled" } as const;

/** Appointments grouped by day (in each calendar's time zone). */
export function AppointmentList({ rows, subAccountId, showContact = true }: { rows: Row[]; subAccountId: string; showContact?: boolean }) {
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const day = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: r.timezone }).format(r.startsAt);
    groups.set(day, [...(groups.get(day) ?? []), r]);
  }
  return (
    <div className="space-y-5">
      {[...groups.entries()].map(([day, list]) => (
        <div key={day}>
          <p className="mb-2 text-xs font-semibold tracking-wide text-muted uppercase">{day}</p>
          <ul className="divide-y divide-line rounded-xl border border-line bg-surface">
            {list.map((a) => {
              const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: a.timezone }).format(a.startsAt);
              const status = a.status as keyof typeof LABEL;
              return (
                <li key={a.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                  <span className="w-20 shrink-0 text-sm font-semibold text-ink tabular-nums">{time}</span>
                  <div className="min-w-0 flex-1">
                    {showContact ? (
                      a.contactId ? (
                        <Link href={`/s/${subAccountId}/contacts/${a.contactId}`} className="text-sm font-medium text-ink hover:underline">
                          {a.contactName ?? a.contactEmail ?? a.contactPhone ?? "Contact"}
                        </Link>
                      ) : (
                        <span className="text-sm text-muted">No contact</span>
                      )
                    ) : null}
                    <p className="truncate text-xs text-muted">
                      {a.calendarName}
                      {a.assignedName ? ` · with ${a.assignedName}` : ""}
                      {a.notes ? ` · ${a.notes}` : ""}
                    </p>
                  </div>
                  <Badge tone={TONE[status] ?? "neutral"}>{LABEL[status] ?? a.status}</Badge>
                  <AppointmentActions subAccountId={subAccountId} appointmentId={a.id} status={a.status} />
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
