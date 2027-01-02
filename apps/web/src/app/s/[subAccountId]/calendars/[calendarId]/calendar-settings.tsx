"use client";

import { WEEKDAYS, weekdayOf, type DateHours, type WeeklyHours } from "@asr/core/availability";
import { APPOINTMENT_COLORS } from "@asr/core/appointment-view";
import { EVENT_TITLE_FIELDS } from "@asr/core/calendar-event-title";
import type { BookingQuestion } from "@asr/db";
import { ArrowDown, ArrowUp, Check, Copy, Loader2, Plus, Trash2, X } from "lucide-react";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Button, Card, CardBody, CardHeader, Input, Label, Select, Textarea } from "@/components/ui";
import { MediaPicker } from "@/components/media-picker";
import { Dialog } from "@/components/ui/overlay";
import { deleteCalendarAction, saveCalendarAction, setCalendarStatusAction } from "../actions";

const DAY_LABEL = { mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const ZONES = ["Asia/Kolkata", "Asia/Dubai", "Asia/Singapore", "Europe/London", "America/New_York", "America/Los_Angeles", "Australia/Sydney"];

type Settings = {
  name: string;
  description: string | null;
  durationMinutes: number;
  slotIntervalMinutes: number;
  bufferMinutes: number;
  /** The gap before each appointment (the page passes the gap after when none is set). */
  bufferBeforeMinutes: number;
  minNoticeMinutes: number;
  maxDaysAhead: number;
  timezone: string;
  weeklyHours: WeeklyHours;
  blockedDates: string[];
  /** Hours that replace the weekly hours on chosen dates ([] = closed that day). */
  dateHours: DateHours;
  /** Extra questions on the booking form. */
  bookingQuestions: BookingQuestion[];
  location: string | null;
  confirmationMessage: string | null;
  /** Free bookings: the https page visitors go to once booked (null = show the confirmation). */
  redirectUrl: string | null;
  tags: string[];
  blockedTags: string[];
  meetingLink: "none" | "google_meet" | "zoom";
  /** "Auto-record meetings": the notetaker joins every booking with a Google Meet link. */
  autoRecordMeetings: boolean;
  /** Paid bookings: the one-time product visitors pay before the booking is confirmed (null = free). */
  productId: string | null;
  /** Group bookings: people who can book the same time (1 = one booking per time). */
  seatsPerSlot: number;
  /** Most bookings a day on the booking page (null = no limit). */
  maxPerDay: number | null;
  /** "Look busy": the share of each day's open times (0 to 50 %) the booking page hides. */
  lookBusyPercent: number;
  /** Lengths to choose from: other lengths visitors can pick, as typed ("60, 90"; empty = only the one). */
  durationOptions: string;
  /** The person on the booking page: name and https photo. */
  hostName: string | null;
  hostPhotoUrl: string | null;
  /** Its colour in the Calendar view, "#rrggbb" (null = the next one in the palette). */
  color: string | null;
  eventTitle: string | null;
  /** "Send calendar invite to the person who booked". */
  inviteBooker: boolean;
  /** Emails that get a copy of every booking as free time, as typed ("a@x.com, b@x.com"). */
  extraInvitees: string;
};

export function CalendarSettings({
  subAccountId,
  calendarId,
  initial,
  status: initialStatus,
  bookingUrl,
  embedUrl,
  meetNote,
  zoomNote,
  notetakerOn,
  products,
}: {
  subAccountId: string;
  calendarId: string;
  initial: Settings;
  status: string;
  bookingUrl: string;
  /** The booking page on the app's address, for the iframe pasted on other sites. */
  embedUrl: string;
  /** Shown under the meeting link choice, e.g. who still needs to connect Google. */
  meetNote: string | null;
  zoomNote: string | null;
  /** The agency turned the meeting notetaker on for this account. */
  notetakerOn: boolean;
  /** Active one-time products the person can see in Payments ("name · price"). */
  products: { id: string; label: string }[];
}) {
  const [s, setS] = useState(initial);
  const eventTitleRef = useRef<HTMLInputElement>(null);
  const [status, setStatus] = useState(initialStatus);
  const [dirty, setDirty] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [pending, start] = useTransition();
  const [newBlocked, setNewBlocked] = useState("");
  const [newDate, setNewDate] = useState("");
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => {
    setS((x) => ({ ...x, [k]: v }));
    setDirty(true);
  };
  const setDay = (day: (typeof WEEKDAYS)[number], ranges: { start: string; end: string }[]) => set("weeklyHours", { ...s.weeklyHours, [day]: ranges });
  const setDate = (ymd: string, ranges: { start: string; end: string }[] | null) => {
    const next = { ...s.dateHours };
    if (ranges) next[ymd] = ranges;
    else delete next[ymd];
    set("dateHours", Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b))));
  };
  const setQuestions = (qs: BookingQuestion[]) => set("bookingQuestions", qs);
  const setQuestion = (i: number, patch: Partial<BookingQuestion>) => setQuestions(s.bookingQuestions.map((q, j) => (j === i ? { ...q, ...patch } : q)));
  const moveQuestion = (i: number, by: number) => {
    const qs = [...s.bookingQuestions];
    const [q] = qs.splice(i, 1);
    qs.splice(i + by, 0, q!);
    setQuestions(qs);
  };
  const newQuestionId = () => Math.random().toString(36).slice(2, 10).padEnd(8, "0");
  const dateLabel = (ymd: string) => new Date(`${ymd}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const num = (k: "durationMinutes" | "slotIntervalMinutes" | "bufferMinutes" | "bufferBeforeMinutes" | "minNoticeMinutes" | "maxDaysAhead" | "seatsPerSlot", label: string, hint?: string) => (
    <div>
      <Label htmlFor={k} hint={hint}>{label}</Label>
      <Input id={k} type="number" min={0} value={s[k]} onChange={(e) => set(k, Number(e.target.value))} />
    </div>
  );
  const save = () =>
    start(async () => {
      // Group calendars don't offer other lengths (the field is hidden for them).
      const res = await saveCalendarAction(subAccountId, calendarId, s.seatsPerSlot > 1 ? { ...s, durationOptions: "" } : s);
      if (!res.ok) return void toast.error(res.error);
      setDirty(false);
      toast.success("Calendar saved.");
    });
  const embed = `<iframe src="${embedUrl}" style="width:100%;min-height:640px;border:0" title="${s.name.replace(/"/g, "&quot;")}"></iframe>`;

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-center gap-3">
        <Input value={s.name} onChange={(e) => set("name", e.target.value)} aria-label="Calendar name" className="h-10 max-w-sm text-base font-semibold" />
        {status === "active" ? <Badge tone="success">Open for booking</Badge> : <Badge>Paused</Badge>}
        <div className="ml-auto flex gap-2">
          <Button
            size="sm"
            variant="secondary"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const next = status === "active" ? "paused" : "active";
                const res = await setCalendarStatusAction(subAccountId, calendarId, next);
                if (res.ok) setStatus(next);
                else toast.error(res.error);
              })
            }
          >
            {status === "active" ? "Pause bookings" : "Resume bookings"}
          </Button>
          <Button size="sm" variant="ghost" className="text-danger" onClick={() => setConfirmDelete(true)}>
            <Trash2 /> Delete
          </Button>
          <Button size="sm" onClick={save} disabled={pending || !dirty}>
            {pending ? <Loader2 className="animate-spin" /> : <Check />} {dirty ? "Save changes" : "Saved"}
          </Button>
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,380px)]">
        <div className="space-y-6">
          <Card>
            <CardHeader title="Weekly hours" description={`Times are in ${s.timezone.replace("_", " ")}. Visitors see them in their own time zone.`} />
            <ul className="divide-y divide-line">
              {WEEKDAYS.map((day) => {
                const ranges = s.weeklyHours[day] ?? [];
                return (
                  <li key={day} className="flex flex-wrap items-start gap-x-3 gap-y-2 px-5 py-3">
                    <label className="flex w-full items-center gap-2 pt-1.5 text-sm font-medium text-ink sm:w-32">
                      <input type="checkbox" checked={ranges.length > 0} onChange={(e) => setDay(day, e.target.checked ? [{ start: "10:00", end: "18:00" }] : [])} className="size-4 accent-brand" />
                      {DAY_LABEL[day]}
                    </label>
                    <div className="flex-1 space-y-2">
                      {ranges.length === 0 ? <p className="pt-1.5 text-sm text-muted">Closed</p> : null}
                      {ranges.map((r, i) => (
                        <div key={i} className="flex items-center gap-1.5 sm:gap-2">
                          <Input type="time" value={r.start} aria-label={`${DAY_LABEL[day]} from`} onChange={(e) => setDay(day, ranges.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} className="min-w-0 flex-1 px-2 sm:w-36 sm:flex-none sm:px-3" />
                          <span className="text-muted">–</span>
                          <Input type="time" value={r.end} aria-label={`${DAY_LABEL[day]} until`} onChange={(e) => setDay(day, ranges.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} className="min-w-0 flex-1 px-2 sm:w-36 sm:flex-none sm:px-3" />
                          <button type="button" aria-label="Remove time range" className="shrink-0 rounded p-1 text-muted hover:text-danger" onClick={() => setDay(day, ranges.filter((_, j) => j !== i))}>
                            <X className="size-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                    {ranges.length > 0 && ranges.length < 4 ? (
                      <button type="button" onClick={() => setDay(day, [...ranges, { start: "16:00", end: "18:00" }])} className="pt-1.5 text-sm text-brand hover:underline">
                        <Plus className="inline size-3.5" /> Add hours
                      </button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card>
            <CardHeader
              title="Date-specific hours"
              description="Different hours on particular dates, like a late evening or a half day. They replace the weekly hours on that date only. For a full day off, use Days off below."
            />
            <ul className="divide-y divide-line">
              {Object.entries(s.dateHours).map(([ymd, ranges]) => (
                <li key={ymd} className="flex flex-wrap items-start gap-x-3 gap-y-2 px-5 py-3">
                  <div className="w-full pt-1.5 text-sm font-medium text-ink sm:w-40">
                    {dateLabel(ymd)}
                    <label className="mt-1 flex items-center gap-2 text-xs font-normal text-muted">
                      <input type="checkbox" checked={ranges.length > 0} onChange={(e) => setDate(ymd, e.target.checked ? [{ start: "10:00", end: "18:00" }] : [])} className="size-3.5 accent-brand" />
                      Open
                    </label>
                  </div>
                  <div className="flex-1 space-y-2">
                    {ranges.length === 0 ? <p className="pt-1.5 text-sm text-muted">Closed</p> : null}
                    {ranges.map((r, i) => (
                      <div key={i} className="flex items-center gap-1.5 sm:gap-2">
                        <Input type="time" value={r.start} aria-label={`${dateLabel(ymd)} from`} onChange={(e) => setDate(ymd, ranges.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)))} className="min-w-0 flex-1 px-2 sm:w-36 sm:flex-none sm:px-3" />
                        <span className="text-muted">–</span>
                        <Input type="time" value={r.end} aria-label={`${dateLabel(ymd)} until`} onChange={(e) => setDate(ymd, ranges.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)))} className="min-w-0 flex-1 px-2 sm:w-36 sm:flex-none sm:px-3" />
                        <button type="button" aria-label="Remove time range" className="shrink-0 rounded p-1 text-muted hover:text-danger" onClick={() => setDate(ymd, ranges.filter((_, j) => j !== i))}>
                          <X className="size-4" />
                        </button>
                      </div>
                    ))}
                    {ranges.length > 0 && ranges.length < 4 ? (
                      <button type="button" onClick={() => setDate(ymd, [...ranges, { start: "16:00", end: "18:00" }])} className="text-sm text-brand hover:underline">
                        <Plus className="inline size-3.5" /> Add hours
                      </button>
                    ) : null}
                  </div>
                  <button type="button" aria-label={`Remove ${dateLabel(ymd)}`} onClick={() => setDate(ymd, null)} className="rounded p-1.5 text-muted hover:text-danger">
                    <Trash2 className="size-4" />
                  </button>
                </li>
              ))}
              <li className="flex flex-wrap items-center gap-2 px-5 py-3">
                <Input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} className="w-40" aria-label="Date with different hours" />
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={!newDate || newDate in s.dateHours}
                  onClick={() => {
                    // Start from that weekday's usual hours.
                    const usual = s.weeklyHours[weekdayOf(newDate)] ?? [];
                    setDate(newDate, usual.length ? usual.map((r) => ({ ...r })) : [{ start: "10:00", end: "18:00" }]);
                    setNewDate("");
                  }}
                >
                  <Plus /> Add date
                </Button>
              </li>
            </ul>
          </Card>

          <Card>
            <CardHeader title="Booking rules" />
            <CardBody className="grid gap-4 sm:grid-cols-2">
              {num("durationMinutes", "Appointment length", "minutes")}
              {num("slotIntervalMinutes", "Start times every", "minutes")}
              {num("bufferBeforeMinutes", "Gap before each appointment", "minutes kept free")}
              {num("bufferMinutes", "Gap after each appointment", "minutes kept free")}
              {num("minNoticeMinutes", "Minimum notice", "minutes")}
              {num("maxDaysAhead", "Bookable up to", "days ahead")}
              <div>
                {num("seatsPerSlot", "People per time", "1 = one booking per time")}
                <p className="mt-1 text-xs text-muted">
                  {s.seatsPerSlot > 1
                    ? `A group or class: up to ${s.seatsPerSlot} people can book the same time. The booking page shows the seats left. Put one shared meeting link in Location.`
                    : "Set more than 1 for a group or class (one-person calendars only)."}
                </p>
              </div>
              {s.seatsPerSlot > 1 ? null : (
                <div>
                  <Label htmlFor="durationOptions" hint="optional">Other lengths visitors can pick</Label>
                  <Input
                    id="durationOptions"
                    inputMode="numeric"
                    placeholder="e.g. 60, 90"
                    value={s.durationOptions}
                    onChange={(e) => set("durationOptions", e.target.value)}
                  />
                  <p className="mt-1 text-xs text-muted">
                    Minutes, separated by commas (up to 4). The booking page then asks how long, with {s.durationMinutes} min chosen first, and shows the times that fit.
                  </p>
                </div>
              )}
              <div>
                <Label htmlFor="maxPerDay" hint="empty = no limit">Most bookings a day</Label>
                <Input
                  id="maxPerDay"
                  type="number"
                  min={1}
                  max={100}
                  placeholder="No limit"
                  value={s.maxPerDay ?? ""}
                  onChange={(e) => set("maxPerDay", e.target.value === "" ? null : Number(e.target.value))}
                />
                <p className="mt-1 text-xs text-muted">
                  {s.maxPerDay
                    ? `Once a day has ${s.maxPerDay} booking${s.maxPerDay === 1 ? "" : "s"}, the booking page shows no more times that day. You can still book over it yourself.`
                    : "Leave empty to take as many bookings a day as your hours allow."}
                </p>
              </div>
              {s.seatsPerSlot > 1 ? null : (
                <div>
                  <Label htmlFor="lookBusyPercent" hint="0 = off, up to 50 %">Look busy</Label>
                  <Input
                    id="lookBusyPercent"
                    type="number"
                    min={0}
                    max={50}
                    step={5}
                    value={s.lookBusyPercent}
                    onChange={(e) => set("lookBusyPercent", e.target.value === "" ? 0 : Number(e.target.value))}
                  />
                  <p className="mt-1 text-xs text-muted">
                    {s.lookBusyPercent > 0
                      ? `The booking page hides about ${s.lookBusyPercent} % of each day's open times, always the same ones, so your calendar looks in demand. Hidden times stay free; you can still book them yourself.`
                      : "Hide a share of each day's open times so your calendar looks in demand."}
                  </p>
                </div>
              )}
              <div>
                <Label htmlFor="tz">Time zone</Label>
                <Select id="tz" value={s.timezone} onChange={(e) => set("timezone", e.target.value)}>
                  {[...new Set([s.timezone, ...ZONES])].map((z) => (
                    <option key={z} value={z}>{z.replace("_", " ")}</option>
                  ))}
                </Select>
              </div>
              <div className="sm:col-span-2">
                <Label hint="holidays, leave">Days off</Label>
                <div className="flex flex-wrap items-center gap-2">
                  {s.blockedDates.map((d) => (
                    <span key={d} className="inline-flex items-center gap-1 rounded-full bg-surface-muted px-2.5 py-1 text-xs">
                      {d}
                      <button type="button" aria-label={`Remove ${d}`} onClick={() => set("blockedDates", s.blockedDates.filter((x) => x !== d))}><X className="size-3" /></button>
                    </span>
                  ))}
                  <Input type="date" value={newBlocked} onChange={(e) => setNewBlocked(e.target.value)} className="w-40" aria-label="Add a day off" />
                  <Button type="button" size="sm" variant="secondary" disabled={!newBlocked} onClick={() => { set("blockedDates", [...new Set([...s.blockedDates, newBlocked])].sort()); setNewBlocked(""); }}>
                    Add
                  </Button>
                </div>
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="Details" />
            <CardBody className="space-y-4">
              <div>
                <Label htmlFor="desc" hint="optional">Description on the booking page</Label>
                <Textarea id="desc" rows={2} value={s.description ?? ""} onChange={(e) => set("description", e.target.value || null)} />
              </div>
              <div className="grid gap-3 sm:grid-cols-[auto_minmax(0,1fr)] sm:items-start">
                {s.hostPhotoUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={s.hostPhotoUrl} alt="" className="size-14 rounded-full object-cover ring-1 ring-border" />
                ) : (
                  <span aria-hidden className="grid size-14 place-items-center rounded-full bg-muted/10 text-xs text-muted">Photo</span>
                )}
                <div className="space-y-2">
                  <div>
                    <Label htmlFor="host-name" hint="optional">Host on the booking page</Label>
                    <Input id="host-name" maxLength={120} value={s.hostName ?? ""} onChange={(e) => set("hostName", e.target.value || null)} placeholder="Dr. Priya Sharma" />
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input id="host-photo" type="url" inputMode="url" aria-label="Host photo link" className="min-w-0 flex-1 basis-48" value={s.hostPhotoUrl ?? ""} onChange={(e) => set("hostPhotoUrl", e.target.value.trim() || null)} placeholder="https://… photo link" />
                    <MediaPicker onPick={(url) => set("hostPhotoUrl", url)} />
                    {s.hostPhotoUrl ? (
                      <Button type="button" size="sm" variant="ghost" onClick={() => set("hostPhotoUrl", null)}>
                        Remove photo
                      </Button>
                    ) : null}
                  </div>
                  <p className="text-xs text-muted">Shown with the description beside the times, so visitors see who they&apos;ll meet. A square photo works best.</p>
                </div>
              </div>
              <fieldset>
                <legend className="mb-1.5 text-sm font-medium text-ink">Colour in the Calendar view</legend>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    aria-pressed={!s.color}
                    onClick={() => set("color", null)}
                    className={`h-8 rounded-full border px-3 text-xs ${!s.color ? "border-ink font-medium text-ink" : "border-line text-muted hover:text-ink"}`}
                  >
                    Automatic
                  </button>
                  {APPOINTMENT_COLORS.map((c) => (
                    <button
                      key={c}
                      type="button"
                      aria-label={`Colour ${c}`}
                      aria-pressed={s.color === c}
                      onClick={() => set("color", c)}
                      className={`grid size-8 place-items-center rounded-full ring-offset-2 ring-offset-surface ${s.color === c ? "ring-2 ring-ink" : ""}`}
                      style={{ background: c }}
                    >
                      {s.color === c ? <Check aria-hidden className="size-4 text-white" /> : null}
                    </button>
                  ))}
                  <label className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-line px-2 text-xs text-muted hover:text-ink">
                    <input
                      type="color"
                      aria-label="Pick any colour"
                      className="size-5 cursor-pointer rounded-full border-0 bg-transparent p-0"
                      value={s.color ?? "#64748b"}
                      onChange={(e) => set("color", e.target.value.toLowerCase())}
                    />
                    Other
                  </label>
                </div>
                <p className="mt-1 text-xs text-muted">Its bookings show in this colour when the Calendar view is coloured by calendar. Automatic gives it the next colour in the list.</p>
              </fieldset>
              <div>
                <Label htmlFor="loc" hint="address, phone or video link">Location</Label>
                <Input id="loc" value={s.location ?? ""} onChange={(e) => set("location", e.target.value || null)} placeholder="Google Meet link, clinic address…" />
              </div>
              <div>
                <Label htmlFor="meet">Video meeting</Label>
                <Select id="meet" value={s.meetingLink} onChange={(e) => set("meetingLink", e.target.value as Settings["meetingLink"])}>
                  <option value="none">No automatic meeting link</option>
                  <option value="google_meet">Google Meet link for every booking</option>
                  <option value="zoom">Zoom link for every booking</option>
                </Select>
                <p className="mt-1 text-xs text-muted">
                  {s.meetingLink === "google_meet"
                    ? (meetNote ?? "The link is made in the host's Google Calendar and added to the event, the booking confirmation page and messages ({{meeting_link}}).")
                    : s.meetingLink === "zoom"
                      ? (zoomNote ?? "The meeting is made in the host's own Zoom account; the join link goes on the confirmation page, in messages ({{meeting_link}}) and the calendar event. Only the host sees the start link.")
                      : "Hosts connect Google or Zoom under My profile → Calendar."}
                </p>
                <label className="mt-3 flex cursor-pointer items-start gap-2.5">
                  <input type="checkbox" role="switch" aria-describedby="auto-record-hint" checked={s.autoRecordMeetings && notetakerOn} disabled={!notetakerOn} onChange={(e) => set("autoRecordMeetings", e.target.checked)} className="mt-0.5 size-4 accent-brand" />
                  <span className="text-sm font-medium text-ink">Auto-record meetings</span>
                </label>
                <p id="auto-record-hint" className="mt-1 pl-6.5 text-xs text-muted">
                  {notetakerOn ? null : "The notetaker is off for this account; your agency can turn it on. "}
                  The notetaker joins every booking that has a Google Meet link, then puts the recording, transcript and summary under the contact&apos;s Call Recordings. It follows bookings that move or are canceled.
                  {s.autoRecordMeetings && s.meetingLink === "zoom" ? " Zoom meetings aren't recorded." : ""}
                </p>
              </div>
              <div>
                <Label htmlFor="event-title" hint="optional">Event title in connected calendars</Label>
                <Input
                  ref={eventTitleRef}
                  id="event-title"
                  maxLength={200}
                  value={s.eventTitle ?? ""}
                  onChange={(e) => set("eventTitle", e.target.value || null)}
                  placeholder={`${s.name || "Calendar"}: {{contact.name}}`}
                />
                <div role="group" aria-label="Add a field to the event title" className="mt-1.5 flex flex-wrap gap-1.5">
                  {EVENT_TITLE_FIELDS.map((f) => (
                    <button
                      key={f.key}
                      type="button"
                      onClick={() => {
                        set("eventTitle", `${(s.eventTitle ?? "").trimEnd()} {{${f.key}}}`.trim().slice(0, 200));
                        // Back to the box, typing on after the field.
                        requestAnimationFrame(() => {
                          const el = eventTitleRef.current;
                          el?.focus();
                          el?.setSelectionRange(el.value.length, el.value.length);
                        });
                      }}
                      className="rounded-full border border-line px-2 py-0.5 text-xs text-muted hover:text-ink"
                    >
                      + {f.label}
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-xs text-muted">
                  The title of the event in the host&apos;s Google or Outlook calendar, and of the Zoom meeting. Empty gives &quot;{s.name || "Calendar"}: contact&apos;s name&quot;.
                </p>
              </div>
              <div>
                <label className="flex cursor-pointer items-start gap-2.5">
                  <input type="checkbox" role="switch" aria-describedby="invite-booker-hint" checked={s.inviteBooker} onChange={(e) => set("inviteBooker", e.target.checked)} className="mt-0.5 size-4 accent-brand" />
                  <span className="text-sm font-medium text-ink">Send calendar invite to the person who booked</span>
                </label>
                <p id="invite-booker-hint" className="mt-1 pl-6.5 text-xs text-muted">
                  Google or Outlook emails them an invite with the time and meeting link, and updates it when the booking moves, changes host or is cancelled. Needs the host&apos;s calendar connected. They see the event&apos;s title and location.
                </p>
              </div>
              <div>
                <Label htmlFor="extra-invitees" hint="optional">Extra invitees</Label>
                <Input id="extra-invitees" value={s.extraInvitees} onChange={(e) => set("extraInvitees", e.target.value)} placeholder="owner@business.com, manager@business.com" aria-describedby="extra-invitees-hint" />
                <p id="extra-invitees-hint" className="mt-1 text-xs text-muted">
                  Up to 20 emails, separated by commas. They get every booking on this calendar in their own calendar, marked as free, so it never blocks their availability.
                </p>
              </div>
              <div>
                <Label htmlFor="price" hint="optional">Payment</Label>
                <Select id="price" value={s.productId ?? ""} onChange={(e) => set("productId", e.target.value || null)}>
                  <option value="">Free: no payment</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>
                      Paid with {p.label}
                    </option>
                  ))}
                  {s.productId && !products.some((p) => p.id === s.productId) ? <option value={s.productId}>The current product (not active or not visible to you)</option> : null}
                </Select>
                <p className="mt-1 text-xs text-muted">
                  {s.productId
                    ? "Visitors pay on your Razorpay or Stripe page before the booking is confirmed. The time is held for 30 minutes, then given back if they haven't paid. Booking messages, the calendar event and automations start once it's paid."
                    : "Pick a one-time product from Payments to charge for bookings."}
                </p>
              </div>
              <div>
                <Label htmlFor="conf" hint="optional">Message after booking</Label>
                <Textarea id="conf" rows={2} value={s.confirmationMessage ?? ""} onChange={(e) => set("confirmationMessage", e.target.value || null)} placeholder="Please arrive 10 minutes early." />
              </div>
              <div>
                <Label htmlFor="redirect" hint="optional">Page after booking</Label>
                <Input id="redirect" type="url" inputMode="url" value={s.redirectUrl ?? ""} onChange={(e) => set("redirectUrl", e.target.value.trim() || null)} placeholder="https://example.com/thank-you" />
                <p className="mt-1 text-xs text-muted">
                  {s.productId
                    ? "Paid bookings go to the payment page, then to the product's own page after paying (set it in Payments)."
                    : "Visitors go to this page once booked, instead of seeing the message above. Leave empty to show the message. On a funnel page, they go to the funnel's next step instead (e.g. its thank-you page)."}
                </p>
              </div>
              <div>
                <Label htmlFor="tags" hint="comma-separated">Tag contacts who book</Label>
                <Input id="tags" defaultValue={s.tags.join(", ")} onBlur={(e) => set("tags", [...new Set(e.target.value.split(",").map((t) => t.trim()).filter(Boolean))])} />
              </div>
              <div>
                <Label htmlFor="blocked" hint="comma-separated, optional">Don't allow online booking for contacts tagged</Label>
                <Input id="blocked" defaultValue={s.blockedTags.join(", ")} placeholder="disqualified" onBlur={(e) => set("blockedTags", [...new Set(e.target.value.split(",").map((t) => t.trim()).filter(Boolean))])} />
                <p className="mt-1 text-xs text-muted">Use the tag your forms add to disqualified leads.</p>
              </div>
            </CardBody>
          </Card>

          <Card>
            <CardHeader
              title="Booking questions"
              description="Extra questions on the booking form, after name, email and phone. The answers are on the appointment and in the contact's notes."
            />
            <ul className="divide-y divide-line">
              {s.bookingQuestions.map((q, i) => (
                <li key={q.id} className="space-y-2 px-5 py-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Input value={q.label} maxLength={200} onChange={(e) => setQuestion(i, { label: e.target.value })} placeholder="What would you like help with?" aria-label="Question" className="min-w-48 flex-1" />
                    <Select value={q.kind} onChange={(e) => setQuestion(i, { kind: e.target.value as BookingQuestion["kind"] })} aria-label="Answer type" className="w-44">
                      <option value="text">Short answer</option>
                      <option value="long">Long answer</option>
                      <option value="choice">Pick from a list</option>
                    </Select>
                    <label className="flex items-center gap-1.5 text-sm text-ink">
                      <input type="checkbox" checked={q.required} onChange={(e) => setQuestion(i, { required: e.target.checked })} className="size-4 accent-brand" /> Required
                    </label>
                    <div className="ml-auto flex items-center">
                      <button type="button" aria-label="Move up" disabled={i === 0} onClick={() => moveQuestion(i, -1)} className="rounded p-1.5 text-muted hover:text-ink disabled:opacity-30"><ArrowUp className="size-4" /></button>
                      <button type="button" aria-label="Move down" disabled={i === s.bookingQuestions.length - 1} onClick={() => moveQuestion(i, 1)} className="rounded p-1.5 text-muted hover:text-ink disabled:opacity-30"><ArrowDown className="size-4" /></button>
                      <button type="button" aria-label="Remove question" onClick={() => setQuestions(s.bookingQuestions.filter((_, j) => j !== i))} className="rounded p-1.5 text-muted hover:text-danger"><Trash2 className="size-4" /></button>
                    </div>
                  </div>
                  {q.kind === "choice" ? (
                    <Input
                      key={`${q.id}-opts`}
                      defaultValue={q.options.join(", ")}
                      onBlur={(e) => setQuestion(i, { options: [...new Set(e.target.value.split(",").map((o) => o.trim()).filter(Boolean))] })}
                      placeholder="Choices, comma-separated: Braces, Whitening, Check-up"
                      aria-label="Choices"
                    />
                  ) : null}
                </li>
              ))}
              <li className="px-5 py-3">
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={s.bookingQuestions.length >= 10}
                  onClick={() => setQuestions([...s.bookingQuestions, { id: newQuestionId(), label: "", kind: "text", required: false, options: [] }])}
                >
                  <Plus /> Add question
                </Button>
              </li>
            </ul>
          </Card>
        </div>

        <Card className="h-fit lg:sticky lg:top-6">
          <CardHeader title="Share" description={dirty ? "Save first so visitors see your changes." : "Share the link, embed it, or add a Booking section to a page."} />
          <CardBody className="space-y-3">
            <CopyRow label="Booking link" value={bookingUrl} />
            <CopyRow label="Embed code" value={embed} />
            <a href={bookingUrl} target="_blank" rel="noreferrer" className="inline-block text-sm font-medium text-brand hover:underline">Open booking page →</a>
          </CardBody>
        </Card>
      </div>

      <Dialog open={confirmDelete} onOpenChange={setConfirmDelete} title="Delete this calendar?" description="Its appointments are deleted too. Contacts stay.">
        <ActionForm action={deleteCalendarAction.bind(null, subAccountId, calendarId)}>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setConfirmDelete(false)}>Cancel</Button>
            <SubmitButton variant="danger">Delete calendar</SubmitButton>
          </div>
        </ActionForm>
      </Dialog>
    </div>
  );
}

function CopyRow({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-muted">{label}</label>
      <div className="flex gap-2">
        <input id={id} readOnly value={value} onFocus={(e) => e.currentTarget.select()} className="h-9 min-w-0 flex-1 rounded-lg border border-line bg-surface-muted px-2 font-mono text-xs text-ink" />
        <Button type="button" size="sm" variant="secondary" onClick={async () => { await navigator.clipboard.writeText(value); setCopied(true); setTimeout(() => setCopied(false), 1500); }}>
          {copied ? <Check /> : <Copy />} {copied ? "Copied" : "Copy"}
        </Button>
      </div>
    </div>
  );
}
