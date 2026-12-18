import type { FeedWidgetSettings } from "@asr/core";
import { eCard, ePrimary } from "./styles";

/**
 * The feed's hero banner (docs/COMMUNITY.md "Feed widgets"): the team's title, short text, image and one button, set in
 * Engagement → Widgets. Ready to mount above the feed; renders nothing when off or empty.
 */
export function HeroBanner({ hero, base }: { hero: FeedWidgetSettings["hero"]; /** The portal's address, for a button link like "/challenges". */ base: string }) {
  if (!hero?.enabled || !(hero.title || hero.body || hero.imageUrl)) return null;
  const external = !!hero.ctaUrl && /^https?:\/\//i.test(hero.ctaUrl);
  const href = hero.ctaUrl ? (external ? hero.ctaUrl : `${base}${hero.ctaUrl}`) : null;
  return (
    <section data-hero-banner aria-label={hero.title || "Announcement"} className={`${eCard} overflow-hidden sm:flex`}>
      {hero.imageUrl ? (
        // eslint-disable-next-line @next/next/no-img-element -- the team's own image
        <img src={hero.imageUrl} alt="" className="aspect-[16/7] w-full object-cover sm:aspect-auto sm:w-2/5" />
      ) : null}
      <div className="flex flex-1 flex-col justify-center gap-2 p-5 sm:p-6">
        {hero.title ? <h2 className="text-xl leading-tight font-bold">{hero.title}</h2> : null}
        {hero.body ? <p className="text-[15px] leading-relaxed whitespace-pre-wrap text-[var(--muted)]">{hero.body}</p> : null}
        {href && hero.ctaLabel ? (
          <a href={href} target={external ? "_blank" : undefined} rel={external ? "noopener noreferrer" : undefined} className={`${ePrimary} mt-1 self-start`}>
            {hero.ctaLabel}
          </a>
        ) : null}
      </div>
    </section>
  );
}
