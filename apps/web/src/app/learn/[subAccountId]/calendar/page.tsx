import { googleCalendarLink, isEventLink, studentEvents } from "@asr/core";
import type { CSSProperties } from "react";
import { CalendarDays, Download, MapPin, Video } from "lucide-react";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
export const metadata = { title: "Calendar", robots: { index: false } };

/**
 * Calendar tab: upcoming live events from the community and every group the member can open. `?e=<event>` is an event's
 * share link (docs/COURSES.md "Share links"): that event is highlighted.
 */
export default async function Calendar({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ e?: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const { e: shared0 } = await searchParams;
  const shared = typeof shared0 === "string" && /^[0-9a-f-]{36}$/i.test(shared0) ? shared0 : null;
  const { contactId, home, color } = await requirePortal(sub, shared ? `/calendar?e=${shared}` : "/calendar");
  const { timezone, events } = await portalTx((tx) => studentEvents(tx, sub, contactId));
  const day = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", timeZone: timezone });
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: timezone });
  const zone = new Intl.DateTimeFormat("en-IN", { timeZoneName: "short", timeZone: timezone }).formatToParts(new Date()).find((p) => p.type === "timeZoneName")?.value ?? timezone;
  const now = Date.now();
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
      <div className="mx-auto max-w-3xl space-y-4 px-4 py-5 sm:px-5">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h1 className="text-xl font-bold">Calendar</h1>
          <p className="text-xs text-black/50">Times in {zone}</p>
        </div>
        {shared && !events.some((e) => e.id === shared) ? (
          <p role="status" data-testid="shared-event-missing" className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
            That event isn&apos;t in your calendar. It may have ended, or be for a group you haven&apos;t joined.
          </p>
        ) : null}
        {events.length === 0 ? (
          <div className="rounded-2xl bg-white p-8 text-center text-black/60 shadow-sm ring-1 ring-black/5">
            <CalendarDays className="mx-auto mb-2 size-7 text-black/30" aria-hidden="true" />
            No upcoming events. Live calls and meet-ups will show here.
          </div>
        ) : null}
        {days.map((d) => (
          <section key={d.label} className="space-y-2">
            <h2 className="text-sm font-semibold text-black/60">{d.label}</h2>
            {d.items.map((e) => {
              const start = new Date(e.starts_at);
              const end = new Date(start.getTime() + e.duration_minutes * 60_000);
              const live = start.getTime() <= now && now < end.getTime();
              const soon = !live && start.getTime() - now < 15 * 60_000;
              const link = isEventLink(e.location);
              return (
                <article
                  key={e.id}
                  id={`event-${e.id}`}
                  data-shared-event={e.id === shared ? "" : undefined}
                  className={`scroll-mt-20 rounded-2xl bg-white p-4 shadow-sm ${e.id === shared ? "ring-2" : "ring-1 ring-black/5"}`}
                  style={e.id === shared ? ({ "--tw-ring-color": color } as CSSProperties) : undefined}
                >
                  <div className="flex flex-wrap items-start gap-3">
                    <div className="w-20 shrink-0 text-sm">
                      <p className="font-semibold">{time.format(start)}</p>
                      <p className="text-xs text-black/50">{e.duration_minutes < 60 ? `${e.duration_minutes} min` : `${Math.round((e.duration_minutes / 60) * 10) / 10} h`}</p>
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold">
                        {e.title}
                        {live ? <span className="ml-2 rounded-full bg-red-500 px-2 py-0.5 text-[11px] font-semibold text-white align-middle">Live now</span> : null}
                      </p>
                      <p className="text-xs text-black/50">{e.kind === "general" ? "Community" : e.community_name}</p>
                      {e.description ? <p className="mt-2 text-sm whitespace-pre-wrap text-black/70">{e.description}</p> : null}
                      {e.location && !link ? <p className="mt-2 flex items-center gap-1.5 text-sm text-black/70"><MapPin className="size-4 shrink-0" aria-hidden="true" />{e.location}</p> : null}
                      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm">
                        {link ? (
                          <a href={`${base}/calendar/${e.id}/join`} target="_blank" rel="noopener noreferrer" className={`inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 font-semibold ${live || soon ? "text-white" : ""}`} style={live || soon ? { backgroundColor: color } : { color }}>
                            <Video className="size-4" aria-hidden="true" /> {live || soon ? "Join now" : "Meeting link"}
                          </a>
                        ) : null}
                        <a href={googleCalendarLink(e)} target="_blank" rel="noopener noreferrer" className="rounded-xl border border-black/10 px-3 py-1.5 hover:bg-black/5">Add to Google Calendar</a>
                        <a href={`${base}/calendar/${e.id}/ics`} className="inline-flex items-center gap-1.5 rounded-xl border border-black/10 px-3 py-1.5 hover:bg-black/5"><Download className="size-4" aria-hidden="true" /> .ics</a>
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
