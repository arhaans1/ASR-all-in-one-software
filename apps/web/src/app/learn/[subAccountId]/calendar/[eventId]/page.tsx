import { googleCalendarLink, isEventLink, outlookCalendarLink, repeatLabel, studentEvent, studentEventRoom, youtubeEmbedUrl } from "@asr/core";
import { ArrowLeft, CalendarDays, CheckCircle2, Clock, MapPin, PlayCircle, Radio, Repeat, Video } from "lucide-react";
import { notFound } from "next/navigation";
import { IntentLink as Link } from "@/components/intent-link";
import { LinkedText } from "@/components/linked-text";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { AddToCalendar } from "../../_ui/add-to-calendar";
import { EventRoom } from "../../_ui/engagement/event-room";
import { EngagementPulse } from "../../_ui/engagement/pulse";
import { RsvpButton } from "../../_ui/engagement/rsvp-button";
import { eCard, eChip, eMuted, ePrimary } from "../../_ui/engagement/styles";
import { requirePortal } from "../../_ui/load";
import { PortalShell } from "../../_ui/shell";

export const dynamic = "force-dynamic";
export const metadata = { title: "Event", robots: { index: false } };

/**
 * One event's page (docs/COMMUNITY.md "Event RSVPs and live rooms"): a date (`?at=`, else the next one), its details,
 * RSVP, the join link or the YouTube live room (open from 15 minutes before until an hour after), the replay once it's
 * over, and the next dates of a repeating event. Only for members who can open the event's group.
 */
export default async function EventPage({ params, searchParams }: { params: Promise<{ subAccountId: string; eventId: string }>; searchParams: Promise<{ at?: string }> }) {
  const { subAccountId: sub, eventId } = await params;
  const { at: at0 } = await searchParams;
  if (!/^[0-9a-f-]{36}$/i.test(eventId)) notFound();
  const base = await portalBase(sub);
  const asked = typeof at0 === "string" ? new Date(at0) : null;
  const portal = await requirePortal(sub, `/calendar/${eventId}${asked && !Number.isNaN(asked.getTime()) ? `?at=${encodeURIComponent(asked.toISOString())}` : ""}`);
  const [event, room] = await portalTx(async (tx) => {
    const e = await studentEvent(tx, sub, portal.contactId, eventId, asked && !Number.isNaN(asked.getTime()) ? asked : null);
    const r = e && e.join_type === "youtube_live" && e.room_open ? await studentEventRoom(tx, sub, portal.contactId, eventId, new Date(e.starts_at), null) : null;
    return [e, r] as const;
  });
  const { home, color } = portal;
  if (!event) {
    return (
      <PortalShell sub={sub} tab="calendar" home={home}>
        <div className="mx-auto max-w-3xl space-y-4 px-4 pt-4 pb-6 sm:px-6 sm:pt-6">
          <div className={`${eCard} px-6 py-10 text-center`}>
            <CalendarDays className="mx-auto size-8 text-[var(--primary)]" aria-hidden="true" />
            <p className="mt-3 font-semibold">This event isn&apos;t available</p>
            <p className={`mx-auto mt-1 max-w-xs text-sm ${eMuted}`}>It may have been removed, or be for a group you haven&apos;t joined.</p>
            <Link href={`${base}/calendar`} className={`${ePrimary} mt-5`}>
              Back to the calendar
            </Link>
          </div>
        </div>
      </PortalShell>
    );
  }
  const tz = event.timezone || "Asia/Kolkata";
  const start = new Date(event.starts_at);
  const end = new Date(event.ends_at);
  const day = new Intl.DateTimeFormat("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: tz });
  const time = new Intl.DateTimeFormat("en-IN", { hour: "numeric", minute: "2-digit", timeZone: tz });
  const short = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: tz });
  const zone = new Intl.DateTimeFormat("en-IN", { timeZoneName: "short", timeZone: tz }).formatToParts(start).find((p) => p.type === "timeZoneName")?.value ?? tz;
  const repeats = repeatLabel({ repeat: event.repeat ?? null, startsAt: event.series_starts_at, repeatUntil: event.repeat_until }, tz);
  const link = event.join_type === "link" && isEventLink(event.location);
  const atIso = start.toISOString();
  const calendarEvent = {
    id: event.id,
    title: event.title,
    description: event.description,
    location: event.location,
    starts_at: event.starts_at,
    duration_minutes: event.duration_minutes,
    repeat: event.repeat,
    repeat_until: event.repeat_until,
    skipped_dates: event.skipped_dates ?? [],
  };
  const soon = !event.live && !event.ended && start.getTime() - Date.now() < 15 * 60_000;

  return (
    <PortalShell sub={sub} tab="calendar" home={home}>
      <div className="mx-auto max-w-5xl space-y-4 px-4 pt-4 pb-6 text-[var(--text)] sm:px-6 sm:pt-6">
        <Link href={`${base}/calendar`} className="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--radius-control,12px)] text-sm font-medium text-[var(--link)] hover:underline">
          <ArrowLeft className="size-4" aria-hidden="true" /> Calendar
        </Link>

        {event.join_type === "youtube_live" && event.room_open ? (
          <EventRoom sub={sub} eventId={event.id} at={atIso} embedUrl={youtubeEmbedUrl(room?.youtube_url ?? null)} initial={room?.messages ?? []} live={event.live} />
        ) : null}

        <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <article data-event-page={event.id} className={`${eCard} overflow-hidden`}>
            {event.cover_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- the team's own image
              <img src={event.cover_url} alt="" className="aspect-[16/7] w-full object-cover" />
            ) : null}
            <div className="space-y-3 p-5 sm:p-6">
              {event.series_label ? <p className="text-xs font-semibold tracking-wide text-[var(--primary)] uppercase">{event.series_label}</p> : null}
              <h1 className="text-2xl leading-tight font-bold">{event.title}</h1>
              <div className="flex flex-wrap gap-1.5">
                {event.live ? <span className="rounded-full bg-[var(--danger)] px-2.5 py-0.5 text-xs font-semibold text-white">Live now</span> : null}
                {event.ended ? <span className={eChip}>Ended</span> : null}
                {event.attended ? (
                  <span className={`${eChip} text-[var(--success)]`}>
                    <CheckCircle2 className="size-3.5" aria-hidden="true" /> You attended
                  </span>
                ) : null}
                <span className={eChip}>{event.community_name}</span>
              </div>
              <ul className="space-y-1.5 text-sm">
                <li className="flex items-center gap-2">
                  <CalendarDays className={`size-4 shrink-0 ${eMuted}`} aria-hidden="true" /> {day.format(start)}
                </li>
                <li className="flex items-center gap-2">
                  <Clock className={`size-4 shrink-0 ${eMuted}`} aria-hidden="true" /> {time.format(start)}–{time.format(end)} ({zone})
                </li>
                {repeats ? (
                  <li className="flex items-center gap-2">
                    <Repeat className={`size-4 shrink-0 ${eMuted}`} aria-hidden="true" /> {repeats}
                  </li>
                ) : null}
                {event.join_type === "youtube_live" ? (
                  <li className="flex items-center gap-2">
                    <Radio className={`size-4 shrink-0 ${eMuted}`} aria-hidden="true" /> Live in this page, with chat and Q&amp;A
                  </li>
                ) : event.location && !link ? (
                  <li className="flex items-start gap-2">
                    <MapPin className={`mt-0.5 size-4 shrink-0 ${eMuted}`} aria-hidden="true" /> {event.location}
                  </li>
                ) : null}
              </ul>
              {event.description ? <LinkedText text={event.description} className="text-[15px] leading-relaxed break-words whitespace-pre-wrap" /> : null}
            </div>
          </article>

          <aside className="space-y-4">
            <section className={`${eCard} space-y-3 p-5`} aria-label="Join">
              {event.ended ? (
                event.replay_url ? (
                  <a href={`${base}/calendar/${event.id}/replay`} target="_blank" rel="noopener noreferrer" data-replay className={`${ePrimary} w-full`}>
                    <PlayCircle className="size-4" aria-hidden="true" /> Watch the replay
                  </a>
                ) : (
                  <p className={`text-sm ${eMuted}`}>This event is over. The replay shows here when the team adds it.</p>
                )
              ) : (
                <>
                  {event.rsvp_enabled ? <RsvpButton sub={sub} eventId={event.id} at={atIso} going={event.going} rsvps={event.rsvps} limit={event.rsvp_limit} /> : null}
                  {link ? (
                    <a href={`${base}/calendar/${event.id}/join`} target="_blank" rel="noopener noreferrer" className={`${ePrimary} w-full ${event.live || soon ? "" : "opacity-90"}`}>
                      <Video className="size-4" aria-hidden="true" /> {event.live || soon ? "Join now" : "Meeting link"}
                    </a>
                  ) : null}
                  {event.join_type === "youtube_live" && !event.room_open ? (
                    <p className={`text-sm ${eMuted}`}>The live room opens here 15 minutes before the start.</p>
                  ) : null}
                  <AddToCalendar google={googleCalendarLink(calendarEvent, tz)} outlook={outlookCalendarLink(calendarEvent)} file={`${base}/calendar/${event.id}/ics`} color={color} />
                </>
              )}
            </section>
            {event.next_dates.length ? (
              <section className={`${eCard} p-5`} aria-labelledby="next-dates">
                <h2 id="next-dates" className="text-sm font-semibold">
                  Next dates
                </h2>
                <ul className="mt-2 space-y-1">
                  {event.next_dates.map((d) => (
                    <li key={d}>
                      <Link href={`${base}/calendar/${event.id}?at=${encodeURIComponent(new Date(d).toISOString())}`} className="flex min-h-11 items-center rounded-[var(--radius-control,12px)] px-2 text-sm hover:bg-[var(--surface-alt)]">
                        {short.format(new Date(d))}
                      </Link>
                    </li>
                  ))}
                </ul>
              </section>
            ) : null}
          </aside>
        </div>
      </div>
      <EngagementPulse sub={sub} shareUrl={`${base}/leaderboard`} />
    </PortalShell>
  );
}
