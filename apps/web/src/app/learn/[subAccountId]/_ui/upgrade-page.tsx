import { defaultUpgradeContent, parseUpgradeContent, priceLabel, upgradeCtaHref, upgradeVideo, type StudentUpgradePage, type UpgradeContent } from "@asr/core";
import { ArrowRight, CalendarCheck, Lock, MessageCircle, Quote, ShoppingBag } from "lucide-react";
import { NamedIcon } from "./icon";
import { CustomHtml } from "./custom-html";

const card = "rounded-[var(--radius-card,16px)] bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]";

/**
 * A locked group's Upgrade page (docs/COMMUNITY.md "Upgrade pages"): never its posts, channels or members, only what the
 * team wrote about it (or a page made from the group's name, description and courses), a video, member stories and one
 * button: the checkout, a booking page or WhatsApp. The team's own HTML and CSS, when there is some, shows in place of
 * the made-up sections.
 */
export function UpgradePage({ page, base, from, bookingOrigin, business, courses = [] }: { page: StudentUpgradePage; base: string; from: string; bookingOrigin: string; business: string; courses?: { title: string }[] }) {
  const g = page.community;
  // Stored content is checked again (and its defaults filled in); anything unsound falls back to the made-up page.
  const stored = page.page?.content ? (parseUpgradeContent(page.page.content).content ?? null) : null;
  const content: UpgradeContent | null = stored ?? defaultUpgradeContent({ ...g, courses, offers: page.offers });
  const cta = content ? upgradeCtaHref(content.cta, { base, from, bookingOrigin }) : null;
  // The cheapest way in, shown under a checkout button.
  const offer = content?.cta.type === "checkout" ? (page.offers.find((o) => o.product_id === content.cta.product_id) ?? null) : null;
  const price = offer ? priceLabel(offer.amount, offer.currency, { billing: offer.billing, interval: offer.interval, intervalCount: offer.interval_count, instalmentCount: offer.instalment_count }) : null;
  const CtaIcon = content?.cta.type === "booking" ? CalendarCheck : content?.cta.type === "whatsapp" ? MessageCircle : ShoppingBag;
  const button =
    content && cta ? (
      <div className="flex flex-col items-center gap-1.5">
        <a
          href={cta.href}
          target={cta.external ? "_blank" : undefined}
          rel={cta.external ? "noopener noreferrer" : undefined}
          data-upgrade-cta
          className="inline-flex min-h-12 items-center justify-center gap-2 rounded-[var(--radius-control,12px)] px-6 text-[15px] font-semibold shadow-sm transition duration-200 hover:opacity-90"
          style={{ backgroundColor: "var(--primary)", color: "var(--primary-fg)" }}
        >
          <CtaIcon className="size-[18px]" aria-hidden="true" /> {content.cta.label} <ArrowRight className="size-4" aria-hidden="true" />
        </a>
        {price || content.note ? <p className="text-[13px] text-[var(--muted)]">{[price, content.note].filter(Boolean).join(" · ")}</p> : null}
      </div>
    ) : null;
  const video = content ? upgradeVideo(content) : null;
  return (
    <article data-upgrade-page className="space-y-5">
      <header className={`overflow-hidden ${card}`}>
        {content?.hero.image_url || g.cover_image_url ? (
          // eslint-disable-next-line @next/next/no-img-element -- the team's own image
          <img src={content?.hero.image_url ?? g.cover_image_url!} alt="" className="aspect-[16/6] w-full object-cover" />
        ) : null}
        <div className="p-6 text-center sm:p-8">
          <p className="inline-flex items-center gap-1.5 rounded-full bg-[var(--primary-soft)] px-3 py-1 text-[13px] font-semibold text-[var(--primary-ink)]">
            <Lock className="size-3.5" aria-hidden="true" /> {content?.hero.eyebrow ?? "Members only"}
          </p>
          <h1 className="mt-3 text-2xl font-bold tracking-tight sm:text-[28px]">{content?.hero.title ?? g.name}</h1>
          {content?.hero.subtitle ? <p className="mx-auto mt-2 max-w-lg text-[15px] text-[var(--text-soft)]">{content.hero.subtitle}</p> : null}
          {button ? <div className="mt-5">{button}</div> : <p className="mt-4 text-sm text-[var(--muted)]">It isn&apos;t open to join here right now. Contact {business} to join.</p>}
        </div>
      </header>
      {page.page?.html ? <CustomHtml html={page.page.html} css={page.page.css} base={base} /> : null}
      {!page.page?.html && content?.inside.length ? (
        <section aria-labelledby="upgrade-inside">
          <h2 id="upgrade-inside" className="mb-3 text-lg font-semibold">{content.inside_title ?? "What's inside"}</h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {content.inside.map((c, i) => (
              <li key={i} className={`${card} flex gap-3 p-4`}>
                <span className="flex size-10 shrink-0 items-center justify-center rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] text-[var(--primary-ink)]">
                  <NamedIcon name={c.icon} fallback={<Lock className="size-4" aria-hidden="true" />} className="size-5" />
                </span>
                <span>
                  <span className="block font-semibold">{c.title}</span>
                  {c.text ? <span className="mt-0.5 block text-sm text-[var(--muted)]">{c.text}</span> : null}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {!page.page?.html && video ? (
        <section aria-label={content?.video?.title ?? "Video"} className={`overflow-hidden ${card}`}>
          <div className="relative aspect-video">
            <iframe src={video.src} title={content?.video?.title ?? `${g.name} video`} loading="lazy" allow="autoplay; fullscreen; picture-in-picture; encrypted-media" allowFullScreen className="absolute inset-0 size-full" />
          </div>
          {content?.video?.title ? <p className="px-4 py-3 text-sm font-medium">{content.video.title}</p> : null}
        </section>
      ) : null}
      {!page.page?.html && content?.stories.length ? (
        <section aria-labelledby="upgrade-stories">
          <h2 id="upgrade-stories" className="mb-3 text-lg font-semibold">{content.stories_title ?? "What members say"}</h2>
          <ul className="grid gap-3 sm:grid-cols-2">
            {content.stories.map((st, i) => (
              <li key={i} className={`${card} p-4`}>
                <Quote className="size-5 text-[var(--primary-ink)]" aria-hidden="true" />
                <p className="mt-2 text-[15px] text-[var(--text-soft)]">{st.quote}</p>
                <p className="mt-3 flex items-center gap-2 text-sm">
                  {st.photo_url ? (
                    // eslint-disable-next-line @next/next/no-img-element -- the team's own photo
                    <img src={st.photo_url} alt="" loading="lazy" className="size-8 rounded-full object-cover" />
                  ) : null}
                  <span className="font-semibold">{st.name}</span>
                  {st.result ? <span className="text-[var(--muted)]">· {st.result}</span> : null}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {button && (content?.inside.length || content?.stories.length || video || page.page?.html) ? <div className="py-2">{button}</div> : null}
    </article>
  );
}
