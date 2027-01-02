import type { listAppointments } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { Video } from "lucide-react";
import { startZoomAction } from "@/app/zoom-actions";
import { AppointmentActions } from "./appointment-actions";
import { Badge } from "./ui";

type Row = Awaited<ReturnType<typeof listAppointments>>[number];
const TONE = { booked: "brand", pending_payment: "warning", completed: "success", no_show: "warning", cancelled: "neutral" } as const;
const LABEL = { booked: "Booked", pending_payment: "Awaiting payment", completed: "Completed", no_show: "No-show", cancelled: "Cancelled" } as const;

/** Appointments grouped by day (in each calendar's time zone). */
/** `viewerId`: the signed-in person; the Zoom "Start" button shows only on bookings they host. */
export function AppointmentList({ rows, subAccountId, showContact = true, viewerId, compact = false, answersOpen = false }: { rows: Row[]; subAccountId: string; showContact?: boolean; viewerId?: string; /** The contact page's card: one flat list, each with a date block. */ compact?: boolean; answersOpen?: boolean }) {
  if (compact) {
    return (
      <ul className="divide-y divide-line">
        {rows.map((a) => {
          const part = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { ...o, timeZone: a.timezone }).format(a.startsAt);
          const status = a.status as keyof typeof LABEL;
          return (
            <li key={a.id} className="flex items-start gap-3 px-4 py-2.5">
              <span className="flex w-11 shrink-0 flex-col items-center rounded-lg border border-line bg-surface-muted py-1 leading-none" aria-hidden>
                <span className="text-[10px] font-semibold tracking-wide text-danger uppercase">{part({ month: "short" })}</span>
                <span className="mt-0.5 text-base font-semibold text-ink tabular-nums">{part({ day: "numeric" })}</span>
              </span>
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium text-ink">{a.calendarName}</p>
                <p className="truncate text-xs text-muted">
                  {part({ weekday: "short", day: "numeric", month: "short", year: "numeric" })}, {part({ hour: "numeric", minute: "2-digit" })}
                  {a.assignedName ? ` · with ${a.assignedName}` : ""}
                </p>
                {a.notes ? <p className="truncate text-xs text-muted">{a.notes}</p> : null}
                {a.status === "cancelled" && a.cancelReason ? <p className="text-xs text-muted">Cancel reason: {a.cancelReason}</p> : null}
                <AppointmentAnswers answers={a.answers} open={answersOpen} />
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  <Badge tone={TONE[status] ?? "neutral"}>{LABEL[status] ?? a.status}</Badge>
                  {a.meetingProvider === "zoom" && viewerId && a.meetingHostUserId === viewerId && a.status === "booked" ? (
                    <form action={startZoomAction.bind(null, subAccountId, a.id)} target="_blank">
                      <button type="submit" className="inline-flex h-6 items-center gap-1 rounded-md bg-action px-2 text-xs font-semibold text-on-action hover:bg-action-hover">
                        <Video className="size-3.5" /> Start Zoom
                      </button>
                    </form>
                  ) : null}
                </div>
              </div>
              <AppointmentActions subAccountId={subAccountId} appointmentId={a.id} status={a.status} />
            </li>
          );
        })}
      </ul>
    );
  }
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
                    {a.status === "cancelled" && a.cancelReason ? <p className="text-xs text-muted">Cancel reason: {a.cancelReason}</p> : null}
                    <AppointmentAnswers answers={a.answers} />
                  </div>
                  {a.meetingProvider === "zoom" && viewerId && a.meetingHostUserId === viewerId && a.status === "booked" ? (
                    <form action={startZoomAction.bind(null, subAccountId, a.id)} target="_blank">
                      <button type="submit" className="inline-flex h-7 items-center gap-1 rounded-md bg-action px-2.5 text-xs font-semibold text-on-action hover:bg-action-hover">
                        <Video className="size-3.5" /> Start Zoom
                      </button>
                    </form>
                  ) : null}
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

function AppointmentAnswers({ answers, open }: { answers: Row["answers"]; open?: boolean }) {
  if (!answers.length) return null;
  return (
    <details open={open} className="mt-0.5 text-xs text-muted">
      <summary className="cursor-pointer select-none hover:text-ink">Answers ({answers.length})</summary>
      <dl className="mt-1 space-y-0.5">
        {answers.map((x) => (
          <div key={x.id}>
            <dt className="inline font-medium text-ink">{x.label}: </dt>
            <dd className="inline break-words whitespace-pre-wrap">{x.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}
