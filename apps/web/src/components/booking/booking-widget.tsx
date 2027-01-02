"use client";

import { bookingLengths, bookingPageSlots, seatsLeft, withLength, type AvailabilitySettings, type WeeklyHours } from "@asr/core/availability";
import { addToCalendarLinks, withBookedTime } from "@asr/core/booked-time";
import { bookingPrefill, type BookingPrefill } from "@asr/core/booking-prefill";
import { fetchKnownContact, knownContactParams, knownContactToken, LEAD_PASS_EVENT } from "@asr/core/known-contact";
import { BOOKING_BASE_CSS } from "@asr/core/page-tree/booking-look";
import { linkOnClientDomain } from "@asr/core/domain-links";
import { countryFromTimeZone } from "@asr/core/phone";
import { CalendarCheck, CalendarDays, Check, ChevronLeft, ChevronRight, Clock, Download, Loader2, MapPin, Users, Video } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from "react";
import { autoEventName, browserTracking, firePixelEvent, identifyVisitor } from "../../lib/tracker-client";
import { PhoneInput } from "../forms/phone-input";
import { canReopen, GATEWAY_NAMES, pay, payMessage, paymentPageHref, type StartedPayment } from "../../lib/checkout-popup";
import { cn } from "../ui/cn";
import { TimeZonePicker, zoneLabel } from "./time-zone-picker";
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
  /**
   * On a funnel page: the funnel's next step (PublishedPage.afterBooking): on the verified domain its page is live on,
   * else on the app's address. Free bookings go there instead of the confirmation; it wins over `redirectUrl`, which
   * still applies on the calendar's own booking page.
   */
  nextStepUrl?: string | null;
  status: string;
  /** Booked times as [startISO, endISO] (on a team calendar: times that block everyone). */
  busy: [string, string][];
  /**
   * Team calendar (round robin or collective): each member's hours and busy times (opaque ids; a `name` only on round
   * robin with "Visitors pick who they meet", when the visitor chooses who they meet).
   */
  team?: { id: string; weeklyHours: WeeklyHours; busy: [string, string][]; name?: string }[];
  /** "collective": a time is open only when every team member is free (all attend). */
  kind?: string;
  /** Extra questions on the booking form. */
  bookingQuestions?: BookingQuestion[];
  /** Paid bookings: the price shown ("₹500"); the visitor pays on the provider's page before it's confirmed. */
  price?: string | null;
  /** Only for people who passed a form's AI answer check (docs/CALENDARS.md): the widget asks for the visitor's pass. */
  gated?: boolean;
  /** The person shown on the booking page: name and https photo. */
  hostName?: string | null;
  hostPhotoUrl?: string | null;
};

/**
 * Inputs follow the page (docs/FUNNELS.md "Funnel theme"): text in the page's colour on a light (or, on dark pages, a
 * translucent) field, the page's lines and the button corners (capped, so a pill theme doesn't make round text boxes).
 */
const inputCls =
  "asr-bk-input w-full rounded-[min(var(--btn-r,0.75rem),0.875rem)] border border-[color:var(--page-border,color-mix(in_srgb,currentColor_16%,transparent))] px-3.5 py-2.5 text-[16px] text-current outline-none placeholder:opacity-40 focus-visible:outline-none! focus:border-[color:var(--bp)] focus:ring-2 focus:ring-[color:var(--bp)]/25 sm:text-[15px]";
const line = "border-[color:var(--page-border,color-mix(in_srgb,currentColor_12%,transparent))]";
const muted = "text-[var(--page-muted,currentColor)] opacity-75";

/** "30 min", "1 hour", "1 h 30 min". */
const lengthLabel = (m: number) => (m < 60 ? `${m} min` : m % 60 === 0 ? `${m / 60} hour${m === 60 ? "" : "s"}` : `${Math.floor(m / 60)} h ${m % 60} min`);

/** The appointment's end. */
const endOf = (cal: BookingCalendarData, start: Date) => new Date(start.getTime() + cal.durationMinutes * 60_000);

/** Add to calendar links (Google, Outlook) and an .ics file (Apple Calendar and the rest). */
function calendarLinks(cal: BookingCalendarData, start: Date, meetingUrl: string | null) {
  const details = [cal.description ?? "", meetingUrl ? `Join: ${meetingUrl}` : ""].filter(Boolean).join("\n\n");
  return addToCalendarLinks({ id: cal.id, name: cal.name, start, end: endOf(cal, start), details, location: meetingUrl ?? cal.location ?? "", url: meetingUrl });
}

/**
 * The funnel's next step on the address the visitor is on: a client's own domain shows the account's pages at /<slug>
 * and its checkout at /pay/…, so they stay on it. On the app's address (/p/<account>/<slug>) the link is kept.
 */
function onThisAddress(url: string): string {
  const pagesHost = process.env.NEXT_PUBLIC_PAGES_ORIGIN?.trim().replace(/\/+$/, "");
  try {
    const u = new URL(url);
    const { origin, pathname } = window.location;
    // (The pages host shows custom pages in a frame: their addresses stay on the app.)
    if (u.origin === origin || pathname.startsWith("/p/") || origin === pagesHost) return url;
    const account = /^\/p\/([0-9a-f-]{36})\//.exec(u.pathname)?.[1] ?? "";
    return linkOnClientDomain(url, { appOrigin: u.origin, domainOrigin: origin, subAccountId: account });
  } catch {
    return url;
  }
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

/**
 * Shown in a frame on another page (`/book/<id>?embed=1`): asks the page around it (booking.js on our pages) and waits
 * at most `ms` for its answer, which comes back with the same type. Null when it isn't framed or doesn't answer.
 */
function askPage(message: { type: string } & Record<string, unknown>, ms: number): Promise<Record<string, unknown> | null> {
  if (typeof window === "undefined" || window.parent === window) return Promise.resolve(null);
  return new Promise((resolve) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const done = (v: Record<string, unknown> | null) => {
      window.removeEventListener("message", onMessage);
      if (timer) clearTimeout(timer);
      resolve(v);
    };
    const onMessage = (e: MessageEvent) => {
      const m = e.data as unknown;
      if (e.source === window.parent && m && typeof m === "object" && (m as { type?: unknown }).type === message.type) done(m as Record<string, unknown>);
    };
    window.addEventListener("message", onMessage);
    timer = setTimeout(() => done(null), ms);
    try {
      window.parent.postMessage(message, "*");
    } catch {
      done(null);
    }
  });
}

/** The page's tracking as the page around the frame sent it: short text values only (the server cleans them again). */
function pageTracking(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  return Object.fromEntries(Object.entries(raw as Record<string, unknown>).filter(([k, v]) => /^[a-z_]{1,40}$/.test(k) && k !== "event_id" && typeof v === "string" && v.length <= 1000)) as Record<string, string>;
}

/**
 * The widget's theme-matched defaults (page-tree/booking-look.ts: scrollbars, times, days, steps, buttons), in their own
 * cascade layer so a block's look and the page's custom CSS win. Filled buttons (`asr-bk-btn`) take the page's button
 * gradient, text colour and corners when it sets them, otherwise the calendar's colour with white text.
 */
const BaseStyle = () => <style data-asr-bk="" dangerouslySetInnerHTML={{ __html: BOOKING_BASE_CSS }} />;

/** "2026-12-07" for an instant in a time zone. */
function ymdIn(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Date › Time › Details › Confirmed, so the visitor knows where they are. */
function Steps({ at }: { at: 0 | 1 | 2 }) {
  const steps = ["Date & time", "Your details", "Confirmed"];
  return (
    <ol aria-label="Booking steps" className="asr-bk-steps mb-5 flex items-center gap-2 text-xs font-medium">
      {steps.map((s, i) => (
        <li key={s} aria-current={i === at ? "step" : undefined} className={cn("asr-bk-step flex min-w-0 items-center gap-1.5", i <= at && "asr-bk-step-on", i > at && "opacity-45")}>
          <span className="asr-bk-step-n grid size-5 shrink-0 place-items-center rounded-full text-[11px]">
            {i < at ? <Check className="size-3" strokeWidth={3} /> : i + 1}
          </span>
          <span className={cn("truncate", i !== at && "max-[420px]:hidden")}>{s}</span>
          {i < steps.length - 1 ? <span aria-hidden className="asr-bk-step-line ml-0.5 h-px w-4 shrink-0 sm:w-6" /> : null}
        </li>
      ))}
    </ol>
  );
}

/**
 * Pick a day on the month calendar and a time, then enter details. Times are shown in the visitor's own time zone.
 * Wide (desktop): the meeting's details on the left, the month in the middle and the day's times on the right; with less
 * room the times go under the month. Narrow (phones, embeds): one column with large tap targets, and the Confirm button
 * stays in reach at the bottom of the screen. Container queries, so it fits any section or frame it's put in.
 */
export function BookingWidget({
  calendar: base,
  preview = false,
  color = "#4f46e5",
  reschedule,
  host,
  titleAs = "h3",
  info = true,
  surface,
  dark = false,
  onBooked,
}: {
  calendar: BookingCalendarData;
  preview?: boolean;
  color?: string;
  /** Moving an existing booking: picking a time asks to confirm the move instead of the details form. */
  /** Moves the booking; `meetingUrl` is its join link after the move (for the add-to-calendar links). */
  reschedule?: (startsAt: string) => Promise<{ ok: true; meetingUrl?: string | null } | { ok?: false; error: string }>;
  /** The business shown above the meeting's name (the standalone booking page): its logo, else an initial. */
  host?: { name: string; logoUrl?: string | null };
  /** The meeting's name: the page's heading on the standalone booking page, a sub-heading inside a funnel section. */
  titleAs?: "h1" | "h2" | "h3";
  /** The meeting's details panel (off where the page already shows them, e.g. when moving a booking). */
  info?: boolean;
  /** The solid colour behind the widget (the page's card or background), for the sticky Confirm bar. */
  surface?: string;
  /** On a dark page: translucent inputs instead of white ones. */
  dark?: boolean;
  /** Called once a booking (or a paid booking's hold) went through, e.g. so a pop-up doesn't open by itself again. */
  onBooked?: () => void;
}) {
  // Lengths to choose from (docs/CALENDARS.md): the visitor picks one; the times, the end and the booking follow it.
  // Moving a booking keeps its own length (the page passes the calendar with it).
  const lengths = useMemo(() => (reschedule ? [base.durationMinutes] : bookingLengths(base)), [base, reschedule]);
  const [length, setLength] = useState(base.durationMinutes);
  // Round robin with "Visitors pick who they meet": the team member they chose ("" = anyone available).
  const hosts = useMemo(() => (reschedule ? [] : (base.team ?? []).flatMap((m) => (m.name ? [{ id: m.id, name: m.name }] : []))), [base, reschedule]);
  const [hostId, setHostId] = useState("");
  const chosenHost = hosts.find((h) => h.id === hostId) ?? null;
  const calendar = useMemo(() => withLength(base, lengths.includes(length) ? length : base.durationMinutes), [base, length, lengths]);
  const detectedTz = useViewerTimeZone(calendar.timezone);
  // The visitor can pick another time zone (searchable); times, the month and the confirmation follow it.
  const [chosenTz, setChosenTz] = useState<string | null>(null);
  const viewerTz = chosenTz ?? detectedTz;
  // Open times grouped by the visitor's own date, so the month shows the days as they live them.
  const byDay = useMemo(() => {
    const toBusy = (list: [string, string][]) => list.map(([s, e]) => ({ start: new Date(s), end: new Date(e) }));
    const busy = toBusy(calendar.busy);
    const team = (calendar.team ?? []).filter((m) => !chosenHost || m.id === chosenHost.id).map((m) => ({ id: m.id, weeklyHours: m.weeklyHours, busy: toBusy(m.busy) }));
    const out = new Map<string, Date[]>();
    for (const t of bookingPageSlots(calendar, busy, team)) {
      const k = ymdIn(t, viewerTz);
      const day = out.get(k);
      if (day) day.push(t);
      else out.set(k, [t]);
    }
    return new Map([...out.entries()].sort(([a], [b]) => (a < b ? -1 : 1)));
  }, [calendar, viewerTz, chosenHost]);
  const dayKeys = useMemo(() => [...byDay.keys()], [byDay]);
  const [picked, setPicked] = useState<string | null>(null);
  const day = picked && byDay.has(picked) ? picked : (dayKeys[0] ?? null);
  const [month, setMonth] = useState<string | null>(null);
  const shownMonth = month ?? day?.slice(0, 7) ?? null;
  const [slot, setSlot] = useState<Date | null>(null);
  // A booking link can fill in the visitor's details (?name=&email=&phone=, questions by name); read once in the
  // browser, so the page's HTML stays the same for everyone. The form only shows after a time is picked.
  const [prefill, setPrefill] = useState<BookingPrefill | null>(null);
  const moving = !!reschedule;
  // The person this page already knows (a signed contact link after a form or a payment, known-contact.ts): their
  // details fill whatever the link didn't, and the booking is made for that same contact.
  const [knownToken, setKnownToken] = useState<string | null>(null);
  useEffect(() => {
    if (preview || moving) return;
    const fromLink = bookingPrefill(window.location.search, calendar.bookingQuestions ?? []);
    setPrefill(fromLink);
    const token = knownContactToken(window.location);
    setKnownToken(token);
    if (!token) return;
    let live = true;
    void fetchKnownContact(token).then((k) => {
      if (!k || !live) return;
      const p = bookingPrefill(`?${knownContactParams(k).toString()}`);
      setPrefill((cur) => ({ ...(cur ?? fromLink), name: cur?.name || p.name, email: cur?.email || p.email, phone: cur?.phone || p.phone }));
    });
    return () => {
      live = false;
    };
  }, [preview, moving, calendar.bookingQuestions]);
  // A calendar only for people who passed a form's AI answer check: closed until the server says their pass is good (the
  // booking itself checks again). It opens by itself once a form on the same page, or the page around the frame, has one.
  const locked = calendar.gated === true && !preview && !moving;
  const [gate, setGate] = useState<"checking" | "closed" | "open">("checking");
  const calendarId = calendar.id;
  useEffect(() => {
    if (!locked) return;
    let live = true;
    let opened = false;
    const ask = async (token: string | null) => {
      if (!token || opened) return;
      const res = await fetch(`/api/book/${calendarId}/pass`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ contact_token: token }) }).catch(() => null);
      const ok = res?.ok ? ((await res.json().catch(() => ({}))) as { open?: boolean }).open === true : false;
      if (!live || !ok) return;
      opened = true;
      setKnownToken(token);
      setGate("open");
    };
    const text = (v: unknown) => (typeof v === "string" && v.length <= 200 ? v : null);
    const onPass = (e: Event) => void ask(text((e as CustomEvent).detail));
    const onMessage = (e: MessageEvent) => {
      if (e.source === window.parent && window.parent !== window && (e.data as { type?: unknown } | null)?.type === "asr:book:pass") void ask(text((e.data as { token?: unknown }).token));
    };
    window.addEventListener(LEAD_PASS_EVENT, onPass);
    window.addEventListener("message", onMessage);
    void (async () => {
      await ask(knownContactToken(window.location));
      if (!opened) await askPage({ type: "asr:book:pass" }, 800).then((m) => ask(text(m?.token)));
      if (live && !opened) setGate("closed");
    })();
    return () => {
      live = false;
      window.removeEventListener(LEAD_PASS_EVENT, onPass);
      window.removeEventListener("message", onMessage);
    };
  }, [locked, calendarId]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** A paid booking: its payment, opened again when the visitor closed the window, and the gateway's page instead. */
  const payment = useRef<{ key: string; at: number; p: StartedPayment } | null>(null);
  const [payPage, setPayPage] = useState<{ href: string; name: string } | null>(null);
  const [done, setDone] = useState<Date | null>(null);
  const [manageUrl, setManageUrl] = useState<string | null>(null);
  const [meetingUrl, setMeetingUrl] = useState<string | null>(null);
  const timesRef = useRef<HTMLDivElement>(null);
  const dayFmt = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: viewerTz });
  const dayLongFmt = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: viewerTz });
  const timeFmt = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: viewerTz });
  const fullFmt = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", hour: "numeric", minute: "2-digit", timeZone: viewerTz });
  const tzLabel = zoneLabel(viewerTz);
  const tzPicker = <TimeZonePicker value={viewerTz} onChange={setChosenTz} />;
  // The calendar's colour (a block's look can change it: --bk-accent), the inputs' fill and the solid colour behind it.
  const style = { "--bk-color": color, "--bk-input-d": dark ? "color-mix(in srgb, currentColor 6%, transparent)" : "#ffffff", "--bk-solid": surface ?? (dark ? "#0b0b10" : "#ffffff") } as CSSProperties;
  const Title = titleAs;
  const range = (start: Date) => `${timeFmt.format(start)} – ${timeFmt.format(endOf(calendar, start))}`;

  if (calendar.status !== "active" && !preview) return <p className="rounded-xl bg-current/5 p-6 text-center text-sm opacity-70">This calendar isn't taking bookings right now.</p>;
  if (locked && gate !== "open") {
    return (
      <div className="asr-bk asr-bk-gate mx-auto flex max-w-md flex-col items-center gap-3 px-4 py-10 text-center" role="status" style={style} data-booking-gate={gate}>
        <BaseStyle />
        {gate === "checking" ? (
          <>
            <Loader2 className="size-6 animate-spin opacity-60 motion-reduce:animate-none" aria-hidden />
            <p className={cn("text-[15px]", muted)}>One moment…</p>
          </>
        ) : (
          <>
            <CalendarDays className="size-8 opacity-60" aria-hidden />
            <p className="text-lg font-semibold">Please fill in our application form first</p>
            <p className={cn("text-[15px]", muted)}>Once your application is approved, you can pick a time here.</p>
          </>
        )}
      </div>
    );
  }

  if (done) {
    const links = calendarLinks(calendar, done, meetingUrl);
    const chip = cn("inline-flex min-h-10 items-center justify-center gap-1.5 rounded-[var(--btn-r,0.75rem)] border px-3.5 text-sm font-medium transition hover:border-[color:var(--bp)]", line);
    return (
      <div className="asr-bk asr-bk-done mx-auto flex w-full max-w-lg flex-col items-center px-1 py-4 text-center" role="status" style={style} data-booking-widget>
        <BaseStyle />
        {info ? <Steps at={2} /> : null}
        <span className="grid size-14 place-items-center rounded-full" style={{ backgroundColor: "color-mix(in srgb, var(--bp) 14%, transparent)", color: "var(--bp)" }}>
          <CalendarCheck className="size-7" />
        </span>
        <p className="mt-4 text-2xl font-bold tracking-tight">{reschedule ? "Your booking has moved" : "You're booked!"}</p>
        {calendar.confirmationMessage ? <p className={cn("mt-2 text-[15px] whitespace-pre-line", muted)}>{calendar.confirmationMessage}</p> : null}
        <div className={cn("mt-6 w-full space-y-2.5 rounded-[var(--card-r,1rem)] border p-4 text-left text-[15px]", line)}>
          <p className="font-semibold">{calendar.name}</p>
          <p className="flex items-start gap-2.5"><CalendarDays className="mt-0.5 size-4 shrink-0 opacity-60" /> <span>{dayLongFmt.format(done)}<br />{range(done)} <span className={muted}>· {tzLabel}</span></span></p>
          {calendar.location ? <p className="flex items-start gap-2.5"><MapPin className="mt-0.5 size-4 shrink-0 opacity-60" /> <span className="min-w-0 break-words">{calendar.location}</span></p> : null}
        </div>
        {meetingUrl ? (
          <a href={meetingUrl} target="_blank" rel="noopener noreferrer" className="asr-bk-btn mt-4 inline-flex min-h-12 w-full items-center justify-center gap-2 px-5 font-semibold">
            <Video className="size-4" /> {/zoom\.us\//.test(meetingUrl) ? "Join Zoom meeting" : "Join with Google Meet"}
          </a>
        ) : null}
        <div className="mt-5 w-full">
          <p className={cn("mb-2 text-xs font-semibold tracking-wide uppercase", muted)}>Add to calendar</p>
          <div className="grid grid-cols-3 gap-2">
            <a href={links.google} target="_blank" rel="noopener noreferrer" className={chip} aria-label="Add to Google Calendar">Google</a>
            <a href={links.outlook} target="_blank" rel="noopener noreferrer" className={chip} aria-label="Add to Outlook">Outlook</a>
            <a href={links.ics} download="booking.ics" className={chip} aria-label="Download for Apple Calendar (.ics)"><Download className="size-3.5" /> Apple</a>
          </div>
        </div>
        {manageUrl ? (
          <a href={manageUrl} className="mt-5 text-sm underline opacity-70 hover:opacity-100">
            Need to change it? Reschedule or cancel
          </a>
        ) : null}
      </div>
    );
  }

  /** Opens the payment; closed or failed, the visitor is back here with everything filled in. */
  const payNow = async (next: { key: string; at: number; p: StartedPayment }) => {
    payment.current = next;
    setPayPage(null);
    setBusy(true);
    const outcome = await pay(next.p, { color });
    if (outcome === "leaving") return;
    setBusy(false);
    setError(payMessage(outcome));
    if (next.p.popup) setPayPage({ href: paymentPageHref(next.p), name: GATEWAY_NAMES[next.p.popup.gateway] });
  };

  const submit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (preview || !slot) return;
    const fd = new FormData(e.currentTarget);
    const answers = Object.fromEntries((calendar.bookingQuestions ?? []).map((q) => [q.id, String(fd.get(`q_${q.id}`) ?? "")]));
    // On a funnel page: its next step on this address. Paid bookings go there once paid (kept on the booking).
    const nextStep = !reschedule && calendar.nextStepUrl && /^https?:\/\//.test(calendar.nextStepUrl) ? onThisAddress(calendar.nextStepUrl) : null;
    setError(null);
    // Back from a closed payment window with nothing changed: the same booking (its slot is still held) and the same payment.
    const bookingKey = JSON.stringify([slot.toISOString(), calendar.durationMinutes, chosenHost?.id, ...["name", "email", "phone", "notes"].map((k) => fd.get(k)), answers]);
    const last = payment.current;
    if (last && last.key === bookingKey && Date.now() - last.at < 25 * 60_000 && canReopen(last.p)) return void payNow(last);
    setBusy(true);
    try {
      const tracking = browserTracking();
      // In a frame on one of our pages: the page's own visit (its ad click, Meta cookies and address) is the one that counts.
      // A page that doesn't answer (another site, no booking.js) is asked nothing more.
      const fromPage = nextStep || reschedule ? null : await askPage({ type: "asr:book:trk" }, 600);
      if (fromPage) Object.assign(tracking, pageTracking(fromPage.trk), { event_id: tracking.event_id });
      const res = await fetch(`/api/book/${calendar.id}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ popup: true, startsAt: slot.toISOString(), ...(calendar.durationMinutes !== base.durationMinutes ? { durationMinutes: calendar.durationMinutes } : {}), ...(chosenHost ? { hostId: chosenHost.id } : {}), name: fd.get("name"), email: fd.get("email"), phone: fd.get("phone") ?? "", notes: fd.get("notes") ?? "", answers, hp: fd.get("company_website") ?? "", tracking, next: nextStep, ...(knownToken ? { contact_token: knownToken } : {}) }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; manageUrl?: string; meetingUrl?: string; checkoutUrl?: string; payment?: StartedPayment; am?: unknown; ak?: unknown };
      if (res.ok) onBooked?.();
      // Advanced matching: the Pixel's Schedule (and later events) carry the same person as the server's (docs/FUNNELS.md "Meta events").
      if (res.ok) identifyVisitor(body.am, body.ak);
      // A paid calendar: never show "You're booked!" before they've paid.
      if (res.ok && typeof body.checkoutUrl === "string") {
        if (!/^https?:\/\//.test(body.checkoutUrl)) {
          setError("Couldn't open the payment page. Please try again.");
          return;
        }
        firePixelEvent(autoEventName("Schedule"), tracking.event_id);
        // The slot is held while they pay, in the gateway's window on this page (or on its payment page).
        await payNow({ key: bookingKey, at: Date.now(), p: body.payment ?? { url: body.checkoutUrl } });
        return;
      }
      // In a frame on a funnel step: the page sends the Pixel event (this event id, like the server's Schedule) and goes
      // on to the funnel's next step with the booked time (booking.js; docs/CALENDARS.md "Booking calendar in a funnel").
      if (res.ok && fromPage) {
        const page = await askPage({ type: "asr:book:done", eventId: tracking.event_id, start: slot.toISOString(), end: endOf(calendar, slot).toISOString(), name: calendar.name }, 1500);
        if (page?.go === true) return;
      }
      // A funnel's next step (e.g. its thank-you page), else the calendar's own page after booking.
      const after = reschedule ? null : (nextStep ?? (calendar.redirectUrl?.startsWith("https://") ? calendar.redirectUrl : null));
      if (res.ok && after) {
        firePixelEvent(autoEventName("Schedule"), tracking.event_id);
        // The page after shows the booked time with Add to calendar links (docs/CALENDARS.md "Booking calendar in a funnel").
        goTo(withBookedTime(after, { start: slot, end: endOf(calendar, slot), name: calendar.name }));
        return;
      }
      if (res.ok) {
        setMeetingUrl(typeof body.meetingUrl === "string" && body.meetingUrl.startsWith("https://") ? body.meetingUrl : null);
        setManageUrl(typeof body.manageUrl === "string" && body.manageUrl.startsWith("http") ? body.manageUrl : null);
        setDone(slot);
        firePixelEvent(autoEventName("Schedule"), tracking.event_id); // same name and event id as the server's Schedule
      } else setError(body.error ?? "Couldn't book. Please try again.");
    } catch {
      setError("Couldn't book. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  };

  // The meeting's details: who, what, how long, where; once a time is picked, that time.
  const panel = info ? (
    <aside className={cn("asr-bk-info min-w-0 border-b pb-5 @2xl:border-r @2xl:border-b-0 @2xl:pr-7 @2xl:pb-0", line)}>
      {host ? (
        <div className="mb-4 flex items-center gap-2.5">
          {host.logoUrl ? (
            // The business's own logo (Settings › Logo) already shows its name: the name is left out beside it.
            <img src={host.logoUrl} alt={host.name} className="h-10 w-auto max-w-44 object-contain" decoding="async" />
          ) : (
            <>
              <span aria-hidden className="grid size-9 shrink-0 place-items-center rounded-xl text-sm font-semibold text-white" style={{ background: "var(--bp)" }}>
                {host.name.trim().charAt(0).toUpperCase() || "•"}
              </span>
              <p className={cn("min-w-0 text-sm font-medium break-words", muted)}>{host.name}</p>
            </>
          )}
        </div>
      ) : null}
      {calendar.hostName || calendar.hostPhotoUrl ? (
        // The person they'll meet (calendar settings › Host on the booking page).
        <div className="mb-4 flex items-center gap-3" data-bk="host">
          {calendar.hostPhotoUrl ? <img src={calendar.hostPhotoUrl} alt="" className="size-14 shrink-0 rounded-full object-cover ring-2 ring-white shadow-sm" decoding="async" /> : null}
          {calendar.hostName ? (
            <div className="min-w-0">
              <p className={cn("text-xs", muted)}>Your host</p>
              <p className="text-[15px] font-semibold break-words">{calendar.hostName}</p>
            </div>
          ) : null}
        </div>
      ) : null}
      <Title className="text-xl font-bold tracking-tight @2xl:text-2xl">{calendar.name}</Title>
      <ul className={cn("mt-3 flex flex-wrap gap-x-4 gap-y-2 text-sm @2xl:flex-col", muted)}>
        <li className="inline-flex items-center gap-2"><Clock className="size-4 shrink-0" /> {lengthLabel(calendar.durationMinutes)}</li>
        {calendar.price ? <li className="inline-flex items-center gap-2 font-semibold">{calendar.price}</li> : null}
        {(calendar.seatsPerSlot ?? 1) > 1 ? <li className="inline-flex items-center gap-2"><Users className="size-4 shrink-0" /> Group: up to {calendar.seatsPerSlot} people</li> : null}
        {calendar.location ? <li className="inline-flex min-w-0 items-start gap-2"><MapPin className="mt-0.5 size-4 shrink-0" /> <span className="min-w-0 break-words">{calendar.location}</span></li> : null}
        <li className="flex min-w-0 items-center">{tzPicker}</li>
      </ul>
      {calendar.description ? <p className={cn("mt-4 text-[15px] leading-relaxed whitespace-pre-line", muted)}>{calendar.description}</p> : null}
      {slot ? (
        <div className="mt-5 rounded-[var(--card-r,0.875rem)] p-3.5 text-[15px]" style={{ backgroundColor: "color-mix(in srgb, var(--bp) 10%, transparent)" }}>
          <p className="flex items-start gap-2 font-semibold"><CalendarDays className="mt-0.5 size-4 shrink-0" style={{ color: "var(--bp)" }} /> <span>{dayLongFmt.format(slot)}<br />{range(slot)}</span></p>
        </div>
      ) : null}
    </aside>
  ) : null;

  // Visitors pick who they meet: anyone available, or one team member by name, above the days.
  const hostPicker =
    hosts.length > 0 ? (
      <div className="mb-4 max-w-xs" data-bk="hosts">
        <label htmlFor="bk-host" className="mb-2 block text-sm font-semibold">
          Who would you like to meet?
        </label>
        <select
          id="bk-host"
          value={hostId}
          onChange={(e) => {
            setHostId(e.target.value);
            setPicked(null);
            setMonth(null);
            setSlot(null);
          }}
          className={inputCls}
        >
          <option value="">Anyone available</option>
          {hosts.map((h) => (
            <option key={h.id} value={h.id}>
              {h.name}
            </option>
          ))}
        </select>
      </div>
    ) : null;

  // Lengths to choose from: one button per length, above the days.
  const lengthPicker =
    lengths.length > 1 ? (
      <div className="mb-4" data-bk="lengths">
        <p id="bk-lengths" className="mb-2 text-sm font-semibold">How long?</p>
        <div className="flex flex-wrap gap-2" role="group" aria-labelledby="bk-lengths">
          {lengths.map((m) => {
            const on = m === calendar.durationMinutes;
            return (
              <button
                key={m}
                type="button"
                aria-pressed={on}
                onClick={() => {
                  setLength(m);
                  setSlot(null);
                }}
                className={cn("min-h-10 rounded-[min(var(--btn-r,0.75rem),0.875rem)] border px-4 text-sm font-semibold transition", on ? "text-white" : line)}
                style={on ? { backgroundColor: "var(--bp)", borderColor: "var(--bp)" } : undefined}
              >
                {lengthLabel(m)}
              </button>
            );
          })}
        </div>
      </div>
    ) : null;

  const frame = (step: 0 | 1, main: ReactNode) => (
    <div className="asr-bk @container/bk w-full min-w-0 max-w-full text-left" style={style} data-booking-widget>
      <BaseStyle />
      <div className={cn("grid min-w-0 gap-6", info && "@2xl:grid-cols-[minmax(13rem,17rem)_minmax(0,1fr)] @2xl:gap-7")}>
        {panel}
        <div className="@container min-w-0">
          {info ? <Steps at={step} /> : null}
          {main}
        </div>
      </div>
    </div>
  );

  if (slot && reschedule) {
    const move = async () => {
      if (preview) return;
      setBusy(true);
      setError(null);
      try {
        const r = await reschedule(slot.toISOString());
        if (r.ok) {
          setMeetingUrl(typeof r.meetingUrl === "string" && r.meetingUrl.startsWith("https://") ? r.meetingUrl : null);
          setDone(slot);
        } else setError(r.error);
      } catch {
        setError("Couldn't move your booking. Check your connection and try again.");
      } finally {
        setBusy(false);
      }
    };
    return frame(
      1,
      <div className="space-y-4">
        <button type="button" onClick={() => setSlot(null)} className="inline-flex min-h-10 items-center gap-1 text-sm opacity-70 hover:opacity-100">
          <ChevronLeft className="size-4" /> Change time
        </button>
        <p className={cn("rounded-xl border px-4 py-3 text-[15px] font-medium", line)}>{fullFmt.format(slot)}</p>
        {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
        <button type="button" onClick={move} disabled={busy} className="asr-bk-btn inline-flex min-h-12 w-full items-center justify-center gap-2 px-5 font-semibold disabled:opacity-60">
          {busy ? <Loader2 className="size-4 animate-spin" /> : null} Move my booking here
        </button>
      </div>,
    );
  }

  if (slot) {
    return frame(
      1,
      <form onSubmit={submit} className="asr-bk-form space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <button type="button" onClick={() => setSlot(null)} className="inline-flex min-h-10 items-center gap-1 text-sm opacity-70 hover:opacity-100">
            <ChevronLeft className="size-4" /> Change time
          </button>
          {!info ? <p className="text-sm font-medium">{fullFmt.format(slot)}</p> : null}
        </div>
        {info ? <p className={cn("rounded-xl border px-4 py-3 text-[15px] font-medium @2xl/bk:hidden", line)}>{fullFmt.format(slot)}</p> : null}
        <input type="text" name="company_website" tabIndex={-1} autoComplete="off" aria-hidden className="absolute -left-[9999px] h-0 w-0 opacity-0" />
        <div className="grid gap-4 @md:grid-cols-2">
          <label className="block text-sm font-medium">Your name<input key={`n:${prefill?.name ?? ""}`} name="name" required autoComplete="name" defaultValue={prefill?.name || undefined} className={cn(inputCls, "mt-1.5")} /></label>
          <label className="block text-sm font-medium">Email<input key={`e:${prefill?.email ?? ""}`} name="email" type="email" required autoComplete="email" inputMode="email" defaultValue={prefill?.email || undefined} className={cn(inputCls, "mt-1.5")} /></label>
        </div>
        <PhoneInput key={`p:${prefill?.phone ?? ""}`} id="bk-phone" label="Phone (WhatsApp)" inputClassName={inputCls} defaultCountry={countryFromTimeZone(calendar.timezone)} defaultValue={prefill?.phone || undefined} />
        {(calendar.bookingQuestions ?? []).map((q) => (
          <label key={q.id} className="block text-sm font-medium">
            {q.label}
            {q.required ? null : <span className="font-normal opacity-60"> (optional)</span>}
            {q.kind === "choice" ? (
              <select name={`q_${q.id}`} required={q.required} defaultValue={prefill?.answers[q.id] ?? ""} className={cn(inputCls, "mt-1.5")}>
                <option value="" disabled={q.required}>Choose…</option>
                {q.options.map((o) => <option key={o} value={o}>{o}</option>)}
              </select>
            ) : q.kind === "long" ? (
              <textarea name={`q_${q.id}`} required={q.required} rows={3} maxLength={2000} defaultValue={prefill?.answers[q.id]} className={cn(inputCls, "mt-1.5")} />
            ) : (
              <input name={`q_${q.id}`} required={q.required} maxLength={500} defaultValue={prefill?.answers[q.id]} className={cn(inputCls, "mt-1.5")} />
            )}
          </label>
        ))}
        <label className="block text-sm font-medium">Anything we should know?<textarea name="notes" rows={3} className={cn(inputCls, "mt-1.5")} /></label>
        {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
        {error && payPage ? (
          <p className="text-sm">
            <a href={payPage.href} className="font-medium underline underline-offset-2 opacity-80">
              Window not working? Pay on {payPage.name}&apos;s page
            </a>
          </p>
        ) : null}
        {/* Always in reach on a phone: it stays at the bottom of the screen while the questions scroll. */}
        <div className="sticky bottom-0 z-10 -mx-1 px-1 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]" style={{ background: "linear-gradient(to top, var(--bk-solid) 75%, transparent)" }}>
          <button type="submit" disabled={busy} className="asr-bk-btn inline-flex min-h-12 w-full items-center justify-center gap-2 px-5 font-semibold shadow-sm disabled:opacity-60">
            {busy ? <Loader2 className="size-4 animate-spin" /> : null} {calendar.price ? `Continue to payment · ${calendar.price}` : "Confirm booking"}
          </button>
          {calendar.price ? <p className="mt-2 text-center text-xs opacity-60">Your time is held for 30 minutes while you pay. It&apos;s confirmed once the payment goes through.</p> : null}
        </div>
      </form>,
    );
  }

  if (!day || !shownMonth) {
    return frame(
      0,
      <>
        {hostPicker}
        {lengthPicker}
        <p className="rounded-xl bg-current/5 p-6 text-center text-sm opacity-70">
          {chosenHost ? `${chosenHost.name} has no open times right now. Try anyone available, or check back later.` : lengths.length > 1 ? "No times are available for this length right now. Try another length, or check back later." : "No times are available right now. Please check back later."}
        </p>
      </>,
    );
  }

  // The month: Monday first; only days with open times can be picked.
  const [y, m] = shownMonth.split("-").map(Number) as [number, number];
  const lead = (new Date(Date.UTC(y, m - 1, 1)).getUTCDay() + 6) % 7;
  const daysIn = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const today = ymdIn(new Date(), viewerTz);
  const months = [...new Set(dayKeys.map((k) => k.slice(0, 7)))];
  const prevMonth = months.filter((x) => x < shownMonth).at(-1);
  const nextMonth = months.find((x) => x > shownMonth);
  // Another month: its first open day is picked, so the times always belong to the month on screen.
  const go = (to: string | undefined) => {
    if (!to) return;
    setMonth(to);
    setPicked(dayKeys.find((k) => k.startsWith(to)) ?? null);
  };
  const monthName = new Intl.DateTimeFormat("en-IN", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(Date.UTC(y, m - 1, 1)));
  const times = byDay.get(day) ?? [];
  const navBtn = cn("grid size-10 place-items-center rounded-full border transition hover:border-[color:var(--bp)] disabled:pointer-events-none disabled:opacity-30", line);
  return frame(
    0,
    <>
      {hostPicker}
      {lengthPicker}
      <div className="grid min-w-0 gap-6 @xl:grid-cols-[minmax(0,1fr)_11rem]">
      <div className="asr-bk-month min-w-0">
        <div className="mb-3 flex items-center justify-between gap-2">
          <p className="text-base font-semibold">{monthName}</p>
          <div className="flex gap-1.5">
            <button type="button" aria-label="Previous month" disabled={!prevMonth} onClick={() => go(prevMonth)} className={navBtn}>
              <ChevronLeft className="size-4" />
            </button>
            <button type="button" aria-label="Next month" disabled={!nextMonth} onClick={() => go(nextMonth)} className={navBtn}>
              <ChevronRight className="size-4" />
            </button>
          </div>
        </div>
        <div aria-hidden className={cn("grid grid-cols-7 pb-1 text-center text-[11px] font-semibold tracking-wide uppercase", muted)}>
          {WEEKDAYS.map((w) => <span key={w}>{w.slice(0, 2)}</span>)}
        </div>
        <div role="group" aria-label="Days" className="grid grid-cols-7 gap-y-1.5">
          {Array.from({ length: lead }, (_, i) => <span key={`b${i}`} />)}
          {Array.from({ length: daysIn }, (_, i) => {
            const d = i + 1;
            const key = `${shownMonth}-${String(d).padStart(2, "0")}`;
            const slots = byDay.get(key);
            const isToday = key === today;
            if (!slots) {
              return (
                <span key={key} className="relative mx-auto grid size-10 place-items-center text-sm opacity-30 @sm:size-11">
                  {d}
                  {isToday ? <span aria-hidden className="absolute bottom-1.5 size-1 rounded-full bg-current" /> : null}
                </span>
              );
            }
            const on = key === day;
            return (
              <button
                key={key}
                type="button"
                aria-label={dayFmt.format(slots[0]!)}
                aria-pressed={on}
                onClick={() => {
                  setPicked(key);
                  // On a phone the times sit below the month: bring them into view.
                  if (timesRef.current && timesRef.current.getBoundingClientRect().top > window.innerHeight - 120) timesRef.current.scrollIntoView({ block: "start", behavior: "smooth" });
                }}
                className="asr-bk-day relative mx-auto grid size-10 place-items-center text-sm @sm:size-11"
              >
                {d}
                {isToday ? <span aria-hidden className="absolute bottom-1.5 size-1 rounded-full bg-current" /> : null}
              </button>
            );
          })}
        </div>
      </div>
      <div ref={timesRef} className="min-w-0 scroll-mt-4">
        <p className="mb-2.5 text-sm font-semibold">
          {dayLongFmt.format(times[0]!)}
        </p>
        {info ? null : <div className={cn("-mt-1 mb-2 text-sm", muted)}>{tzPicker}</div>}
        {/* The day's times: on wide screens a list that scrolls, with a thin scrollbar in the calendar's colour. */}
        <div className="asr-bk-times asr-bk-scroll grid grid-cols-3 gap-2 @sm:grid-cols-4 @xl:max-h-[var(--bk-times-h,21rem)] @xl:grid-cols-1 @xl:overflow-y-auto @xl:pr-1">
          {times.map((t) => (
            <button key={t.toISOString()} type="button" onClick={() => !preview && setSlot(t)} className="asr-bk-slot">
              {timeFmt.format(t)}
              {seatsLeft(calendar, t) !== null ? <span className="block text-[11px] font-normal opacity-60">{seatsLeft(calendar, t)} left</span> : null}
            </button>
          ))}
        </div>
      </div>
      </div>
    </>,
  );
}
