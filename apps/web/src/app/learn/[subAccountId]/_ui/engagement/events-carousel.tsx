import type { EventCard } from "@asr/core";
import { CalendarDays } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { sectionTitle } from "../ui";
import { eCard, eChip, eGhost } from "./styles";

/**
 * The next events as a row of cards that scrolls sideways (docs/COMMUNITY.md "Feed widgets"), each opening its event
 * page. Ready to mount; nothing when there are none.
 */
export function EventsCarousel({ base, events, timeZone }: { base: string; events: EventCard[]; timeZone: string }) {
  if (!events.length) return null;
  const when = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone });
  return (
    <section data-events-carousel aria-labelledby="events-carousel-title" className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <h2 id="events-carousel-title" className={sectionTitle}>
          Upcoming events
        </h2>
        <Link href={`${base}/calendar`} className={`${eGhost} -mr-2 px-3 text-[15px]`}>
          See all
        </Link>
      </div>
      <ul className="-mx-1 flex snap-x snap-mandatory gap-3 overflow-x-auto px-1 pb-2">
        {events.map((e) => (
          <li key={`${e.id}:${e.starts_at}`} className="w-64 shrink-0 snap-start">
            <Link href={`${base}/calendar/${e.id}?at=${encodeURIComponent(new Date(e.starts_at).toISOString())}`} className={`${eCard} block h-full overflow-hidden transition duration-200 hover:border-[var(--primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)] motion-reduce:transition-none`}>
              {e.cover_url ? (
                // eslint-disable-next-line @next/next/no-img-element -- the team's own image
                <img src={e.cover_url} alt="" className="aspect-[16/8] w-full object-cover" />
              ) : (
                <div className="flex aspect-[16/8] items-center justify-center bg-[var(--primary-soft)]">
                  <CalendarDays className="size-8 text-[var(--primary-ink)]" aria-hidden="true" />
                </div>
              )}
              <div className="space-y-1.5 p-3">
                <p className="line-clamp-2 text-[15px] leading-snug font-semibold">{e.title}</p>
                <span className={eChip}>{when.format(new Date(e.starts_at))}</span>
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
