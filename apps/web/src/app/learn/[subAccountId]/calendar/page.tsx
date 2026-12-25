import { googleCalendarLink, isEventLink, outlookCalendarLink, repeatLabel, studentEventList, studentEvents, type EventCard } from "@asr/core";
import type { CSSProperties } from "react";
import { CalendarDays, CheckCircle2, MapPin, PlayCircle, Radio, Repeat, Users, Video } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { RowLink } from "@/components/row-link";
import { eCard, eChip, eMuted, eSegment, eSegments } from "../_ui/engagement/styles";
import { requirePortal } from "../_ui/load";
import { PortalShell } from "../_ui/shell";
import { AddToCalendar } from "../_ui/add-to-calendar";
import { EmptyState, PageTitle, PortalCanvas, sectionTitle } from "../_ui/ui";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { LinkedText } from "@/components/linked-text";

export const dynamic = "force-dynamic";
export const metadata = { title: "Calendar", robots: { index: false } };

/**
 * Calendar tab: upcoming live events from the community and every group the member can open, a repeating event once per
 * date (docs/COMMUNITY.md "Repeating events"), and the Completed tab (`?tab=completed`) with replays. `?e=<event>` is an
 * event's share link (docs/COURSES.md "Share links"): that event (a repeating one at its next date) is highlighted. Each
 * event opens its own page (/calendar/<event>) with RSVPs and the live room (docs/COMMUNITY.md "Event RSVPs and live rooms").
 */
export default async function Calendar({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ e?: string; tab?: string }> }) {
  const { subAccountId: sub } = await params;
  const base = await portalBase(sub);
  const { e: shared0, tab } = await searchParams;
  const completed = tab === "completed";
  const shared = typeof shared0 === "string" && /^[0-9a-f-]{36}$/i.test(shared0) ? shared0 : null;
  const { contactId, home, color } = await requirePortal(sub, shared ? `/calendar?e=${shared}` : "/calendar");
  const [{ timezone, events }, cards] = await portalTx(async (tx) => {
    if (completed) {
      const past = await studentEventList(tx, sub, contactId, "past");
      return [{ timezone: past.timezone, events: [] as Awaited<ReturnType<typeof studentEvents>>["events"] }, past.events] as const;
    }
    const [list, extra] = await Promise.all([studentEvents(tx, sub, contactId), studentEventList(tx, sub, contactId, "upcoming").catch(() => ({ events: [] as EventCard[] }))]);
    return [list, extra.events] as const;
  });
  // The engagement extras (cover, RSVPs, live room) of each date, by event and start.
  const extras = new Map(cards.map((c) => [`${c.id}:${new Date(c.starts_at).getTime()}`, c]));
  const eventHref = (id: string, at: string) => `${base}/calendar/${id}?at=${encodeURIComponent(new Date(at).toISOString())}`;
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
      <PortalCanvas width="max-w-3xl" className="space-y-6">
        <PageTitle title="Calendar" sub={`Live calls and meet-ups · times in ${zone}`}>
          <nav aria-label="Events" className={`${eSegments} grid grid-cols-2 sm:flex`}>
            <Link href={`${base}/calendar`} aria-current={completed ? undefined : "page"} className={eSegment(!completed)}>
              Upcoming
            </Link>
            <Link href={`${base}/calendar?tab=completed`} aria-current={completed ? "page" : undefined} className={eSegment(completed)}>
              Completed
            </Link>
          </nav>
        </PageTitle>
        {completed ? <Completed cards={cards} base={base} color={color} timezone={timezone} eventHref={eventHref} /> : null}
        {shared && !events.some((e) => e.id === shared) ? (
          <p role="status" data-testid="shared-event-missing" className="rounded-xl bg-amber-50 px-3 py-2 text-sm text-amber-800">
            That event isn&apos;t in your calendar. It may have ended, or be for a group you haven&apos;t joined.
          </p>
        ) : null}
        {!completed && events.length === 0 ? (
          <EmptyState icon={CalendarDays} title="No upcoming events" color={color}>
            Live calls and meet-ups will show here.
          </EmptyState>
        ) : null}
        {days.map((d) => (
          <section key={d.label} className="space-y-3">
            <h2 className={sectionTitle}>{d.label}</h2>
            {d.items.map((e) => {
              const start = new Date(e.starts_at);
              const end = new Date(start.getTime() + e.duration_minutes * 60_000);
              const live = start.getTime() <= now && now < end.getTime();
              const soon = !live && start.getTime() - now < 15 * 60_000;
              const link = isEventLink(e.location);
              const anchor = first.has(`${e.id}:${e.starts_at}`);
              const highlight = anchor && e.id === shared;
              const repeats = repeatLabel({ repeat: e.repeat ?? null, startsAt: e.series_starts_at ?? e.starts_at, repeatUntil: e.repeat_until }, timezone);
              const x = extras.get(`${e.id}:${start.getTime()}`);
              const room = x?.join_type === "youtube_live";
              return (
                <article data-click-row=""
                  key={`${e.id}:${e.starts_at}`}
                  id={anchor ? `event-${e.id}` : undefined}
                  data-event={e.id}
                  data-starts-at={e.starts_at}
                  data-shared-event={highlight ? "" : undefined}
                  className={`scroll-mt-32 overflow-hidden rounded-[var(--radius-card,16px)] bg-[var(--surface)] text-[var(--text)] ${highlight ? "ring-2" : "border border-[var(--border)]"}`}
                  style={highlight ? ({ "--tw-ring-color": color } as CSSProperties) : undefined}
                >
                  {x?.cover_url ? (
                    // eslint-disable-next-line @next/next/no-img-element -- the team's own image
                    <img src={x.cover_url} alt="" loading="lazy" className="aspect-[16/6] w-full object-cover" />
                  ) : null}
                  <div className="flex items-start gap-3.5 p-4 sm:p-5">
                    <div aria-hidden="true" data-date-tile className="flex w-14 shrink-0 flex-col items-center rounded-xl py-1.5 leading-none" style={{ backgroundColor: `${color}14` }}>
                      <span className="text-[13px] font-semibold uppercase" style={{ color: "var(--primary-ink)" }}>{month.format(start)}</span>
                      <span data-day className="mt-1 text-lg font-bold">{date.format(start)}</span>
                      <span data-weekday className="mt-1 text-[13px] font-medium text-[var(--text-soft)]">{weekday.format(start)}</span>
                    </div>
                    <div className="min-w-0 flex-1">
                      {x?.series_label ? <p className="mb-0.5 text-[13px] font-semibold tracking-wide text-[var(--primary-ink)] uppercase">{x.series_label}</p> : null}
                      <p className="text-[17px] leading-snug font-semibold">
                        <RowLink href={eventHref(e.id, e.starts_at)} data-event-link className="rounded hover:underline focus-visible:outline-2 focus-visible:outline-[var(--primary)]">
                          {e.title}
                        </RowLink>
                        {live ? <span className="ml-2 inline-block rounded-full bg-red-700 px-2 py-0.5 align-middle text-[13px] font-semibold text-[#fff]">Live now</span> : null}
                      </p>
                      <p className="mt-1 flex flex-wrap items-center gap-x-1.5 text-sm text-[var(--muted)]">
                        <span data-time className="font-semibold text-[var(--text)]">{time.format(start)}–{time.format(end)}</span>
                        <span aria-hidden="true">·</span>
                        <span>{e.kind === "general" ? "Community" : e.community_name}</span>
                      </p>
                      {repeats ? (
                        <p data-repeats className="mt-1 flex items-center gap-1.5 text-sm text-[var(--muted)]">
                          <Repeat className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                          {repeats}
                        </p>
                      ) : null}
                      {e.description ? <LinkedText text={e.description} className="mt-2 text-[15px] whitespace-pre-wrap break-words text-[var(--text-soft)]" /> : null}
                      {e.location && !link ? <p className="mt-2 flex items-start gap-1.5 text-sm text-[var(--text-soft)]"><MapPin className="mt-0.5 size-4 shrink-0 text-[var(--muted)]" aria-hidden="true" />{e.location}</p> : null}
                      {x?.rsvp_enabled ? (
                        <p className="mt-2 flex flex-wrap gap-1.5">
                          <span className={eChip}>
                            <Users className="size-3.5" aria-hidden="true" /> {x.rsvps} going{x.rsvp_limit ? ` · ${Math.max(0, x.rsvp_limit - x.rsvps)} spots left` : ""}
                          </span>
                          {x.going ? (
                            <span className={`${eChip} text-[var(--success)]`}>
                              <CheckCircle2 className="size-3.5" aria-hidden="true" /> You&apos;re going
                            </span>
                          ) : null}
                        </p>
                      ) : null}
                      <div className="mt-3 grid gap-2 text-sm sm:flex sm:flex-wrap sm:items-center">
                        {room || x?.rsvp_enabled ? (
                          <Link href={eventHref(e.id, e.starts_at)} className={`inline-flex h-11 items-center justify-center gap-1.5 rounded-xl px-3.5 font-semibold ${live || soon ? "text-white shadow-sm" : "ring-1 ring-black/10 hover:bg-black/[0.03]"}`} style={live || soon ? { backgroundColor: color } : { color: "var(--primary-ink)" }}>
                            {room ? <Radio className="size-4" aria-hidden="true" /> : <Users className="size-4" aria-hidden="true" />} {room ? (live || soon ? "Join the live room" : "Live room") : x?.going ? "Change RSVP" : "RSVP"}
                          </Link>
                        ) : null}
                        {link ? (
                          <a href={`${base}/calendar/${e.id}/join`} target="_blank" rel="noopener noreferrer" className={`inline-flex h-11 items-center justify-center gap-1.5 rounded-xl px-3.5 font-semibold ${live || soon ? "text-white shadow-sm" : "ring-1 ring-black/10 hover:bg-black/[0.03]"}`} style={live || soon ? { backgroundColor: color } : { color: "var(--primary-ink)" }}>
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
      </PortalCanvas>
    </PortalShell>
  );
}

/** The Completed tab: past dates (latest first) with the replay when the team added one, and whether I attended. */
function Completed({ cards, base, color, timezone, eventHref }: { cards: EventCard[]; base: string; color: string; timezone: string; eventHref: (id: string, at: string) => string }) {
  const when = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: timezone });
  if (!cards.length)
    return (
      <EmptyState icon={PlayCircle} title="No past events yet" color={color} action={<Link href={`${base}/calendar`} className="inline-flex min-h-11 items-center rounded-[var(--radius-control,12px)] px-4 text-sm font-semibold text-[var(--link)] hover:bg-[var(--surface-alt)]">See upcoming events</Link>}>
        Events you could join show here once they&apos;re over, with their replays.
      </EmptyState>
    );
  return (
    <ul data-completed-events className="grid gap-3 sm:grid-cols-2">
      {cards.map((c) => (
        <li data-click-row="" key={`${c.id}:${c.starts_at}`} data-event={c.id} className={`${eCard} overflow-hidden`}>
          {c.cover_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- the team's own image
            <img src={c.cover_url} alt="" loading="lazy" className="aspect-video w-full object-cover" />
          ) : null}
          <div className="p-4">
            {c.series_label ? <p className="mb-0.5 text-[13px] font-semibold tracking-wide text-[var(--primary-ink)] uppercase">{c.series_label}</p> : null}
            <RowLink href={eventHref(c.id, c.starts_at)} className="text-base leading-snug font-semibold hover:underline">
              {c.title}
            </RowLink>
            <p className={`mt-1 text-sm ${eMuted}`}>
              {when.format(new Date(c.starts_at))} · {c.community_name}
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              {c.replay_url ? (
                <a href={`${base}/calendar/${c.id}/replay`} target="_blank" rel="noopener noreferrer" data-replay className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control,12px)] bg-[var(--primary)] px-3.5 text-sm font-semibold text-[var(--primary-fg)] hover:opacity-90">
                  <PlayCircle className="size-4" aria-hidden="true" /> Watch the replay
                </a>
              ) : (
                <span className={eChip}>No replay yet</span>
              )}
              {c.attended ? (
                <span className={`${eChip} text-[var(--success)]`}>
                  <CheckCircle2 className="size-3.5" aria-hidden="true" /> You attended
                </span>
              ) : null}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
