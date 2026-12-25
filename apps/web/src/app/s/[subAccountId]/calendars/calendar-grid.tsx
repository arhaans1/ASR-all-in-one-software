"use client";

import type { AppointmentSearchRow } from "@asr/core";
import { CALENDAR_VIEWS, colorAt, dropMinute, gridDays, gridOpenMinute, hourLabel, minutesInZone, minuteToHhmm, shiftDate, withParams, type CalendarViewParams } from "@asr/core/appointment-view";
import { addDays, ymdInZone, zonedTimeToUtc } from "@asr/core/availability";
import { Ban, ChevronLeft, ChevronRight } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { useRouter, useSearchParams } from "next/navigation";
import { type DragEvent, useEffect, useMemo, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button, ButtonLink, cn, Select } from "@/components/ui";
import { Dialog } from "@/components/ui/overlay";
import { rescheduleAppointmentAction } from "./actions";
import { AppointmentSheet } from "./appointment-sheet";
import { BlockDetails, blockLabel, BlockTimeButton, type BlockRow } from "./block-time";

const HOUR_PX = 48;
/** Room above midnight so the "12 AM" label isn't cut off under the day headers. */
const TOP_PAD = 10;
/** The week / day grid is never shorter than this, even on a short screen (the page scrolls a little instead). */
const MIN_GRID_PX = 352;
const WEEKDAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

type Placed = { a: AppointmentSearchRow; top: number; height: number; col: number; cols: number };
/** A booking being dragged in the week / day grid: where it was picked up (px below its top) and its length. */
type Drag = { id: string; grab: number; minutes: number };

/** Side-by-side columns for appointments that overlap on one day. */
function layoutDay(list: { a: AppointmentSearchRow; start: number; end: number }[]): Placed[] {
  const sorted = [...list].sort((x, y) => x.start - y.start || y.end - x.end);
  const out: Placed[] = [];
  let cluster: { item: (typeof sorted)[number]; col: number }[] = [];
  let clusterEnd = -1;
  const flush = () => {
    const cols = Math.max(1, ...cluster.map((c) => c.col + 1));
    for (const c of cluster) out.push({ a: c.item.a, top: (c.item.start / 60) * HOUR_PX, height: Math.max(((c.item.end - c.item.start) / 60) * HOUR_PX, 18), col: c.col, cols });
    cluster = [];
  };
  for (const item of sorted) {
    if (cluster.length && item.start >= clusterEnd) flush();
    const colEnds: number[] = [];
    for (const c of cluster) colEnds[c.col] = Math.max(colEnds[c.col] ?? -1, c.item.end);
    let col = colEnds.findIndex((end) => end <= item.start);
    if (col === -1) col = colEnds.length;
    cluster.push({ item, col });
    clusterEnd = Math.max(clusterEnd, item.end);
  }
  if (cluster.length) flush();
  return out;
}

export function CalendarGrid({
  subAccountId,
  tz,
  viewerId,
  rows,
  params,
  calendars,
  users,
  truncated,
  blocks = [],
  manager = false,
}: {
  subAccountId: string;
  tz: string;
  viewerId: string;
  rows: AppointmentSearchRow[];
  params: CalendarViewParams;
  calendars: { id: string; name: string; color?: string | null }[];
  users: { userId: string; name: string }[];
  truncated: boolean;
  /** Blocked-off time in the range shown (docs/CALENDARS.md "Blocking off time"). */
  blocks?: BlockRow[];
  /** Manages the account: blocks any calendar or anyone's time, and removes any block. */
  manager?: boolean;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState<string | null>(null);
  const [openBlock, setOpenBlock] = useState<string | null>(null);
  // Drag a booked appointment to another time (week / day grid); the move is confirmed first.
  const [drag, setDrag] = useState<Drag | null>(null);
  const [hover, setHover] = useState<{ day: string; minute: number } | null>(null);
  const [move, setMove] = useState<{ a: AppointmentSearchRow; day: string; minute: number } | null>(null);
  const [moving, startMove] = useTransition();
  const scroller = useRef<HTMLDivElement>(null);
  const [gridHeight, setGridHeight] = useState<number | null>(null);
  const base = `/s/${subAccountId}/calendars`;
  const { view, date, color } = params;
  const link = (over: Partial<Record<"view" | "date" | "color" | "cal" | "user", string>>) =>
    withParams(base, { tab: "calendar", view, date, color, cal: params.calendarIds.join(","), user: params.user, ...over });

  // On a phone seven day columns are too narrow to read: open on the day view unless a view was picked.
  const search = useSearchParams();
  const pickedView = search.get("view");
  useEffect(() => {
    if (!pickedView && window.matchMedia("(max-width: 639px)").matches) router.replace(link({ view: "day" }));
    // Only when the page opens without a view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickedView]);

  // A calendar's own colour (Settings) wins; the others take the palette by position.
  const calColor = useMemo(() => new Map(calendars.map((c, i) => [c.id, c.color || colorAt(i)])), [calendars]);
  const userIndex = useMemo(() => new Map(users.map((u, i) => [u.userId, i])), [users]);
  const colorOf = (a: AppointmentSearchRow) => (color === "user" ? colorAt(a.assignedUserId ? (userIndex.get(a.assignedUserId) ?? users.length) : -1) : (calColor.get(a.calendarId) ?? colorAt(-1)));

  const days = gridDays(view, date);
  const today = ymdInZone(new Date(), tz);
  const byDay = useMemo(() => {
    const m = new Map<string, { a: AppointmentSearchRow; start: number; end: number }[]>();
    for (const a of rows) {
      const day = ymdInZone(a.startsAt, tz);
      const start = minutesInZone(a.startsAt, tz);
      const end = Math.min(start + Math.max(Math.round((a.endsAt.getTime() - a.startsAt.getTime()) / 60_000), 5), 24 * 60);
      m.set(day, [...(m.get(day) ?? []), { a, start, end }]);
    }
    return m;
  }, [rows, tz]);

  // Blocked time, clipped to each day it covers; the filters apply (a calendar's blocks follow the calendar filter, a
  // person's the person filter).
  const shownBlocks = blocks.filter((b) => (b.calendarId ? !params.calendarIds.length || params.calendarIds.includes(b.calendarId) : !params.user || params.user === b.userId));
  const blocksByDay = useMemo(() => {
    const m = new Map<string, { b: BlockRow; start: number; end: number }[]>();
    for (const b of shownBlocks) {
      for (const d of days) {
        const dayStart = zonedTimeToUtc(d, "00:00", tz).getTime();
        const dayEnd = zonedTimeToUtc(addDays(d, 1), "00:00", tz).getTime();
        const s0 = Math.max(b.startsAt.getTime(), dayStart);
        const e0 = Math.min(b.endsAt.getTime(), dayEnd);
        if (e0 <= s0) continue;
        m.set(d, [...(m.get(d) ?? []), { b, start: Math.round((s0 - dayStart) / 60_000), end: Math.round((e0 - dayStart) / 60_000) }]);
      }
    }
    return m;
    // days changes with view / date; blocks with the data.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocks, params.calendarIds.join(","), params.user, view, date, tz]);
  const openBlockRow = blocks.find((b) => b.id === openBlock) ?? null;

  // The week / day grid fills the rest of the window and scrolls inside itself (day headers stay on top), so the page
  // doesn't scroll as well: one scrollbar. Measured from the page's top, so it doesn't matter where the page is scrolled.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const fit = () => {
      const box = el.getBoundingClientRect();
      const top = box.top + window.scrollY;
      const main = el.closest("main");
      const below = main ? Math.max(0, main.getBoundingClientRect().bottom - box.bottom) : 0;
      setGridHeight(Math.max(MIN_GRID_PX, Math.floor(window.innerHeight - top - below)));
    };
    fit();
    window.addEventListener("resize", fit);
    // Banners and wrapping toolbars above it change size too.
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(fit);
    const main = el.closest("main");
    if (ro && main) ro.observe(main);
    return () => {
      window.removeEventListener("resize", fit);
      ro?.disconnect();
    };
  }, [view]);

  // Open at 8:00 (or the first appointment shown, when earlier); with today shown, an hour before now.
  useEffect(() => {
    if (!scroller.current) return;
    const starts = days.flatMap((d) => (byDay.get(d) ?? []).map((x) => x.start));
    const first = gridOpenMinute(starts, days.includes(today) ? minutesInZone(new Date(), tz) : null);
    scroller.current.scrollTop = Math.max(0, TOP_PAD + (first / 60 - 0.5) * HOUR_PX);
  }, [view, date]);

  const fmtTime = (d: Date) => new Intl.DateTimeFormat("en-IN", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(d);
  const ymdLabel = (ymd: string, opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", ...opts }).format(new Date(`${ymd}T12:00:00Z`));
  const title =
    view === "month"
      ? ymdLabel(date, { month: "long", year: "numeric" })
      : view === "week"
        ? `${ymdLabel(days[0]!, { day: "numeric", month: "short" })} – ${ymdLabel(days[6]!, { day: "numeric", month: "short", year: "numeric" })}`
        : ymdLabel(date, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  const label = (a: AppointmentSearchRow) => a.contactName ?? a.contactEmail ?? a.contactPhone ?? "No contact";
  const faded = (a: AppointmentSearchRow) => a.status === "cancelled" || a.status === "no_show";
  const selectedRow = rows.find((r) => r.id === selected) ?? null;
  const legend = color === "user" ? [...users.map((u, i) => ({ id: u.userId, name: u.name, color: colorAt(i) })), { id: "none", name: "No one assigned", color: colorAt(-1) }] : calendars.map((c) => ({ id: c.id, name: c.name, color: calColor.get(c.id)! }));
  const toggleCal = (id: string) => {
    const set = new Set(params.calendarIds);
    if (set.has(id)) set.delete(id);
    else set.add(id);
    return [...set].join(",");
  };

  const nowMin = minutesInZone(new Date(), tz);

  const lengthOf = (a: AppointmentSearchRow) => Math.max(5, Math.round((a.endsAt.getTime() - a.startsAt.getTime()) / 60_000));
  const endDrag = () => {
    setDrag(null);
    setHover(null);
  };
  const pointerMinute = (e: DragEvent<HTMLElement>, d: Drag) => dropMinute(e.clientY - e.currentTarget.getBoundingClientRect().top, d.grab, HOUR_PX, d.minutes);
  const confirmMove = () =>
    startMove(async () => {
      if (!move) return;
      const res = await rescheduleAppointmentAction(subAccountId, move.a.id, move.day, minuteToHhmm(move.minute));
      if (!res.ok) return void toast.error(res.error);
      toast.success("Appointment moved.");
      setMove(null);
      router.refresh();
    });
  const fmtMinute = (day: string, minute: number) => fmtTime(zonedTimeToUtc(day, minuteToHhmm(minute), tz));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <ButtonLink href={link({ date: shiftDate(view, date, -1) })} variant="secondary" size="icon" aria-label="Previous">
            <ChevronLeft />
          </ButtonLink>
          <ButtonLink href={link({ date: today })} variant="secondary" size="sm">
            Today
          </ButtonLink>
          <ButtonLink href={link({ date: shiftDate(view, date, 1) })} variant="secondary" size="icon" aria-label="Next">
            <ChevronRight />
          </ButtonLink>
          <h2 className="ml-2 text-sm font-semibold text-ink">{title}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <BlockTimeButton subAccountId={subAccountId} today={today} tz={tz} viewerId={viewerId} manager={manager} calendars={calendars} people={users} />
          <Select aria-label="Assigned to" value={params.user} onChange={(e) => router.push(link({ user: e.target.value }))} className="h-8 w-auto py-0 text-xs">
            <option value="">Everyone</option>
            {users.map((u) => (
              <option key={u.userId} value={u.userId}>
                {u.name}
              </option>
            ))}
            <option value="none">No one assigned</option>
          </Select>
          <div className="flex rounded-lg border border-line p-0.5 text-xs" aria-label="Colour by">
            {(["calendar", "user"] as const).map((c) => (
              <Link key={c} href={link({ color: c })} aria-current={c === color ? "true" : undefined} className={cn("rounded-md px-2.5 py-1", c === color ? "bg-surface-muted font-medium text-ink" : "text-muted hover:text-ink")}>
                {c === "calendar" ? "Colour by calendar" : "Colour by user"}
              </Link>
            ))}
          </div>
          <div className="flex rounded-lg border border-line p-0.5 text-xs" role="tablist" aria-label="View">
            {CALENDAR_VIEWS.map((v) => (
              <Link key={v} role="tab" aria-selected={v === view} href={link({ view: v })} className={cn("rounded-md px-2.5 py-1 capitalize", v === view ? "bg-action text-on-action" : "text-muted hover:text-ink")}>
                {v}
              </Link>
            ))}
          </div>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-1.5 text-xs" aria-label={color === "user" ? "People" : "Calendars"}>
        {legend.map((l) =>
          color === "calendar" ? (
            <Link
              key={l.id}
              href={link({ cal: toggleCal(l.id) })}
              title={params.calendarIds.includes(l.id) ? "Remove this filter" : "Show only this calendar (add more to compare)"}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1",
                params.calendarIds.length && !params.calendarIds.includes(l.id) ? "border-line text-muted opacity-60 hover:opacity-100" : "border-line-strong text-ink",
                params.calendarIds.includes(l.id) && "bg-surface-muted font-medium",
              )}
            >
              <span className="size-2.5 rounded-full" style={{ background: l.color }} />
              {l.name}
            </Link>
          ) : (
            <span key={l.id} className="inline-flex items-center gap-1.5 rounded-full border border-line px-2.5 py-1 text-ink">
              <span className="size-2.5 rounded-full" style={{ background: l.color }} />
              {l.name}
            </span>
          ),
        )}
        {params.calendarIds.length && color === "calendar" ? (
          <Link href={link({ cal: "" })} className="px-1.5 text-brand hover:underline">
            Show all calendars
          </Link>
        ) : null}
      </div>

      {view === "month" ? (
        <div className="overflow-x-auto">
          <div className="grid min-w-[44rem] grid-cols-7 gap-px overflow-hidden rounded-xl border border-line bg-line">
            {WEEKDAY_NAMES.map((d) => (
              <div key={d} className="bg-surface-muted px-2 py-1 text-xs font-medium text-muted">
                {d}
              </div>
            ))}
            {days.map((d) => {
              const list = (byDay.get(d) ?? []).sort((x, y) => x.start - y.start);
              const inMonth = d.slice(0, 7) === date.slice(0, 7);
              return (
                <div
                  key={d}
                  data-day={d}
                  className={cn("min-h-28 bg-surface p-1", !inMonth && "bg-surface-muted/60", drag && hover?.day === d && "bg-brand/10 ring-2 ring-brand ring-inset")}
                  onDragOver={(e) => {
                    if (!drag) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = "move";
                    if (hover?.day !== d) setHover({ day: d, minute: 0 });
                  }}
                  onDrop={(e) => {
                    if (!drag) return;
                    e.preventDefault();
                    const a = rows.find((r) => r.id === drag.id);
                    endDrag();
                    // The month view moves a booking to another day at the same time.
                    if (!a || ymdInZone(a.startsAt, tz) === d) return;
                    setMove({ a, day: d, minute: minutesInZone(a.startsAt, tz) });
                  }}
                >
                  <Link href={link({ view: "day", date: d })} className={cn("mb-1 block text-right text-xs hover:underline", d === today ? "font-bold text-brand" : inMonth ? "text-muted" : "text-muted/60")}>
                    {Number(d.slice(8))}
                  </Link>
                  <div className="space-y-0.5">
                    {(blocksByDay.get(d) ?? []).slice(0, 2).map(({ b }) => (
                      <button key={b.id} type="button" onClick={() => setOpenBlock(b.id)} className="flex w-full items-center gap-1 truncate rounded bg-surface-muted px-1 py-0.5 text-left text-xs text-muted hover:text-ink">
                        <Ban className="size-3 shrink-0" aria-hidden />
                        <span className="truncate">{blockLabel(b)}</span>
                      </button>
                    ))}
                    {list.slice(0, 3).map(({ a }) => (
                      <button
                        key={a.id}
                        type="button"
                        onClick={() => setSelected(a.id)}
                        draggable={a.status === "booked"}
                        onDragStart={(e) => {
                          e.dataTransfer.effectAllowed = "move";
                          e.dataTransfer.setData("text/plain", a.id);
                          setDrag({ id: a.id, grab: 0, minutes: lengthOf(a) });
                        }}
                        onDragEnd={endDrag}
                        className={cn("flex w-full items-center gap-1 truncate rounded px-1 py-0.5 text-left text-xs hover:bg-surface-muted", a.status === "booked" && "cursor-grab active:cursor-grabbing", drag?.id === a.id && "opacity-40", faded(a) && "opacity-60", a.status === "cancelled" && "line-through")}
                      >
                        <span className="size-2 shrink-0 rounded-full" style={{ background: colorOf(a) }} />
                        <span className="shrink-0 font-medium text-ink tabular-nums">{fmtTime(a.startsAt)}</span>
                        <span className="truncate text-muted">{label(a)}</span>
                      </button>
                    ))}
                    {list.length > 3 ? (
                      <Link href={link({ view: "day", date: d })} className="block px-1 text-xs font-medium text-brand hover:underline">
                        +{list.length - 3} more
                      </Link>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div
          ref={scroller}
          data-testid="calendar-time-grid"
          className="overflow-auto rounded-xl border border-line bg-surface print:max-h-none! print:overflow-visible"
          style={{ maxHeight: gridHeight ? `${gridHeight}px` : `max(${MIN_GRID_PX}px, calc(100dvh - 16rem))` }}
        >
          <div className={view === "week" ? "min-w-[52rem] sm:min-w-[40rem]" : ""}>
            <div className="sticky top-0 z-30 grid border-b border-line bg-surface" style={{ gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))` }}>
              <div className="sticky left-0 bg-surface" />
              {days.map((d) => (
                <Link key={d} href={link({ view: "day", date: d })} className={cn("border-l border-line px-2 py-1.5 text-xs hover:bg-surface-muted", d === today ? "font-bold text-brand" : "text-muted")}>
                  {ymdLabel(d, { weekday: "short", day: "numeric", month: "short" })}
                </Link>
              ))}
            </div>
            <div style={{ paddingTop: TOP_PAD }}>
              <div className="relative grid" style={{ gridTemplateColumns: `3.5rem repeat(${days.length}, minmax(0, 1fr))`, height: HOUR_PX * 24 }}>
                <div className="sticky left-0 z-[25] bg-surface">
                  {Array.from({ length: 24 }, (_, h) => (
                    <div key={h} className="absolute right-1.5 -translate-y-1/2 text-[10px] whitespace-nowrap text-muted tabular-nums" style={{ top: h * HOUR_PX }}>
                      {hourLabel(h)}
                    </div>
                  ))}
                </div>
                {days.map((d) => (
                  <div
                    key={d}
                    data-day={d}
                    className="relative border-l border-line"
                    onDragOver={(e) => {
                      if (!drag) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = "move";
                      const minute = pointerMinute(e, drag);
                      if (hover?.day !== d || hover.minute !== minute) setHover({ day: d, minute });
                    }}
                    onDrop={(e) => {
                      if (!drag) return;
                      e.preventDefault();
                      const a = rows.find((r) => r.id === drag.id);
                      const minute = pointerMinute(e, drag);
                      endDrag();
                      if (!a || (ymdInZone(a.startsAt, tz) === d && minutesInZone(a.startsAt, tz) === minute)) return;
                      setMove({ a, day: d, minute });
                    }}
                  >
                    {Array.from({ length: 24 }, (_, h) => (
                      <div key={h} className="absolute inset-x-0 border-t border-line/70" style={{ top: h * HOUR_PX }} />
                    ))}
                    {(blocksByDay.get(d) ?? []).map(({ b, start, end }) => (
                      <button
                        key={b.id}
                        type="button"
                        onClick={() => setOpenBlock(b.id)}
                        title={`${blockLabel(b)} · ${fmtTime(b.startsAt)} – ${fmtTime(b.endsAt)}`}
                        className="absolute inset-x-0 overflow-hidden border-y border-line-strong/40 px-1.5 py-0.5 text-left text-[11px] text-muted hover:text-ink"
                        style={{ top: (start / 60) * HOUR_PX, height: Math.max(((end - start) / 60) * HOUR_PX, 14), background: "repeating-linear-gradient(135deg, var(--color-surface-muted, #f3f4f6) 0 6px, transparent 6px 12px)" }}
                      >
                        <span className="inline-flex max-w-full items-center gap-1 truncate rounded bg-surface/80 px-1">
                          <Ban className="size-3 shrink-0" aria-hidden />
                          <span className="truncate">{blockLabel(b)}</span>
                        </span>
                      </button>
                    ))}
                    {drag && hover?.day === d ? (
                      <div
                        data-testid="calendar-drop-preview"
                        className="pointer-events-none absolute inset-x-0.5 z-30 rounded-md border-2 border-dashed border-brand bg-brand/10 px-1.5 py-0.5 text-xs font-medium text-brand"
                        style={{ top: (hover.minute / 60) * HOUR_PX, height: Math.max((drag.minutes / 60) * HOUR_PX, 18) }}
                      >
                        {fmtMinute(d, hover.minute)}
                      </div>
                    ) : null}
                    {d === today ? <div className="absolute inset-x-0 z-10 border-t-2 border-danger" style={{ top: (nowMin / 60) * HOUR_PX }} aria-hidden /> : null}
                    {layoutDay(byDay.get(d) ?? []).map((p) => {
                      const c = colorOf(p.a);
                      return (
                        <button
                          key={p.a.id}
                          type="button"
                          onClick={() => setSelected(p.a.id)}
                          draggable={p.a.status === "booked"}
                          onDragStart={(e) => {
                            e.dataTransfer.effectAllowed = "move";
                            e.dataTransfer.setData("text/plain", p.a.id);
                            setDrag({ id: p.a.id, grab: e.clientY - e.currentTarget.getBoundingClientRect().top, minutes: lengthOf(p.a) });
                          }}
                          onDragEnd={endDrag}
                          title={`${fmtTime(p.a.startsAt)} – ${fmtTime(p.a.endsAt)} · ${label(p.a)} · ${p.a.calendarName}`}
                          className={cn("absolute overflow-hidden rounded-md border-l-4 px-1.5 py-0.5 text-left text-xs shadow-xs hover:z-20 hover:shadow-md", p.a.status === "booked" && "cursor-grab active:cursor-grabbing", drag?.id === p.a.id && "opacity-40", faded(p.a) && "opacity-55", p.a.status === "cancelled" && "line-through")}
                          style={{ top: p.top + 1, height: p.height - 2, left: `calc(${(p.col / p.cols) * 100}% + 2px)`, width: `calc(${100 / p.cols}% - 4px)`, borderLeftColor: c, background: `color-mix(in srgb, ${c} 14%, var(--color-surface, #fff))` }}
                        >
                          <span className="block truncate font-medium text-ink">{label(p.a)}</span>
                          {p.height > 30 ? (
                            <span className="block truncate text-muted">
                              {fmtTime(p.a.startsAt)} · {p.a.calendarName}
                              {p.a.assignedName ? ` · ${p.a.assignedName}` : ""}
                            </span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      <p className="text-xs text-muted">
        Times are in {tz}. {truncated ? "Showing the first 2,000 appointments in this range; filter by calendar or person to see the rest." : ""}
      </p>
      <BlockDetails block={openBlockRow} subAccountId={subAccountId} tz={tz} canRemove={!!openBlockRow && (manager || openBlockRow.userId === viewerId)} onClose={() => setOpenBlock(null)} />
      <Dialog
        open={!!move}
        onOpenChange={(o) => {
          if (!o && !moving) setMove(null);
        }}
        title="Move this booking?"
        description={move ? `${label(move.a)} · ${move.a.calendarName}` : undefined}
      >
        {move ? (
          <div className="space-y-4 text-sm">
            <p className="text-ink">
              From {ymdLabel(ymdInZone(move.a.startsAt, tz), { weekday: "short", day: "numeric", month: "short" })}, {fmtTime(move.a.startsAt)} to{" "}
              <strong>
                {ymdLabel(move.day, { weekday: "short", day: "numeric", month: "short" })}, {fmtMinute(move.day, move.minute)}
              </strong>
              .
            </p>
            <p className="text-muted">They get the rescheduled message, and the event in a connected Google or Outlook calendar (and a Zoom meeting) moves too.</p>
            <div className="flex justify-end gap-2">
              <Button variant="secondary" onClick={() => setMove(null)} disabled={moving}>
                Cancel
              </Button>
              <Button onClick={confirmMove} disabled={moving}>
                {moving ? "Moving…" : "Move"}
              </Button>
            </div>
          </div>
        ) : null}
      </Dialog>
      <AppointmentSheet appt={selectedRow} subAccountId={subAccountId} tz={tz} viewerId={viewerId} onClose={() => setSelected(null)} />
    </div>
  );
}
