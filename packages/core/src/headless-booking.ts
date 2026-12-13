import { availableSlots, bookingLengths, collectiveAvailableSlots, teamAvailableSlots, ymdInZone, type AvailabilitySettings, type Busy, type WeeklyHours } from "./availability";
import type { BookingQuestion } from "@asr/db";
import { questionInputName } from "./booking-prefill";
import { normName } from "./input-names";

export { questionInputName };

/**
 * Booking from your own page design (docs/CUSTOM-PAGES.md "Booking from your own design"): the open times as data
 * (`GET /api/book/<calendar>/slots`), a booking by the page's own input names (`POST /api/book/<calendar>`), and the
 * booking script that wires a `<form data-asr-booking>` to both (booking-script.ts). Browser-safe except where noted.
 */

export type SlotCalendar = AvailabilitySettings & {
  kind: "single" | "round_robin" | "collective";
  busy: [string, string][];
  team: { id: string; weeklyHours: WeeklyHours; busy: [string, string][] }[];
};

/** Open times grouped by date in `timeZone` (the visitor's or the calendar's), soonest first. */
export function slotDays(cal: SlotCalendar, timeZone: string, opts: { days?: number; now?: Date } = {}): { date: string; times: string[] }[] {
  const toBusy = (list: [string, string][]): Busy[] => list.map(([s, e]) => ({ start: new Date(s), end: new Date(e) }));
  const busy = toBusy(cal.busy);
  const team = cal.team.map((m) => ({ id: m.id, weeklyHours: m.weeklyHours, busy: toBusy(m.busy) }));
  const now = opts.now ?? new Date();
  const slots = cal.kind === "collective" ? collectiveAvailableSlots(cal, team, busy, now, opts.days) : team.length ? teamAvailableSlots(cal, team, busy, now, opts.days) : availableSlots(cal, busy, now, opts.days);
  const byDay = new Map<string, string[]>();
  for (const t of [...slots.values()].flat().sort((a, b) => a.getTime() - b.getTime())) {
    const day = ymdInZone(t, timeZone);
    byDay.set(day, [...(byDay.get(day) ?? []), t.toISOString()]);
  }
  return [...byDay.entries()].sort(([a], [b]) => (a < b ? -1 : 1)).map(([date, times]) => ({ date, times }));
}

/** A time zone the browser sent, if it's a real one. */
export function checkTimeZone(tz: unknown): string | null {
  if (typeof tz !== "string" || tz.length > 64) return null;
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}


/** Answers by question id, from answers the page sent by question id or by input name. Unknown names are left out. */
export function bookingAnswersByName(questions: Pick<BookingQuestion, "id" | "label">[], raw: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const text = (v: unknown) => (Array.isArray(v) ? v.map(String).join(", ") : String(v ?? "")).slice(0, 4000);
  const given = new Map(Object.entries(raw).slice(0, 40).map(([k, v]) => [normName(k), v]));
  for (const q of questions) {
    for (const key of [q.id, questionInputName(q)]) {
      if (given.has(key)) {
        out[q.id] = text(given.get(key));
        break;
      }
    }
  }
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** A starting `<form data-asr-booking>` for a calendar: contact inputs, its questions by input name and the time picker. */
export function bookingFormSnippet(cal: { id: string; bookingQuestions: BookingQuestion[]; durationMinutes?: number; durationOptions?: number[] | null }, origin: string): string {
  // Lengths to choose from: a select that reloads the times (booking.js) and books the length picked.
  const lengths = cal.durationMinutes ? bookingLengths({ durationMinutes: cal.durationMinutes, durationOptions: cal.durationOptions }) : [];
  const lengthPicker =
    lengths.length > 1
      ? [`  <label>How long?\n    <select name="duration_minutes">${lengths.map((m) => `<option value="${m}"${m === cal.durationMinutes ? " selected" : ""}>${m} min</option>`).join("")}</select>\n  </label>`]
      : [];
  const qs = cal.bookingQuestions.map((q) => {
    const name = questionInputName(q);
    const req = q.required ? " required" : "";
    if (q.kind === "choice")
      return `  <label>${esc(q.label)}\n    <select name="${name}"${req}><option value="">Choose…</option>${q.options.map((o) => `<option>${esc(o)}</option>`).join("")}</select>\n  </label>`;
    if (q.kind === "long") return `  <label>${esc(q.label)}\n    <textarea name="${name}"${req}></textarea>\n  </label>`;
    return `  <label>${esc(q.label)}\n    <input name="${name}"${req}>\n  </label>`;
  });
  return [
    `<script src="${origin}/booking.js" defer></script>`,
    `<form data-asr-booking="${cal.id}">`,
    ...lengthPicker,
    `  <div data-asr-slots></div>`,
    `  <div data-asr-hide-if-known>`,
    `    <input name="name" placeholder="Your name" required>`,
    `    <input name="email" type="email" placeholder="Email" required>`,
    `    <input name="phone" type="tel" placeholder="WhatsApp number">`,
    `  </div>`,
    ...qs,
    `  <div data-asr-error=""></div>`,
    `  <button type="submit">Book my call</button>`,
    `  <div data-asr-success hidden>You're booked! <a data-asr-manage href="#">Change or cancel</a></div>`,
    `</form>`,
  ].join("\n");
}

