import type { PortalAbout } from "@asr/core";
import { portalWords } from "@asr/core/portal-words";
import { BookOpen, CalendarDays, Users } from "lucide-react";
import type { ReactNode } from "react";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { joinCommunityAction } from "../actions";
import { fromPrice } from "./locked";

/** How an event repeats, next to its date (docs/COMMUNITY.md "Repeating events"). */
const REPEAT_SHORT: Record<NonNullable<PortalAbout["events"][number]["repeat"]>, string> = {
  daily: "Every day",
  weekdays: "Every weekday",
  weekly: "Every week",
  biweekly: "Every 2 weeks",
  monthly: "Every month",
};

const input = "mt-1.5 w-full rounded-xl border border-black/15 px-3.5 py-2.5 text-base outline-none focus:border-black/40";

/**
 * The portal's public About page (docs/COURSES.md "About page"): for signed-out visitors with Branding → About page on.
 * What's inside on the left; joining the main community (open or by request) and signing in on the right.
 */
export function AboutPage({ sub, about, brand, color, header, signIn }: { sub: string; about: PortalAbout; brand: { businessName: string; timeZone?: string | null; memberAlias?: string | null; teamAlias?: string | null }; color: string; header: ReactNode; signIn: ReactNode }) {
  const words = portalWords(brand);
  const when = new Intl.DateTimeFormat("en-IN", { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone: brand.timeZone || DEFAULT_TIME_ZONE });
  return (
    <div data-testid="portal-about" className="mx-auto grid w-full max-w-5xl gap-6 lg:grid-cols-[minmax(0,1fr)_360px]">
      <div className="min-w-0 space-y-5">
        <section className="overflow-hidden rounded-3xl bg-white p-6 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] sm:p-8">
          {header}
          {about.text ? <p data-testid="about-text" className="mt-4 whitespace-pre-line text-[15px] leading-relaxed text-[var(--text-soft)]">{about.text}</p> : null}
          <p data-testid="about-members" className="mt-4 inline-flex items-center gap-1.5 rounded-full bg-black/[0.04] px-3 py-1 text-sm font-medium text-[var(--text-soft)]">
            <Users className="size-4" aria-hidden="true" /> {about.members.toLocaleString("en-IN")} {about.members === 1 ? words.member : words.members}
          </p>
          {/* On phones the join and sign-in boxes come after everything else: these jump to them. */}
          <div data-testid="about-jump" className="mt-5 grid grid-cols-2 gap-2 lg:hidden">
            {about.joinMode !== "closed" ? (
              <a href="#about-join" className="inline-flex h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold text-white shadow-sm" style={{ backgroundColor: color }}>
                {about.joinMode === "open" ? "Join" : "Ask to join"}
              </a>
            ) : null}
            <a href="#about-sign-in" className={`inline-flex h-11 items-center justify-center rounded-xl px-4 text-sm font-semibold ring-1 ring-black/10 ${about.joinMode === "closed" ? "col-span-2" : ""}`}>
              Sign in
            </a>
          </div>
        </section>
        {about.courses.length ? (
          <section aria-labelledby="about-courses">
            <h2 id="about-courses" className="mb-3 text-lg font-bold tracking-tight">Courses</h2>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {about.courses.map((c) => {
                const price = fromPrice(c.offers);
                return (
                  <article key={c.id} data-about-course={c.title} className="overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
                    {c.coverUrl ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={c.coverUrl} alt="" className="aspect-video w-full object-cover" />
                    ) : (
                      <div className="flex aspect-video w-full items-center justify-center" style={{ backgroundColor: `${color}14` }}>
                        <BookOpen className="size-8" style={{ color: "var(--primary-ink)" }} aria-hidden="true" />
                      </div>
                    )}
                    <div className="p-4">
                      <h3 className="font-semibold">{c.title}</h3>
                      {c.description ? <p className="mt-1 line-clamp-2 text-sm text-[var(--muted)]">{c.description}</p> : null}
                      <p className="mt-2 text-sm text-[var(--muted)]">
                        {c.lessons} {c.lessons === 1 ? "lesson" : "lessons"}
                        {price ? <span className="ml-2 font-semibold" style={{ color: "var(--primary-ink)" }}>{price}</span> : null}
                      </p>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>
        ) : null}
        {about.groups.length ? (
          <section aria-labelledby="about-groups">
            <h2 id="about-groups" className="mb-3 text-lg font-bold tracking-tight">Groups</h2>
            <ul className="divide-y divide-black/5 overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
              {about.groups.map((g) => (
                <li key={g.id} data-about-group={g.name} className="flex items-start gap-3 p-4">
                  {g.iconUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={g.iconUrl} alt="" className="size-10 shrink-0 rounded-xl object-cover" />
                  ) : (
                    <span className="flex size-10 shrink-0 items-center justify-center rounded-xl" style={{ backgroundColor: `${color}14` }}>
                      <Users className="size-5" style={{ color: "var(--primary-ink)" }} aria-hidden="true" />
                    </span>
                  )}
                  <div className="min-w-0">
                    <p className="font-medium">{g.name}</p>
                    {g.description ? <p className="mt-0.5 line-clamp-2 text-sm text-[var(--muted)]">{g.description}</p> : null}
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {about.events.length ? (
          <section aria-labelledby="about-events">
            <h2 id="about-events" className="mb-3 text-lg font-bold tracking-tight">Upcoming events</h2>
            <ul className="divide-y divide-black/5 overflow-hidden rounded-2xl bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
              {about.events.map((e) => (
                <li key={`${e.title}-${e.startsAt}`} data-about-event={e.title} className="flex items-center gap-3 p-4">
                  <CalendarDays className="size-5 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="font-medium">{e.title}</p>
                    <p className="text-sm text-[var(--muted)]">
                      {when.format(new Date(e.startsAt))}
                      {e.repeat ? <span data-about-repeat> · {REPEAT_SHORT[e.repeat]}</span> : null}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
      <aside className="space-y-5">
        {about.joinMode !== "closed" ? (
          <section id="about-join" data-testid="about-join" className="scroll-mt-4 rounded-3xl bg-white p-6 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
            <h2 className="text-lg font-bold tracking-tight">{about.joinMode === "open" ? `Join ${brand.businessName}` : `Ask to join ${brand.businessName}`}</h2>
            <p className="mt-1 text-sm text-[var(--muted)]">
              {about.joinMode === "open" ? "Free to join. We'll email you a link to sign in." : `The ${words.team} ${words.teamPlural ? "look" : "looks"} at each request. Once you're approved, we'll email you a link to sign in.`}
            </p>
            <ActionForm action={joinCommunityAction.bind(null, sub)} className="mt-4 space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-sm font-medium">First name<input name="firstName" required maxLength={100} autoComplete="given-name" className={input} /></label>
                <label className="block text-sm font-medium">Last name<input name="lastName" maxLength={100} autoComplete="family-name" className={input} /></label>
              </div>
              <label className="block text-sm font-medium">Email<input name="email" type="email" required maxLength={254} autoComplete="email" className={input} /></label>
              {about.joinMode === "request"
                ? about.questions.map((q, i) => (
                    <label key={i} className="block text-sm font-medium">
                      {q}
                      <textarea name={`answer${i}`} required maxLength={1000} rows={2} className={input} />
                    </label>
                  ))
                : null}
              {/* Left empty by people; bots fill it in. */}
              <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" />
              <SubmitButton className="w-full">{about.joinMode === "open" ? "Join" : "Ask to join"}</SubmitButton>
            </ActionForm>
          </section>
        ) : null}
        <section id="about-sign-in" className="scroll-mt-4 rounded-3xl bg-white p-6 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
          <h2 className="text-lg font-bold tracking-tight">Already a {words.member}?</h2>
          {signIn}
        </section>
      </aside>
    </div>
  );
}
