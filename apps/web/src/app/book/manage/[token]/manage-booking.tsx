"use client";

import { CalendarClock, CalendarX, Loader2, MapPin, Video } from "lucide-react";
import { useState } from "react";
import { BookingWidget, type BookingCalendarData } from "@/components/booking/booking-widget";
import { useViewerTimeZone } from "@/components/booking/viewer-time-zone";
import { cancelBookingAction, rescheduleBookingAction } from "./actions";

type Appt = {
  calendarName: string;
  firstName: string | null;
  startsAt: string;
  timezone: string;
  location: string | null;
  meetingUrl: string | null;
  status: string;
  past: boolean;
  canCancel: boolean;
  canReschedule: boolean;
  locked: string | null;
};

export function ManageBooking({ token, appt, calendar, color }: { token: string; appt: Appt; calendar: BookingCalendarData | null; color: string }) {
  const [mode, setMode] = useState<"view" | "reschedule" | "confirm-cancel">("view");
  const [cancelled, setCancelled] = useState(appt.status === "cancelled");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const viewerTz = useViewerTimeZone(appt.timezone);
  const when = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: viewerTz }).format(new Date(appt.startsAt));

  const cancel = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await cancelBookingAction(token, reason);
      if (r.ok) {
        setCancelled(true);
        setMode("view");
      } else setError(r.error);
    } catch {
      setError("Couldn't cancel. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const status = cancelled ? "This booking is cancelled." : appt.status === "completed" || appt.status === "no_show" || appt.past ? "This booking has passed." : null;

  return (
    <div className="mt-5 space-y-5">
      <div className="rounded-2xl bg-black/[0.03] p-4">
        <p className="font-semibold">{appt.calendarName}</p>
        <p className={cancelled ? "mt-1 text-[15px] text-black/50 line-through" : "mt-1 text-[15px]"}>{when}</p>
        {appt.location ? (
          <p className="mt-1 inline-flex items-center gap-1.5 text-sm text-black/60">
            <MapPin className="size-4" /> {appt.location}
          </p>
        ) : null}
        {appt.meetingUrl && !cancelled ? (
          <a href={appt.meetingUrl} target="_blank" rel="noopener noreferrer" className="mt-3 flex w-fit items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold text-white" style={{ backgroundColor: color }}>
            <Video className="size-4" /> {/zoom\.us\//.test(appt.meetingUrl ?? "") ? "Join Zoom meeting" : "Join with Google Meet"}
          </a>
        ) : null}
      </div>

      {status ? (
        <p className="text-sm text-black/70" role="status">{status}</p>
      ) : appt.locked ? (
        <p className="text-sm text-black/70">{appt.locked}</p>
      ) : mode === "reschedule" && calendar ? (
        <div>
          <div className="mb-3 flex items-center justify-between">
            <p className="font-medium">Pick a new time</p>
            <button type="button" onClick={() => setMode("view")} className="text-sm text-black/60 hover:text-black">Keep current time</button>
          </div>
          <BookingWidget calendar={calendar} color={color} info={false} reschedule={(startsAt) => rescheduleBookingAction(token, startsAt).then((r) => (r.ok ? { ok: true as const, meetingUrl: r.data.meetingUrl } : { error: r.error }))} />
        </div>
      ) : mode === "confirm-cancel" ? (
        <div className="space-y-3 rounded-2xl border border-red-200 bg-red-50 p-4">
          <p className="text-[15px] font-medium">Cancel this booking?</p>
          <div>
            <label htmlFor="cancel-reason" className="text-sm text-black/70">Reason (optional)</label>
            <textarea
              id="cancel-reason"
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Let us know why, if you like."
              className="mt-1 w-full rounded-xl border border-black/15 bg-white px-3 py-2 text-[15px] outline-none focus:border-black/40"
            />
          </div>
          {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={cancel} disabled={busy} className="inline-flex items-center gap-2 rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
              {busy ? <Loader2 className="size-4 animate-spin" /> : null} Yes, cancel it
            </button>
            <button type="button" onClick={() => setMode("view")} className="rounded-xl px-4 py-2.5 text-sm font-medium text-black/70 hover:bg-black/5">No, keep it</button>
          </div>
        </div>
      ) : appt.canCancel || appt.canReschedule ? (
        <div className="flex flex-wrap gap-2">
          {appt.canReschedule ? (
            <button type="button" onClick={() => setMode("reschedule")} className="inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white" style={{ backgroundColor: color }}>
              <CalendarClock className="size-4" /> Reschedule
            </button>
          ) : null}
          {appt.canCancel ? (
            <button type="button" onClick={() => setMode("confirm-cancel")} className="inline-flex items-center gap-2 rounded-xl border border-black/15 px-4 py-2.5 text-sm font-medium hover:bg-black/5">
              <CalendarX className="size-4" /> Cancel booking
            </button>
          ) : null}
        </div>
      ) : (
        <p className="text-sm text-black/70">To change this booking, please contact us directly.</p>
      )}
    </div>
  );
}
