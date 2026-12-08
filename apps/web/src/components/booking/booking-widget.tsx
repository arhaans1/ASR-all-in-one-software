"use client";

import { availableSlots, collectiveAvailableSlots, seatsLeft, teamAvailableSlots, type AvailabilitySettings, type WeeklyHours } from "@asr/core/availability";
import { countryFromTimeZone } from "@asr/core/phone";
import { CalendarCheck, ChevronLeft, ChevronRight, Clock, Loader2, MapPin, Users, Video } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { autoEventName, browserTracking, firePixelEvent } from "../../lib/tracker-client";
import { PhoneInput } from "../forms/phone-input";
import { cn } from "../ui/cn";
import { useViewerTimeZone } from "./viewer-time-zone";
import type { BookingQuestion } from "@asr/db";

export type BookingCalendarData = AvailabilitySettings & {
  id: string;
  name: string;
  description: string | null;
  location: string | null;
  confirmationMessage: string | null;
  /** Free bookings: the https page the visitor goes to once booked, instead of the confirmation. */
  redirectUrl?: string | null;
  status: string;
  /** Booked times as [startISO, endISO] (on a team calendar: times that block everyone). */
  busy: [string, string][];
  /** Team calendar (round robin or collective): each member's hours and busy times (opaque ids, no names). */
  team?: { id: string; weeklyHours: WeeklyHours; busy: [string, string][] }[];
  /** "collective": a time is open only when every team member is free (all attend). */
  kind?: string;
  /** Extra questions on the booking form. */
  bookingQuestions?: BookingQuestion[];
  /** Paid bookings: the price shown ("₹500"); the visitor pays on the provider's page before it's confirmed. */
  price?: string | null;
};

const inputCls =
  "w-full rounded-xl border border-current/15 bg-white/90 px-3.5 py-2.5 text-[15px] text-[#0b0b10] outline-none placeholder:text-black/35 focus:border-[var(--bp)] focus:ring-2 focus:ring-[var(--bp)]/25";

function googleLink(cal: BookingCalendarData, start: Date) {
  const end = new Date(start.getTime() + cal.durationMinutes * 60_000);
  const f = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  const p = new URLSearchParams({ action: "TEMPLATE", text: cal.name, dates: `${f(start)}/${f(end)}`, details: cal.description ?? "", location: cal.location ?? "" });
  return `https://calendar.google.com/calendar/render?${p}`;
}

/** The page after booking: the whole window when the widget is embedded on another site (falls back to the frame). */
function goTo(url: string) {
  try {
    if (window.top && window.top !== window) {
      window.top.location.href = url;
      return;
    }
  } catch {
    // The embedding page doesn't allow it: open it in the frame instead.
  }
  window.location.href = url;
}

/** Pick a day and time, then enter details. Times are shown in the visitor's own time zone. */
/**
 * A filled button in the page's theme (docs/FUNNELS.md "Funnel theme"): the page's button gradient, text colour and
 * corners when it sets them, otherwise the calendar's colour with white text.
 */
function buttonStyle(color: string): CSSProperties {
  return { backgroundColor: color, backgroundImage: "var(--btn-bg, none)", color: "var(--btn-text, #fff)", borderRadius: "var(--btn-r, 0.75rem)" };
}

/**
 * The row of days: scrolls sideways inside the card (swipe on phones, arrows everywhere) so every day can be reached,
 * however narrow the card. The arrows show only when there is more to see that way.
 */
function DayStrip({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ start: true, end: true });
  const update = useCallback(() => {
    const el = ref.current;
    if (el) setEdges({ start: el.scrollLeft <= 2, end: el.scrollLeft + el.clientWidth >= el.scrollWidth - 2 });
  }, []);
  useEffect(() => {
    update();
    const el = ref.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [update]);
  const move = (dir: 1 | -1) => {
    const el = ref.current;
    if (el) el.scrollBy({ left: dir * Math.max(120, el.clientWidth * 0.8), behavior: "smooth" });
  };
  const scrolls = !(edges.start && edges.end);
  const arrow = "flex size-9 shrink-0 items-center justify-center rounded-full border border-current/15 transition hover:border-current/40 disabled:pointer-events-none disabled:opacity-30";
  return (
    <div data-day-strip className="mb-5 flex w-full min-w-0 items-center gap-1.5">
      {scrolls ? (
        <button type="button" aria-label="Earlier days" disabled={edges.start} onClick={() => move(-1)} className={arrow}>
          <ChevronLeft className="size-4" />
        </button>
      ) : null}
      <div
        ref={ref}
        onScroll={update}
        role="group"
        aria-label="Days"
        className="flex min-w-0 flex-1 snap-x snap-mandatory gap-2 overflow-x-auto overscroll-x-contain py-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {children}
      </div>
      {scrolls ? (
        <button type="button" aria-label="Later days" disabled={edges.end} onClick={() => move(1)} className={arrow}>
          <ChevronRight className="size-4" />
        </button>
      ) : null}
    </div>
  );
}

export function BookingWidget({
  calendar,
  preview = false,
  color = "#4f46e5",
  reschedule,
}: {
  calendar: BookingCalendarData;
  preview?: boolean;
  color?: string;
  /** Moving an existing booking: picking a time asks to confirm the move instead of the details form. */
  reschedule?: (startsAt: string) => Promise<{ ok: true } | { ok?: false; error: string }>;
}) {
  const viewerTz = useViewerTimeZone(calendar.timezone);
  const days = useMemo(() => {
    const toBusy = (list: [string, string][]) => list.map(([s, e]) => ({ start: new Date(s), end: new Date(e) }));
    const busy = toBusy(calendar.busy);
    const team = calendar.team?.map((m) => ({ id: m.id, weeklyHours: m.weeklyHours, busy: toBusy(m.busy) })) ?? [];
    if (calendar.kind === "collective") return [...collectiveAvailableSlots(calendar, team, busy).entries()];
    if (team.length) return [...teamAvailableSlots(calendar, team, busy).entries()];
    return [...availableSlots(calendar, busy).entries()];
  }, [calendar]);
  const [day, setDay] = useState(0);
  const [slot, setSlot] = useState<Date | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<Date | null>(null);
  const [manageUrl, setManageUrl] = useState<string | null>(null);
  const [meetingUrl, setMeetingUrl] = useState<string | null>(null);
  const dayFmt = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: viewerTz });
  const timeFmt = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: viewerTz });
  const fullFmt = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone: viewerTz });
  const style = { "--bp": color } as CSSProperties;

  if (calendar.status !== "active" && !preview) return <p className="rounded-xl bg-current/5 p-6 text-center text-sm opacity-70">This calendar isn't taking bookings right now.</p>;

  if (done) {
    return (
      <div className="flex flex-col items-center gap-3 rounded-2xl bg-current/[0.04] p-8 text-center" role="status" style={style}>
        <CalendarCheck className="size-10" style={{ color }} />
        <p className="text-lg font-semibold">{reschedule ? "Your booking has moved" : "You're booked!"}</p>
        <p className="text-[15px] opacity-80">
          {calendar.name} · {fullFmt.format(done)}
        </p>
        {calendar.location ? <p className="text-sm opacity-70">{calendar.location}</p> : null}
        {meetingUrl ? (
          <a href={meetingUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-sm font-semibold text-white" style={buttonStyle(color)}>
            <Video className="size-4" /> {/zoom\.us\//.test(meetingUrl ?? "") ? "Join Zoom meeting" : "Join with Google Meet"}
          </a>
        ) : null}
        {calendar.confirmationMessage ? <p className="text-sm whitespace-pre-line opacity-80">{calendar.confirmationMessage}</p> : null}
        <a href={googleLink(calendar, done)} target="_blank" rel="noopener noreferrer" className="mt-2 text-sm font-medium underline" style={{ color }}>
          Add to Google Calendar
        </a>
        {manageUrl ? (
          <a href={manageUrl} className="text-xs underline opacity-70 hover:opacity-100">
            Need to change it? Reschedule or cancel
          </a>
        ) : null}
      </div>
    );
  }

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (preview || !slot) return;
    const fd = new FormData(e.currentTarget);
    const answers = Object.fromEntries((calendar.bookingQuestions ?? []).map((q) => [q.id, String(fd.get(`q_${q.id}`) ?? "")]));
    setBusy(true);
    setError(null);
    try {
      const tracking = browserTracking();
      const res = await fetch(`/api/book/${calendar.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ startsAt: slot.toISOString(), name: fd.get("name"), email: fd.get("email"), phone: fd.get("phone") ?? "", notes: fd.get("notes") ?? "", answers, hp: fd.get("company_website") ?? "", tracking }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; manageUrl?: string; meetingUrl?: string; checkoutUrl?: string };
      // A paid calendar: never show "You're booked!" before they've paid.
      if (res.ok && typeof body.checkoutUrl === "string") {
        if (!/^https?:\/\//.test(body.checkoutUrl)) {
          setError("Couldn't open the payment page. Please try again.");
          return;
        }
        firePixelEvent(autoEventName("Schedule"), tracking.event_id);
        window.location.href = body.checkoutUrl; // the slot is held while they pay
        return;
      }
      if (res.ok && !reschedule && calendar.redirectUrl?.startsWith("https://")) {
        firePixelEvent(autoEventName("Schedule"), tracking.event_id);
        goTo(calendar.redirectUrl);
        return;
      }
      if (res.ok) {
        setMeetingUrl(typeof body.meetingUrl === "string" && body.meetingUrl.startsWith("https://") ? body.meetingUrl : null);
        setManageUrl(typeof body.manageUrl === "string" && body.manageUrl.startsWith("http") ? body.manageUrl : null);
        setDone(slot);
        firePixelEvent(autoEventName("Schedule"), tracking.event_id); // same name and event id as the server's Schedule
      }
      else setError(body.error ?? "Couldn't book. Please try again.");
    } catch {
      setError("Couldn't book. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  const header = (
    <div className="mb-5 flex flex-wrap gap-x-4 gap-y-1 text-sm opacity-75">
      <span className="inline-flex items-center gap-1.5"><Clock className="size-4" /> {calendar.durationMinutes} min</span>
      {calendar.price ? <span className="inline-flex items-center gap-1.5 font-semibold">{calendar.price}</span> : null}
      {(calendar.seatsPerSlot ?? 1) > 1 ? <span className="inline-flex items-center gap-1.5"><Users className="size-4" /> Group: up to {calendar.seatsPerSlot} people</span> : null}
      {calendar.location ? <span className="inline-flex items-center gap-1.5"><MapPin className="size-4" /> {calendar.location}</span> : null}
    </div>
  );

  if (slot && reschedule) {
    const move = async () => {
      if (preview) return;
      setBusy(true);
      setError(null);
      try {
        const r = await reschedule(slot.toISOString());
        if (r.ok) setDone(slot);
        else setError(r.error);
      } catch {
        setError("Couldn't move your booking. Check your connection and try again.");
      } finally {
        setBusy(false);
      }
    };
    return (
      <div className="space-y-4 text-left" style={style}>
        <button type="button" onClick={() => setSlot(null)} className="inline-flex items-center gap-1 text-sm opacity-70 hover:opacity-100">
          <ChevronLeft className="size-4" /> Change time
        </button>
        <p className="rounded-xl bg-current/[0.05] px-4 py-3 text-[15px] font-medium">{fullFmt.format(slot)}</p>
        {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
        <button type="button" onClick={move} disabled={busy} className="inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 font-semibold text-white disabled:opacity-60" style={buttonStyle(color)}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : null} Move my booking here
        </button>
      </div>
    );
  }

  if (slot) {
    return (
      <form onSubmit={submit} className="space-y-4 text-left" style={style}>
        <button type="button" onClick={() => setSlot(null)} className="inline-flex items-center gap-1 text-sm opacity-70 hover:opacity-100">
          <ChevronLeft className="size-4" /> Change time
        </button>
        <p className="rounded-xl bg-current/[0.05] px-4 py-3 text-[15px] font-medium">{fullFmt.format(slot)}</p>
        <input type="text" name="company_website" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-0 w-0 opacity-0" />
        <label className="block text-sm font-medium">Your name<input name="name" required autoComplete="name" className={cn(inputCls, "mt-1.5")} /></label>
        <label className="block text-sm font-medium">Email<input name="email" type="email" required autoComplete="email" className={cn(inputCls, "mt-1.5")} /></label>
        <PhoneInput id="bk-phone" label="Phone (WhatsApp)" inputClassName={inputCls} defaultCountry={countryFromTimeZone(calendar.timezone)} />
        {(calendar.bookingQuestions ?? []).map((q) => (
          <label key={q.id} className="block text-sm font-medium">
            {q.label}
            {q.required ? null : <span className="font-normal opacity-60"> (optional)</span>}
            {q.kind === "choice" ? (
              <select name={`q_${q.id}`} required={q.required} defaultValue="" className={cn(inputCls, "mt-1.5")}>
                <option value="" disabled={q.required}>Choose…</option>
                {q.options.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            ) : q.kind === "long" ? (
              <textarea name={`q_${q.id}`} required={q.required} rows={3} maxLength={2000} className={cn(inputCls, "mt-1.5")} />
            ) : (
              <input name={`q_${q.id}`} required={q.required} maxLength={500} className={cn(inputCls, "mt-1.5")} />
            )}
          </label>
        ))}
        <label className="block text-sm font-medium">Anything we should know?<textarea name="notes" rows={3} className={cn(inputCls, "mt-1.5")} /></label>
        {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
        <button type="submit" disabled={busy} className="inline-flex w-full items-center justify-center gap-2 rounded-xl px-5 py-3 font-semibold text-white disabled:opacity-60" style={buttonStyle(color)}>
          {busy ? <Loader2 className="size-4 animate-spin" /> : null} {calendar.price ? `Continue to payment · ${calendar.price}` : "Confirm booking"}
        </button>
        {calendar.price ? <p className="text-center text-xs opacity-60">Your time is held for 30 minutes while you pay. It&apos;s confirmed once the payment goes through.</p> : null}
      </form>
    );
  }

  if (days.length === 0) {
    return (
      <div style={style}>
        {header}
        <p className="rounded-xl bg-current/5 p-6 text-center text-sm opacity-70">No times are available right now. Please check back later.</p>
      </div>
    );
  }
  const [, times] = days[Math.min(day, days.length - 1)]!;
  return (
    <div className="w-full min-w-0 max-w-full text-left" style={style}>
      {header}
      <p className="mb-2 text-sm font-medium">Pick a day</p>
      <DayStrip>
        {days.slice(0, 21).map(([ymd, slots], i) => (
          <button
            key={ymd}
            type="button"
            onClick={(e) => {
              setDay(i);
              // The chosen day slides fully into view (a half-hidden chip at the edge).
              e.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
            }}
            aria-pressed={i === day}
            className={cn("shrink-0 snap-start rounded-xl border px-3 py-2 text-sm whitespace-nowrap transition", i === day ? "border-transparent text-white" : "border-current/15 hover:border-current/40")}
            style={i === day ? buttonStyle(color) : undefined}
          >
            {dayFmt.format(slots[0]!)}
          </button>
        ))}
      </DayStrip>
      <p className="mb-2 text-sm font-medium">Pick a time <span className="font-normal opacity-60">({viewerTz.replace("_", " ")})</span></p>
      <div className="grid grid-cols-3 gap-2 sm:grid-cols-4">
        {times.map((t) => (
          <button key={t.toISOString()} type="button" onClick={() => !preview && setSlot(t)} className="rounded-xl border border-current/15 px-2 py-2.5 text-sm font-medium transition hover:border-[var(--bp)] hover:text-[var(--bp)]">
            {timeFmt.format(t)}
            {seatsLeft(calendar, t) !== null ? <span className="block text-[11px] font-normal opacity-60">{seatsLeft(calendar, t)} left</span> : null}
          </button>
        ))}
      </div>
    </div>
  );
}
