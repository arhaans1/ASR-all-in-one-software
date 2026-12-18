import { studentFeedWidgets } from "@asr/core";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { EventsCarousel } from "./events-carousel";
import { HeroBanner } from "./hero-banner";
import { LiveCountdown } from "./live-countdown";

/**
 * The feed widgets in one (docs/COMMUNITY.md "Feed widgets"): hero banner, countdown to the next live session and the
 * events row, each as turned on in Engagement → Widgets. NOT mounted yet: the feed's owner adds
 * `<EngagementFeedWidgets sub={sub} contactId={contactId} timeZone={tz} />` above the posts.
 */
export async function EngagementFeedWidgets({ sub, contactId, timeZone = "Asia/Kolkata" }: { sub: string; contactId: string; timeZone?: string }) {
  const [data, base] = await Promise.all([portalTx((tx) => studentFeedWidgets(tx, sub, contactId)).catch(() => null), portalBase(sub)]);
  if (!data) return null;
  const w = data.widgets ?? {};
  const live = w.countdown?.enabled ? data.next_live : null;
  const hero = <HeroBanner hero={w.hero} base={base} />;
  const events = w.events?.enabled ? data.events : [];
  if (!w.hero?.enabled && !live && !events.length) return null;
  return (
    <div className="space-y-3" data-feed-widgets>
      {hero}
      {live ? <LiveCountdown title={live.title} startsAt={live.starts_at} endsAt={live.ends_at} href={`${base}/calendar/${live.id}?at=${encodeURIComponent(new Date(live.starts_at).toISOString())}`} /> : null}
      <EventsCarousel base={base} events={events} timeZone={timeZone} />
    </div>
  );
}
