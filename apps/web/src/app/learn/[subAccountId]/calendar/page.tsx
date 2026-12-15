import { googleCalendarLink, isEventLink, outlookCalendarLink, repeatLabel, studentEvents } from "@asr/core";
import type { CSSProperties } from "react";
import { CalendarDays, MapPin, Repeat, Video } from "lucide-react";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { AddToCalendar } from "../_ui/add-to-calendar";
import { EmptyState, PageTitle } from "../_ui/ui";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { LinkedText } from "@/components/linked-text";

export const dynamic = "force-dynamic";
export const metadata = { title: "Calendar", robots: { index: false } };

/**
 * Calendar tab: upcoming live events from the community and every group the member can open, a repeating event once per
 * date (docs/COMMUNITY.md "Repeating events"). `?e=<event>` is an event's share link (docs/COURSES.md "Share links"):
 * that event (a repeating one at its next date) is highlighted.
 */
export default async function Calendar({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ e?: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const { e: shared0 } = await searchParams;
  const shared = typeof shared0 === "string" && /^[0-9a-f-]{36}$/i.test(shared0) ? shared0 : null;
  const { contactId, home, color } = await requirePortal(sub, shared ? `/calendar?e=${shared}` : "/calendar");
  const { timezone, events } = await portalTx((tx) => studentEvents(tx, sub, contactId));
  const day = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: timezone });
  const month = new Intl.DateTimeFormat("en-IN", { month: "short", timeZone: timezone });
  const date = new Intl.DateTimeFormat("en-IN", { day: "numeric", timeZone: timezone });
  const weekday = new Intl.DateTimeFormat("en-IN", { weekday: "short", timeZone: timezone });
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  const zone = new Intl.DateTimeFormat("en-IN", { timeZoneName: "short", timeZone: timezone }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? timezone;
  const now = Date.now();
  // A repeating event's first date here carries its anchor (share links, ?e=) and its highlight.
  const first = new Set<string>();
  const firstOf = new Map<string, string>();
  for (const e of events) if (!firstOf.has(e.id)) firstOf.set(e.id, e.starts_at);
  for (const [id, at] of firstOf) first.add(`${id}:${at}`);
  // Group by the day on the account's clock.
  const days: { label: string; items: typeof events }[] = [];
  for (const e of events) {
    const label = day.format(new Date(e.starts_at));
    const last = days.at(-1);
    if (last?.label === label) last.items.push(e);
    else days.push({ label, items: [e] });
  }
  return (
    <PortalShell sub={sub} tab="calendar" home={home}>
      <div className="mx-auto max-w-3xl space-y-4 px-4 pt-4 pb-6 sm:px-6 sm:pt-6">
        <PageTitle title="Calendar" sub={`Live calls and meet-ups · times in ${zone}`} />
        {shared && !events.some((e) => e.id === shared) ? (
          <p role="status" data-testid="shared-event-missing" className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
            That event isn&apos;t in your calendar. It may have ended, or be for a group you haven&apos;t joined.
          </p>
        ) : null}
        {events.length === 0 ? (
          <EmptyState icon={CalendarDays} title="No upcoming events" color={color}>
            Live calls and meet-ups will show here.
          </EmptyState>
        ) : null}
        {days.map((d) => (
          <section key={d.label} className="space-y-2">
            <h2 className="px-1 text-[13px] font-semibold text-black/50">{d.label}</h2>
            {d.items.map((e) => {
              const start = new Date(e.starts_at);
              const end = new Date(start.getTime() + e.duration_minutes * 60_000);
              const live = start.getTime() <= now && now < end.getTime();
              const soon = !live && start.getTime() - now < 15 * 60_000;
              const link = isEventLink(e.location);
              const anchor = first.has(`${e.id}:${e.starts_at}`);
              const highlight = anchor && e.id === shared;
              const repeats = repeatLabel({ repeat: e.repeat ?? null, startsAt: e.series_starts_at ?? e.starts_at, repeatUntil: e.repeat_until }, timezone);
              return (
                <article
                  key={`${e.id}:${e.starts_at}`}
                  id={anchor ? `event-${e.id}` : undefined}
                  data-event={e.id}
                  data-starts-at={e.starts_at}
                  data-shared-event={highlight ? "" : undefined}
                  className={`scroll-mt-32 rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] sm:p-5 ${highlight ? "ring-2" : "ring-1 ring-black/[0.06]"}`}
                  style={highlight ? ({ "--tw-ring-color": color } as CSSProperties) : undefined}
                >
                  <div className="flex items-start gap-3.5">
                    <div aria-hidden="true" data-date-tile className="flex w-12 shrink-0 flex-col items-center rounded-xl py-1.5 leading-none" style={{ backgroundColor: `${color}14` }}>
                      <span className="text-[11px] font-semibold uppercase" style={{ color }}>{month.format(start)}</span>
                      <span data-day className="mt-1 text-lg font-bold">{date.format(start)}</span>
                      <span data-weekday className="mt-0.5 text-[10px] font-medium text-black/60">{weekday.format(start)}</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="leading-snug font-semibold">
                        {e.title}
                        {live ? <span className="ml-2 inline-block rounded-full bg-red-500 px-2 py-0.5 align-middle text-[11px] font-semibold text-white">Live now</span> : null}
                      </p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-[13px] text-black/55">
                        <span data-time className="font-medium text-black/75">{time.format(start)}–{time.format(end)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{e.kind === "general" ? "Community" : e.community_name}</span>
                      </p>
                      {repeats ? (
                        <p data-repeats className="mt-1 flex items-center gap-1.5 text-[13px] text-black/55">
                          <Repeat className="size-3.5 shrink-0 text-black/40" aria-hidden="true" />
                          {repeats}
                        </p>
                      ) : null}
                      {e.description ? <LinkedText text={e.description} className="mt-2 text-sm whitespace-pre-wrap break-words text-black/70" /> : null}
                      {e.location && !link ? <p className="mt-2 flex items-start gap-1.5 text-sm text-black/70"><MapPin className="mt-0.5 size-4 shrink-0 text-black/45" aria-hidden="true" />{e.location}</p> : null}
                      <div className="mt-3 grid gap-2 text-sm sm:flex sm:flex-wrap sm:items-center">
                        {link ? (
                          <a href={`${base}/calendar/${e.id}/join`} target="_blank" rel="noopener noreferrer" className={`inline-flex h-11 items-center justify-center gap-1.5 rounded-xl px-3.5 font-semibold ${live || soon ? "text-white shadow-sm" : "ring-1 ring-black/10 hover:bg-black/[0.03]"}`} style={live || soon ? { backgroundColor: color } : { color }}>
                            <Video className="size-4" aria-hidden="true" /> {live || soon ? "Join now" : "Meeting link"}
                          </a>
                        ) : null}
                        <AddToCalendar google={googleCalendarLink(e, timezone)} outlook={outlookCalendarLink(e)} file={`${base}/calendar/${e.id}/ics`} color={color} />
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </section>
        ))}
      </div>
    </PortalShell>
  );
}
