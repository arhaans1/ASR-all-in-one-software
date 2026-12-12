"use client";

import { addToCalendarLinks, readBookedTime, type BookedTime } from "@asr/core/booked-time";
import { CalendarCheck, Download } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "../ui/cn";
import { zoneLabel } from "./time-zone-picker";

/**
 * The booked time on the page after a booking (docs/CALENDARS.md "Booking calendar in a funnel"): a funnel's thank-you page
 * reached with ?asr_booked= shows when, in the visitor's own time zone, with Add to calendar links. Read in the browser
 * after the page loads, so cached pages show it too and nothing differs while hydrating.
 */
export function BookedTimeCard({ color, dark }: { color: string; dark: boolean }) {
  const [booked, setBooked] = useState<BookedTime | null>(null);
  const [tz, setTz] = useState("Asia/Kolkata");
  useEffect(() => {
    setBooked(readBookedTime(window.location.search));
    setTz(Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Kolkata");
  }, []);
  if (!booked) return null;
  const day = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: tz }).format(booked.start);
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: tz });
  const links = addToCalendarLinks({ id: `b${Math.floor(booked.start.getTime() / 1000)}`, name: booked.name, start: booked.start, end: booked.end });
  const chip = cn("inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl border px-3.5 text-sm font-medium transition", dark ? "border-white/20 hover:bg-white/10" : "border-black/12 hover:bg-black/5");
  return (
    <div className="px-4 pt-6 sm:pt-8" data-booked-time="">
      <div role="status" className={cn("mx-auto flex max-w-xl flex-col gap-4 rounded-2xl p-5 sm:flex-row sm:items-center", dark ? "bg-white/8 ring-1 ring-white/15" : "bg-white shadow-sm ring-1 ring-black/8")}>
        <span className="grid size-12 shrink-0 place-items-center rounded-full" style={{ backgroundColor: `color-mix(in srgb, ${color} 15%, transparent)`, color }}>
          <CalendarCheck className="size-6" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-xs font-semibold tracking-wide uppercase opacity-60">Your booking</p>
          <p className="font-semibold break-words">{booked.name}</p>
          <p className="text-[15px]">
            {day}, {time.format(booked.start)} – {time.format(booked.end)} <span className="opacity-60">({zoneLabel(tz)})</span>
          </p>
          <div className="mt-3 flex flex-wrap gap-2" aria-label="Add to calendar">
            <a href={links.google} target="_blank" rel="noopener noreferrer" className={chip} aria-label="Add to Google Calendar">Google</a>
            <a href={links.outlook} target="_blank" rel="noopener noreferrer" className={chip} aria-label="Add to Outlook">Outlook</a>
            <a href={links.ics} download="booking.ics" className={chip} aria-label="Download for Apple Calendar (.ics)"><Download className="size-3.5" /> Apple</a>
          </div>
        </div>
      </div>
    </div>
  );
}
