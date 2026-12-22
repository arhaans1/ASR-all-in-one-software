import { communityFeedV2, feedFilters, feedView, markChannelRead, portalAbout, portalWords, recordAboutVisit, safePortalNext } from "@asr/core";
import type { Metadata } from "next";
import { Suspense, type CSSProperties } from "react";
import { Users } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound, redirect } from "next/navigation";
import { cookies } from "next/headers";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { LEARN_SIGNED_OUT_COOKIE, portalTx, portalViewer, portalService } from "@/lib/learn";
import { appUserId, teamPortalLogin } from "@/lib/team-portal";
import { Feed } from "./_ui/feed";
import { CommunityBanner } from "./_ui/community-banner";
import { CommunityAboutCard } from "./_ui/community-about-card";
import { brandFor, businessAddressFor, portalFor } from "./_ui/load";
import { PhoneLeaderboard } from "./_ui/phone-leaderboard";
import { brandColor, LegalLinks, PaidBanner, PortalLogo, PortalShell, type RailCards } from "./_ui/shell";
import { WelcomeCard } from "./_ui/welcome";
import { EngagementFeedWidgets } from "./_ui/engagement/feed-widgets";
import { OnboardingChecklist } from "./_ui/onboarding";
import { AboutPage } from "./_ui/about";
import { EmptyState } from "./_ui/ui";
import { requestLinkAction } from "./actions";
import { portalBase, portalHome, portalIdOf } from "@/lib/portal-base";

export const dynamic = "force-dynamic";
// The layout's "%s · business" template doesn't reach a page in its own segment (Next.js), so the home page sets its
// whole title: the business's own name, signed in or not, never the platform's (docs/COURSES.md "Portal branding").
export async function generateMetadata({ params }: { params: Promise<{ subAccountId: string }> }): Promise<Metadata> {
  const { subAccountId } = await params;
  const viewer = /^[0-9a-f-]{36}$/i.test(subAccountId) ? await portalViewer(subAccountId) : null;
  const name = (await brandFor(subAccountId))?.businessName ?? null;
  const page = viewer ? "Community" : "Sign in";
  return { title: { absolute: name ? `${page} · ${name}` : page }, robots: { index: false } };
}

const GOOGLE_MESSAGES: Record<string, string> = {
  noaccess: "isn't enrolled here. Sign in with the Google account (or email) you used to sign up, or contact the business.",
  unverified: "Google didn't confirm that email address. Try another account or use the email link below.",
  cancelled: "Google sign-in was cancelled.",
  failed: "Google sign-in didn't work. Please try again, or use the email link below.",
  off: "Google sign-in isn't available right now. Use the email link below.",
};

export default async function LearnHome({ params, searchParams }: { params: Promise<{ subAccountId: string }>; searchParams: Promise<{ expired?: string; google?: string; email?: string; paid?: string; ch?: string; c?: string; compose?: string; signedout?: string; next?: string; sort?: string; page?: string; tag?: string; type?: string; saved?: string }> }) {
  const { subAccountId } = await params;
  const base = await portalBase(subAccountId);
  const portalId = await portalIdOf(subAccountId);
  if (!/^[0-9a-f-]{36}$/i.test(subAccountId)) notFound();
  const viewer = await portalViewer(subAccountId);
  const portal = viewer ? await portalFor(subAccountId, viewer.contactId, viewer.preview) : null;
  const sp = await searchParams;
  // A share link opened signed out comes back here with ?next= (docs/COURSES.md "Share links").
  const next = safePortalNext(sp.next);
  if (portal && next) redirect(`${base}${next}`);

  if (!portal) {
    const brand = await brandFor(subAccountId);
    if (!brand) notFound();
    // Someone on the team uses their own app login here (docs/COURSES.md "Team in the portal"): straight in, unless
    // they signed out of the portal (until they sign in again), when it's a button. Not on the account's portal domain: the app's login and
    // its /s/… pages live on the app's own address (docs/COURSES.md "Portal domain").
    const team = base ? await teamPortalLogin(subAccountId) : null;
    // Signed out by the person now signed in to the app (or by someone unknown): a button, not straight in.
    const out = team ? (await cookies()).get(LEARN_SIGNED_OUT_COOKIE)?.value : undefined;
    const signedOut = !!sp.signedout || (out !== undefined && (out === "1" || out === (await appUserId())));
    if (team && !signedOut) redirect(`/s/${subAccountId}/open-portal${portalId === subAccountId ? "" : `?portal=${portalId}`}`);
    const color = brandColor({ branding: { primaryColor: brand.primaryColor ?? undefined } });
    // Branding → About page on (docs/COURSES.md "About page"): what's inside and joining, beside signing in.
    const about = await portalService(async (tx) => {
      const a = await portalAbout(tx, subAccountId);
      if (a) await recordAboutVisit(tx, subAccountId);
      return a;
    }).catch((error) => {
      console.error("about page failed", error);
      return null;
    });
    const logo = (
          <div className="flex flex-col items-center text-center">
            {brand.logoUrl ? (
              <PortalLogo logo={brand.logoUrl} dark={brand.logoDarkUrl} alt={brand.businessName} className="h-14 max-w-[200px] object-contain" />
            ) : (
              <span className="flex size-14 items-center justify-center rounded-2xl text-xl font-bold text-white" style={{ backgroundColor: color }}>
                {brand.businessName.trim().charAt(0).toUpperCase() || "?"}
              </span>
            )}
            {about ? <h1 className="mt-5 text-2xl font-bold tracking-tight">{brand.businessName}</h1> : <h1 className="mt-5 text-xl font-bold tracking-tight">Sign in to {brand.businessName}</h1>}
            {brand.tagline ? <p className="mt-1 text-sm font-medium text-black/70">{brand.tagline}</p> : null}
            {about ? null : <p className="mt-1 text-sm text-black/55">Use the Google account or email address you signed up with.</p>}
          </div>
    );
    const signIn = (
      <>
          {sp.expired ? <p className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">That link has expired. Request a new one below.</p> : null}
          {sp.google && GOOGLE_MESSAGES[sp.google] ? (
            <p role="alert" className="mt-4 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-800">
              {sp.google === "noaccess" ? `${sp.email && /^[^\s@]{1,64}@[^\s@]{1,190}$/.test(sp.email) ? sp.email : "That Google account"} ${GOOGLE_MESSAGES.noaccess}` : GOOGLE_MESSAGES[sp.google]}
            </p>
          ) : null}
          {team ? (
            <a href={`/s/${subAccountId}/open-portal${portalId === subAccountId ? "" : `?portal=${portalId}`}`} data-testid="team-portal-continue" className="mt-5 flex h-11 w-full items-center justify-center rounded-xl text-[15px] font-medium text-white" style={{ backgroundColor: color }}>
              Continue as {team.email ?? "team member"}
            </a>
          ) : null}
          <a href={`${base}/google${next ? `?next=${encodeURIComponent(next)}` : ""}`} className="mt-5 flex h-11 w-full items-center justify-center gap-3 rounded-xl border border-[#dadce0] bg-white text-[15px] font-medium text-[#3c4043] hover:bg-[#f8f9fa]">
            <svg viewBox="0 0 48 48" className="size-[18px]" aria-hidden="true">
              <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
              <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
              <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
              <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
            </svg>
            Continue with Google
          </a>
          <div className="mt-5 flex items-center gap-3 text-xs text-black/40"><span className="h-px flex-1 bg-black/10" /> or get an email link <span className="h-px flex-1 bg-black/10" /></div>
          <ActionForm action={requestLinkAction.bind(null, subAccountId)} className="mt-5 space-y-3">
            {next ? <input type="hidden" name="next" value={next} /> : null}
            <label className="block text-sm font-medium">Email<input name="email" type="email" required autoComplete="email" className="mt-1.5 w-full rounded-xl border border-black/15 px-3.5 py-2.5 text-base outline-none focus:border-black/40" /></label>
            <SubmitButton className="w-full">Email me a sign-in link</SubmitButton>
          </ActionForm>
      </>
    );
    const background = brand.loginBackgroundUrl ? (
      // Branding → Sign-in background, behind the box (its own layer, so the box keeps the theme's colours).
      <div aria-hidden="true" data-testid="login-background" className="absolute inset-0 -z-10 bg-cover bg-center" style={{ backgroundImage: `url("${brand.loginBackgroundUrl.replace(/"/g, "%22")}")` }} />
    ) : null;
    if (about) {
      return (
        <main className="relative isolate flex min-h-screen flex-col items-center bg-[var(--portal-canvas,#f6f6f8)] px-4 py-10 text-[var(--portal-ink,#0b0b10)]" style={{ "--brand": color } as CSSProperties}>
          {background}
          <AboutPage
            sub={subAccountId}
            about={about}
            brand={brand}
            color={color}
            header={
              <>
          {brand.coverUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={brand.coverUrl} alt="" data-testid="portal-cover" className="-mx-6 -mt-6 mb-6 aspect-[16/5] w-[calc(100%+3rem)] sm:-mx-8 sm:-mt-8 sm:w-[calc(100%+4rem)] max-w-none object-cover" />
          ) : null}
                {logo}
              </>
            }
            signIn={signIn}
          />
          <LegalLinks legal={brand} className="mt-6" />
        </main>
      );
    }
    return (
      <main className="relative isolate flex min-h-screen flex-col items-center justify-center bg-[var(--portal-canvas,#f6f6f8)] px-4 py-10 text-[var(--portal-ink,#0b0b10)]" style={{ "--brand": color } as CSSProperties}>
        {background}
        <div className="w-full max-w-sm overflow-hidden rounded-3xl bg-white p-8 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
          {brand.coverUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={brand.coverUrl} alt="" data-testid="portal-cover" className="-mx-8 -mt-8 mb-6 aspect-[16/5] w-[calc(100%+4rem)] max-w-none object-cover" />
          ) : null}
          {logo}
          {signIn}
        </div>
        <LegalLinks legal={brand} className="mt-6" />
      </main>
    );
  }
  const { space, color } = portal;
  const general = space.general?.access ? space.general : null;
  // A channel: ?c=<id> (older links: ?ch=).
  const raw = typeof sp.c === "string" ? sp.c : typeof sp.ch === "string" ? sp.ch : null;
  const ch = raw && /^[0-9a-f-]{36}$/i.test(raw) ? raw : null;
  const feed = general
    ? await portalTx(async (tx) => {
        const f = await communityFeedV2(tx, subAccountId, portal.contactId, general.id, ch, { ...feedView(sp.sort, sp.page), filters: feedFilters(sp) });
        // Opening a channel marks it read; the whole feed marks every channel read (docs/COMMUNITY.md "Unread").
        if (f) for (const c of ch ? [ch] : f.channels.map((x) => x.id)) await markChannelRead(tx, subAccountId, portal.contactId, c);
        return f;
      })
    : null;
  const address = feed ? await businessAddressFor(subAccountId) : null;
  const myGroups = space.groups.filter((g) => g.access);
  const myCourses = space.courses.filter((c) => c.access);
  // Each course's next lesson (student_home, 0948) for "Continue learning".
  const nextLesson = new Map(portal.home.courses.map((c) => [c.id, c.next_lesson ?? null]));
  const firstName = portal.home.student.first_name;
  const me = (firstName ?? portal.home.student.email ?? "You").trim() || "You";
  // The rail's cards by box; the shell puts them in the team's order (docs/COMMUNITY.md "Right rail").
  const rail: RailCards = {
    checklist: portal.home.onboarding?.checklist ? <OnboardingChecklist sub={subAccountId} items={portal.home.onboarding.checklist} base={base} home={portalHome(base)} color={color} /> : null,
    about: feed ? (
            <CommunityAboutCard
              community={feed.community}
              title={portal.home.business_name}
              address={address}
              color={color}
              stats={[
                { n: general?.members ?? 0, label: general?.members === 1 ? portalWords(portal.home.branding).Member : portalWords(portal.home.branding).Members },
                { n: space.courses.length, label: space.courses.length === 1 ? "Course" : "Courses" },
                { n: space.groups.length, label: space.groups.length === 1 ? "Group" : "Groups" },
              ]}
              action={{ href: `${base}/members`, label: "See members" }}
            />
          ) : null,
    learning: myCourses.length ? (
            <section className="rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
              <div className="flex items-center justify-between">
                <h2 className="text-[15px] font-semibold">Continue learning</h2>
                <Link href={`${base}/learning`} className="-my-2 -mr-2 flex h-11 items-center px-2 text-[13px] font-medium text-black/50 hover:text-black">See all</Link>
              </div>
              <ul className="mt-1 space-y-1">
                {myCourses.slice(0, 4).map((c) => {
                  const pct = c.lessons ? Math.round((c.completed / c.lessons) * 100) : 0;
                  // The next lesson's own thumbnail when it has one (docs/COURSES.md "Lesson thumbnails"), else the course cover.
                  const next = nextLesson.get(c.id) ?? null;
                  const image = next?.thumbnail_url ?? c.cover_image_url;
                  return (
                    <li key={c.id}>
                      <Link href={next ? `${base}/c/${c.id}?l=${next.id}` : `${base}/c/${c.id}`} className="group -mx-2 flex items-center gap-3 rounded-xl p-2 hover:bg-black/[0.03]">
                        <span
                          data-continue-thumb
                          className="aspect-video w-20 shrink-0 rounded-lg bg-cover bg-center ring-1 ring-black/[0.06]"
                          style={image ? { backgroundImage: `url(${JSON.stringify(image)})` } : { background: `linear-gradient(135deg, ${color}40, ${color}14)` }}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-sm font-medium group-hover:underline">{c.title}</span>
                          {next ? <span className="block truncate text-xs text-black/50">Next: {next.title}</span> : null}
                          <span className="mt-1.5 flex items-center gap-2">
                            <span className="block h-1.5 flex-1 overflow-hidden rounded-full bg-black/5"><span className="block h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: portal.home.branding?.accentColor ?? color }} /></span>
                            <span className="text-[11px] text-black/45 tabular-nums">{pct}%</span>
                          </span>
                        </span>
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null,
    groups: myGroups.length ? (
            <section className="rounded-2xl bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
              <h2 className="text-[15px] font-semibold">Your groups</h2>
              <ul className="mt-2 space-y-0.5">
                {myGroups.slice(0, 6).map((g) => (
                  <li key={g.id}>
                    <Link href={`${base}/groups/${g.id}`} className="-mx-2 flex min-h-11 items-center gap-3 rounded-lg px-2 text-sm hover:bg-black/[0.04]">
                      <span
                        className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-cover bg-center text-white"
                        data-group-icon
                        style={g.icon_url || g.cover_image_url ? { backgroundImage: `url(${JSON.stringify(g.icon_url || g.cover_image_url)})` } : { backgroundColor: color }}
                      >
                        {g.icon_url || g.cover_image_url ? null : <Users className="size-3.5" aria-hidden="true" />}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{g.name}</span>
                      <span className="shrink-0 text-xs text-black/40 tabular-nums">{g.members}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ) : null,
  };
  return (
    <PortalShell sub={subAccountId} tab="community" home={portal.home} active={{ community: general?.id ?? null, channel: ch }} rail={rail}>
      <div className="mx-auto max-w-[680px] px-4 pt-4 pb-6 sm:px-6 sm:pt-6">
        <div className="min-w-0 space-y-4">
          <PaidBanner show={sp.paid === "1"} what="your purchase" />
          <WelcomeCard branding={portal.home.branding} name={firstName} color={color} />
          {/* Below 1024px the rail sits under the feed, so its leaderboard shows here, short. */}
          {feed && !ch && feedView(sp.sort, sp.page).page === 1 ? (
            <Suspense fallback={null}>
              <PhoneLeaderboard sub={subAccountId} href={`${base}/leaderboard`} color={color} />
            </Suspense>
          ) : null}
          {/* The welcome banner (Branding) takes the place of the main community's own banner. */}
          {feed && !portal.home.branding?.welcomeBannerUrl ? <CommunityBanner url={feed.community.cover_image_url} name={feed.community.name} /> : null}
          {/* Engagement → Widgets (hero banner, live countdown, events row): the main feed's first page only. */}
          {feed && !ch && feedView(sp.sort, sp.page).page === 1 ? (
            <Suspense fallback={null}>
              <EngagementFeedWidgets sub={subAccountId} contactId={portal.contactId} />
            </Suspense>
          ) : null}
          {feed ? (
            <Feed sub={subAccountId} contactId={portal.contactId} feed={feed} base={portalHome(base)} channel={ch} color={color} me={me} words={portalWords(portal.home.branding)} compose={sp.compose === "1"} />
          ) : (
            <EmptyState
              icon={Users}
              title={`Welcome${firstName ? `, ${firstName}` : ""}`}
              color={color}
              action={
                <Link href={`${base}/learning`} className="inline-flex h-11 items-center rounded-xl px-5 text-sm font-semibold text-white shadow-sm" style={{ backgroundColor: color }}>
                  See the courses
                </Link>
              }
            >
              Join a course to get into the community and its groups.
            </EmptyState>
          )}
        </div>
      </div>
    </PortalShell>
  );
}
