"use client";

import type { AppointmentSearchRow } from "@asr/core";
import { APPOINTMENT_STATUS_LABELS, type AnyAppointmentStatus } from "@asr/core/appointment-view";
import { ExternalLink, Video } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState, useTransition } from "react";
import { toast } from "sonner";
import { startZoomAction } from "@/app/zoom-actions";
import { Badge, Button, Input, Label, Select, Textarea } from "@/components/ui";
import { Sheet } from "@/components/ui/overlay";
import { appointmentHostOptionsAction, reassignAppointmentAction, rescheduleAppointmentAction, setAppointmentStatusAction } from "./actions";

export const STATUS_TONE = { booked: "brand", pending_payment: "warning", completed: "success", no_show: "warning", cancelled: "neutral" } as const;

export function StatusBadge({ status }: { status: string }) {
  const s = status as AnyAppointmentStatus;
  return <Badge tone={STATUS_TONE[s] ?? "neutral"}>{APPOINTMENT_STATUS_LABELS[s] ?? status}</Badge>;
}

const STATUS_ACTIONS = [
  { status: "completed", label: "Mark completed" },
  { status: "no_show", label: "Mark no-show" },
  { status: "cancelled", label: "Cancel appointment" },
  { status: "booked", label: "Mark booked again" },
] as const;

const partsIn = (d: Date, tz: string) => {
  const p = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  const g = (t: string) => p.find((x) => x.type === t)?.value ?? "";
  return { date: `${g("year")}-${g("month")}-${g("day")}`, time: `${g("hour")}:${g("minute")}` };
};

/**
 * An appointment's details in a side panel, with reschedule and status changes. Times show in the client
 * account's time zone (`tz`). `onClose` runs when the panel closes.
 */
export function AppointmentSheet({ appt, subAccountId, tz, viewerId, onClose }: { appt: AppointmentSearchRow | null; subAccountId: string; tz: string; viewerId: string; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [moving, setMoving] = useState<{ date: string; time: string } | null>(null);
  const [cancelling, setCancelling] = useState<string | null>(null);
  /** Changing who a round robin booking is with: the calendar's team, and the person picked. */
  const [rehost, setRehost] = useState<{ options: { userId: string; name: string }[]; picked: string } | null>(null);
  if (!appt) return null;

  const when = new Intl.DateTimeFormat("en-IN", { timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric" }).format(appt.startsAt);
  const time = (d: Date) => new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
  const created = new Intl.DateTimeFormat("en-IN", { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(appt.createdAt);
  const who = appt.contactName ?? appt.contactEmail ?? appt.contactPhone ?? "No contact";

  const setStatus = (status: (typeof STATUS_ACTIONS)[number]["status"], reason?: string) =>
    start(async () => {
      const res = await setAppointmentStatusAction(subAccountId, appt.id, status, reason);
      if (res.ok) {
        toast.success("Appointment updated.");
        router.refresh();
        onClose();
      } else toast.error(res.error);
    });
  const reschedule = () =>
    start(async () => {
      if (!moving) return;
      const res = await rescheduleAppointmentAction(subAccountId, appt.id, moving.date, moving.time);
      if (res.ok) {
        toast.success("Appointment moved.");
        setMoving(null);
        router.refresh();
        onClose();
      } else toast.error(res.error);
    });

  const openRehost = () =>
    start(async () => {
      const res = await appointmentHostOptionsAction(subAccountId, appt.calendarId);
      if (!res.ok) return void toast.error(res.error);
      const options = res.data.filter((o) => o.userId !== appt.assignedUserId);
      if (!options.length) return void toast.error("No one else is on this calendar's team.");
      setRehost({ options, picked: options[0]!.userId });
    });
  const changeHost = () =>
    start(async () => {
      if (!rehost) return;
      const res = await reassignAppointmentAction(subAccountId, appt.id, rehost.picked);
      if (!res.ok) return void toast.error(res.error);
      toast.success(res.data.linkChanged ? "Changed. The meeting link changed too: send them the new one." : "Changed who it's with.");
      setRehost(null);
      router.refresh();
      onClose();
    });

  const actions = STATUS_ACTIONS.filter((a) => a.status !== appt.status && (appt.status !== "pending_payment" || a.status === "booked" || a.status === "cancelled"));
  const row = (label: string, value: ReactNode) =>
    value ? (
      <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-2 py-1.5 text-sm">
        <dt className="text-muted">{label}</dt>
        <dd className="min-w-0 break-words text-ink">{value}</dd>
      </div>
    ) : null;

  return (
    <Sheet
      open
      onOpenChange={(o) => {
        if (!o) {
          setMoving(null);
          setRehost(null);
          setCancelling(null);
          onClose();
        }
      }}
      title={who}
      description={`${appt.calendarName} · ${when}`}
    >
      <div className="space-y-5">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge status={appt.status} />
          <span className="text-sm font-medium text-ink tabular-nums">
            {time(appt.startsAt)} – {time(appt.endsAt)}
          </span>
        </div>

        <dl className="divide-y divide-line">
          {row("Contact", appt.contactId ? <Link href={`/s/${subAccountId}/contacts/${appt.contactId}`} className="text-brand hover:underline">{who}</Link> : "No contact")}
          {row("Email", appt.contactEmail)}
          {row("Phone", appt.contactPhone)}
          {row("Calendar", appt.calendarName)}
          {row("Assigned to", appt.assignedName ?? (appt.assignedUserId ? "Team member" : "No one"))}
          {row(
            "Meeting link",
            appt.meetingUrl ? (
              <a href={appt.meetingUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand hover:underline">
                Join meeting <ExternalLink className="size-3.5" />
              </a>
            ) : null,
          )}
          {row("Location", appt.location)}
          {row("Notes", appt.notes ? <span className="whitespace-pre-wrap">{appt.notes}</span> : null)}
          {appt.status === "cancelled" ? row("Cancel reason", appt.cancelReason ? <span className="whitespace-pre-wrap">{appt.cancelReason}</span> : null) : null}
          {appt.answers.map((a) => (
            <div key={a.id}>{row(a.label, <span className="whitespace-pre-wrap">{a.value}</span>)}</div>
          ))}
          {row("Booked via", appt.source === "booking page" ? "Booking page" : appt.source === "team" ? "Team" : appt.source)}
          {row("Created", created)}
          {row("Time zone", tz)}
        </dl>

        {appt.meetingProvider === "zoom" && appt.meetingHostUserId === viewerId && appt.status === "booked" ? (
          <form action={startZoomAction.bind(null, subAccountId, appt.id)} target="_blank">
            <Button type="submit" size="sm">
              <Video /> Start Zoom
            </Button>
          </form>
        ) : null}

        {appt.status === "booked" ? (
          <div className="rounded-xl border border-line p-3">
            {moving ? (
              <div className="space-y-3">
                <p className="text-sm font-medium text-ink">Move to</p>
                <div className="flex flex-wrap gap-2">
                  <Input type="date" aria-label="New date" value={moving.date} onChange={(e) => setMoving({ ...moving, date: e.target.value })} className="w-auto" />
                  <Input type="time" aria-label="New time" step={300} value={moving.time} onChange={(e) => setMoving({ ...moving, time: e.target.value })} className="w-auto" />
                </div>
                <p className="text-xs text-muted">Same length, in {tz}. Reminders are sent again for the new time; a connected Google / Outlook calendar is updated.</p>
                <div className="flex gap-2">
                  <Button size="sm" onClick={reschedule} disabled={pending || !moving.date || !moving.time}>
                    Move appointment
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setMoving(null)} disabled={pending}>
                    Back
                  </Button>
                </div>
              </div>
            ) : rehost ? (
              <div className="space-y-3">
                <div>
                  <Label htmlFor="appt-rehost">With</Label>
                  <Select id="appt-rehost" value={rehost.picked} onChange={(e) => setRehost({ ...rehost, picked: e.target.value })}>
                    {rehost.options.map((o) => (
                      <option key={o.userId} value={o.userId}>
                        {o.name}
                      </option>
                    ))}
                  </Select>
                </div>
                <p className="text-xs text-muted">Same time. Their Google / Outlook calendar and Zoom get the booking; a meeting link made for {appt.assignedName ?? "the previous person"} is made again.</p>
                <div className="flex gap-2">
                  <Button size="sm" onClick={changeHost} disabled={pending}>
                    Change
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setRehost(null)} disabled={pending}>
                    Back
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="secondary" onClick={() => setMoving(partsIn(appt.startsAt, tz))}>
                  Reschedule
                </Button>
                {appt.calendarKind === "round_robin" ? (
                  <Button size="sm" variant="secondary" onClick={openRehost} disabled={pending}>
                    Change who it&apos;s with
                  </Button>
                ) : null}
              </div>
            )}
          </div>
        ) : null}

        {cancelling !== null ? (
          <div className="space-y-3 rounded-xl border border-line p-3">
            <div>
              <Label htmlFor="appt-cancel-reason">Reason (optional)</Label>
              <Textarea id="appt-cancel-reason" rows={2} maxLength={500} value={cancelling} onChange={(e) => setCancelling(e.target.value)} />
            </div>
            <div className="flex gap-2">
              <Button size="sm" variant="danger" disabled={pending} onClick={() => setStatus("cancelled", cancelling)}>
                Cancel appointment
              </Button>
              <Button size="sm" variant="ghost" disabled={pending} onClick={() => setCancelling(null)}>
                Back
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex flex-wrap gap-2">
            {actions.map((a) => (
              <Button key={a.status} size="sm" variant={a.status === "cancelled" ? "danger" : "secondary"} disabled={pending} onClick={() => (a.status === "cancelled" ? setCancelling("") : setStatus(a.status))}>
                {appt.status === "pending_payment" && a.status === "booked" ? "Confirm booking (paid another way)" : a.label}
              </Button>
            ))}
          </div>
        )}
      </div>
    </Sheet>
  );
}
