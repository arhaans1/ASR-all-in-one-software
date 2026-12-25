import { memberPosts, portalWords, safeHref, studentEngagement, studentMember, studentPolls, studentTierBadges } from "@asr/core";
import { IntentLink as Link } from "@/components/intent-link";
import { Bookmark, BookOpen, ChevronLeft, ChevronRight, Heart, LayoutGrid, Link2, MessageSquare, MessagesSquare, Pencil } from "lucide-react";
import { PostCard } from "../../_ui/feed/post-card";
import { ReportButton } from "../../_ui/feed/comment-parts";
import { notFound } from "next/navigation";
import { levelLooksFor, requirePortal } from "../../_ui/load";
import { ChatButton } from "../../_ui/member-actions";
import { ProfileAchievements } from "../../_ui/engagement/profile-achievements";
import { adminWords, MemberAvatar, MemberMeta, RolePill } from "../../_ui/member-card";
import { PortalShell } from "../../_ui/shell";
import { TierBadge } from "../../_ui/tier-badge";
import { MemberLevel } from "../../_ui/level-badge";
import { MemberBadges } from "../../_ui/member-badges";
import { card, PortalCanvas } from "../../_ui/ui";
import { chatSettingsHref, portalTx } from "@/lib/learn";
import { portalBase, portalHome } from "@/lib/portal-base";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

export const dynamic = "force-dynamic";
export const metadata = { title: "Member", robots: { index: false } };

const NUM = new Intl.NumberFormat("en-IN");
const DAY = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", year: "numeric" });

/**
 * A member's profile (docs/COMMUNITY.md "Members tab"), like Skool's: photo, full name and role, @handle, Chat (or Edit
 * profile on your own), headline, when they were last active, joined date and location, their numbers, an About section
 * (bio and links, shown only when filled), recent posts,
 * and the groups and courses you're both in.
 */
export default async function MemberProfilePage({ params, searchParams }: { params: Promise<{ subAccountId: string; contactId: string }>; searchParams: Promise<{ tab?: string; page?: string }> }) {
  const { subAccountId: sub, contactId: id } = await params;
  const sp = await searchParams;
  // The Posts tab (Community Phase 2): every post of theirs this member can open, as full cards.
  const postsTab = sp.tab === "posts";
  const page = Math.max(1, Math.min(500, Number.parseInt(sp.page ?? "1", 10) || 1));
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const base = await portalBase(sub);
  const portal = await requirePortal(sub, `/members/${id}`);
  const [m, tier, achievements] = await portalTx(async (tx) => {
    const member = await studentMember(tx, sub, portal.contactId, id);
    const badges = member ? await studentTierBadges(tx, sub, [member.contact_id]).catch(() => null) : null;
    // Badges and streaks (Community Phases 4+5), read only after studentMember showed this member to the viewer; the
    // team's own profiles don't earn them.
    const staffProfile = !member || member.team || member.role === "owner" || member.role === "admin";
    const e = staffProfile ? null : await studentEngagement(tx, sub, member.contact_id);
    return [member, badges?.[id] ?? null, e ? { badges: e.badges, streaks: e.streaks, levelName: e.level_name } : null] as const;
  });
  if (!m) notFound();
  const { levels: looks } = await levelLooksFor(sub);
  const words = portalWords(portal.home.branding);
  const admins = adminWords(portal.home.branding, words.TeamBadge);
  const chatOn = portal.home.unread_chats != null;
  const settingsHref = chatOn ? null : await chatSettingsHref(sub, portal, base);
  const links = (m.links ?? (m.link ? [m.link] : [])).map((l) => safeHref(l)).filter((l): l is string => Boolean(l && /^https?:\/\//i.test(l)));
  const color = portal.color;
  const staff = m.team || m.role === "owner" || m.role === "admin";
  const communities = m.communities ?? [];
  const courses = m.courses ?? [];
  const posts = m.posts ?? [];
  const stats = [
    ...(staff ? [] : [{ key: "level", n: m.level, label: achievements?.levelName && achievements.levelName !== `Level ${m.level}` ? `Level · ${achievements.levelName}` : "Level" }, { key: "points", n: m.points, label: m.points === 1 ? "Point" : "Points" }]),
    { key: "posts", n: m.post_count ?? 0, label: m.post_count === 1 ? "Post" : "Posts" },
    { key: "comments", n: m.comment_count ?? 0, label: m.comment_count === 1 ? "Comment" : "Comments" },
    { key: "likes", n: m.likes_received ?? 0, label: m.likes_received === 1 ? "Like" : "Likes" },
  ];
  const first = m.name.split(" ")[0] || m.name;
  const all = postsTab ? await portalTx((tx) => memberPosts(tx, sub, portal.contactId, m.contact_id, page, 10)) : null;
  const polls = all?.posts.some((p) => p.has_poll) ? await portalTx((tx) => studentPolls(tx, sub, portal.contactId, all.posts.filter((p) => p.has_poll).map((p) => p.id))) : null;
  const here = `${base}/members/${m.contact_id}`;
  const tabCls = (on: boolean) => `inline-flex h-11 items-center rounded-full px-4 text-sm font-medium motion-safe:transition-colors motion-safe:duration-150 ${on ? "bg-[var(--primary)] text-[var(--primary-fg)]" : "text-[var(--muted)] hover:bg-[var(--surface-alt)] hover:text-[var(--text)]"}`;

  return (
    <PortalShell sub={sub} tab="members" home={portal.home} wide>
      <PortalCanvas width="max-w-6xl">
        <Link href={`${base}/members`} className="-ml-2 inline-flex h-11 items-center gap-1 rounded-xl px-2 text-sm font-medium text-[var(--muted)] hover:text-black">
          <ChevronLeft className="size-4" aria-hidden="true" /> {words.Members}
        </Link>
        <div className="mt-1 grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px] lg:gap-6">
          <div className="min-w-0 space-y-4">
            <article data-member-profile={m.contact_id} className={`${card} overflow-hidden`}>
              <div className="h-24 sm:h-28" style={{ background: `linear-gradient(135deg, ${color}, ${color}88)` }} aria-hidden="true" />
              <div className="px-5 pb-5 sm:px-6 sm:pb-6">
                <div className="-mt-12 flex flex-wrap items-end justify-between gap-3">
                  <span className="rounded-full bg-white p-1">
                    <MemberAvatar m={m} color={color} size="xl" levels={looks} />
                  </span>
                  <div className="flex w-full gap-2 sm:w-auto sm:min-w-[200px]">
                    {m.me ? (
                      <Link href={`${base}/account`} data-edit-profile className="inline-flex h-11 flex-1 items-center justify-center gap-2 rounded-xl bg-white px-4 text-sm font-semibold ring-1 ring-black/15 hover:bg-black/[0.03]">
                        <Pencil className="size-4" aria-hidden="true" /> Edit profile
                      </Link>
                    ) : (
                      <ChatButton href={`${base}/chats/${m.contact_id}`} name={m.name} on={chatOn} filled color={color} settingsHref={settingsHref} />
                    )}
                  </div>
                </div>
                <h1 className="mt-3 flex flex-wrap items-center gap-2 text-2xl leading-tight font-bold sm:text-[28px]">
                  {m.name}
                  <RolePill role={m.role} color={color} teamLabel={admins.Admin} />
                  <TierBadge badge={tier} />
                  {m.me ? <span className="text-sm font-normal text-[var(--muted)]">(you)</span> : null}
                  {!m.me && !staff ? <ReportButton sub={sub} target={{ type: "member", id: m.contact_id }} label="" className="ml-auto flex size-11 items-center justify-center rounded-full text-[var(--muted)] hover:bg-[var(--surface-alt)] hover:no-underline" /> : null}
                </h1>
                <p className="mt-0.5 text-sm text-[var(--muted)]">@{m.handle}</p>
                {m.headline ? (
                  <p data-headline className="mt-2 text-[15px] font-medium text-[var(--text-soft)]">
                    {m.headline}
                  </p>
                ) : null}
                <MemberMeta m={m} stacked />
                {/* Badges and streaks (docs/COMMUNITY.md "Badges"). */}
                <div data-profile-slot="achievements" className="empty:hidden">
                  <ProfileAchievements e={achievements} me={m.me} />
                </div>
                <dl className="mt-4 grid divide-x divide-black/5 rounded-xl bg-black/[0.03] py-2.5 text-center" style={{ gridTemplateColumns: `repeat(${stats.length}, minmax(0, 1fr))` }}>
                  {stats.map((s) => (
                    <div key={s.key} data-stat={s.key}>
                      <dt className="sr-only">{s.label}</dt>
                      <dd className="text-base font-bold tabular-nums">{NUM.format(s.n)}</dd>
                      <dd className="text-[13px] text-[var(--muted)]">{s.label}</dd>
                    </div>
                  ))}
                </dl>
              </div>
            </article>

            <nav aria-label="Profile" data-profile-tabs className="flex gap-1">
              <Link href={here} aria-current={!postsTab ? "page" : undefined} className={tabCls(!postsTab)}>
                Overview
              </Link>
              <Link href={`${here}?tab=posts`} aria-current={postsTab ? "page" : undefined} className={tabCls(postsTab)} data-profile-posts-tab>
                Posts
              </Link>
              {m.me ? (
                <Link href={`${base}/saved`} className={`${tabCls(false)} ml-auto gap-1.5`} data-profile-saved>
                  <Bookmark className="size-4" aria-hidden="true" /> Saved
                </Link>
              ) : null}
            </nav>

            {postsTab ? (
              <section aria-label="Posts" className="space-y-4" data-member-posts-tab>
                {all?.posts.length ? (
                  all.posts.map((p) => (
                    <PostCard
                      key={p.id}
                      sub={sub}
                      post={p}
                      url={`${base}/community/${p.community_id}/p/${p.id}`}
                      color={color}
                      poll={polls?.get(p.id) ?? null}
                      communityId={p.community_id}
                      badges={
                        <>
                          {staff ? null : <MemberLevel level={m.level} looks={looks} />}
                          <MemberBadges badges={achievements?.badges} />
                          <TierBadge badge={tier} />
                        </>
                      }
                      meta={p.community ? <> · <span className="font-medium">{p.community}</span></> : null}
                    />
                  ))
                ) : (
                  <p data-empty-state="member-posts-tab" className={`${card} p-5 text-sm text-[var(--muted)]`}>
                    {page > 1 ? "No more posts." : m.me ? "You haven't posted yet." : `${first} hasn't posted where you can see yet.`}
                  </p>
                )}
                {page > 1 || all?.has_more ? (
                  <nav aria-label="Pages" className="flex items-center justify-between text-sm">
                    {page > 1 ? (
                      <Link href={`${here}?tab=posts${page > 2 ? `&page=${page - 1}` : ""}`} className={tabCls(false)}>
                        <ChevronLeft className="size-4" aria-hidden="true" /> Newer
                      </Link>
                    ) : (
                      <span />
                    )}
                    {all?.has_more ? (
                      <Link href={`${here}?tab=posts&page=${page + 1}`} className={tabCls(false)}>
                        Older <ChevronRight className="size-4" aria-hidden="true" />
                      </Link>
                    ) : null}
                  </nav>
                ) : null}
              </section>
            ) : null}

            {postsTab ? null : m.bio || links.length ? (
              <section data-testid="member-about" aria-labelledby="member-about" className={`${card} p-4 sm:p-5`}>
                <h2 id="member-about" className="text-lg font-bold tracking-tight">
                  About
                </h2>
                {m.bio ? (
                  <p data-bio className="mt-2 text-[15px] leading-relaxed whitespace-pre-line text-[var(--text-soft)]">
                    {m.bio}
                  </p>
                ) : null}
                {links.length ? (
                  <ul aria-label="Links" className={`flex flex-col gap-1 ${m.bio ? "mt-3 border-t border-black/[0.06] pt-3" : "mt-2"}`}>
                    {links.map((href) => (
                      <li key={href} className="min-w-0">
                        <a
                          href={href}
                          data-member-link
                          target="_blank"
                          rel="noopener noreferrer nofollow ugc"
                          className="-mx-2 flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-2 text-sm font-medium hover:bg-black/[0.03]"
                          style={{ color: "var(--primary-ink)" }}
                        >
                          <Link2 className="size-4 shrink-0 text-[var(--muted)]" aria-hidden="true" />
                          <span className="truncate">{linkLabel(href)}</span>
                        </a>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </section>
            ) : m.me ? (
              <section data-testid="member-about" data-empty-state="member-about" className={`${card} p-4 sm:p-5`}>
                <h2 className="text-lg font-bold tracking-tight">About</h2>
                <p className="mt-1 text-sm text-[var(--muted)]">
                  Add a headline, a few lines about you and your links on{" "}
                  <Link href={`${base}/account`} className="font-semibold underline" style={{ color: "var(--primary-ink)" }}>
                    My profile
                  </Link>
                  . Only what you fill in shows here.
                </p>
              </section>
            ) : null}

            {postsTab ? null : (
            <section aria-labelledby="recent-posts" className={`${card} p-4 sm:p-5`}>
              <h2 id="recent-posts" className="text-lg font-bold tracking-tight">
                Recent posts
              </h2>
              {posts.length ? (
                <ul className="mt-2 divide-y divide-black/[0.06]">
                  {posts.map((p) => (
                    <li key={p.id} data-member-post={p.id}>
                      <Link href={`${base}/community/${p.community_id}/p/${p.id}`} className="-mx-2 block rounded-lg px-2 py-3 hover:bg-black/[0.03]">
                        <p className="text-[13px] text-[var(--muted)]">
                          {p.community_name ? `${p.community_name} · ` : ""}
                          {DAY.format(new Date(p.created_at))}
                        </p>
                        {p.title ? <p className="mt-0.5 truncate font-semibold">{p.title}</p> : null}
                        <p className={`line-clamp-2 text-sm text-[var(--text-soft)] ${p.title ? "" : "mt-0.5"}`}>{p.body}</p>
                        <p className="mt-1.5 flex gap-4 text-[13px] text-[var(--muted)]">
                          <span className="inline-flex items-center gap-1">
                            <Heart className="size-3.5" aria-hidden="true" /> {NUM.format(p.like_count)}
                          </span>
                          <span className="inline-flex items-center gap-1">
                            <MessageSquare className="size-3.5" aria-hidden="true" /> {NUM.format(p.comment_count)}
                          </span>
                        </p>
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p data-empty-state="member-posts" className="mt-2 text-sm text-[var(--muted)]">
                  {m.me ? "You haven't posted yet." : `${first} hasn't posted where you can see yet.`}
                </p>
              )}
              {posts.length ? (
                <Link href={`${here}?tab=posts`} className="mt-1 inline-flex min-h-11 items-center gap-1 text-sm font-semibold" style={{ color: "var(--primary-ink)" }}>
                  See all posts <ChevronRight className="size-4" aria-hidden="true" />
                </Link>
              ) : null}
            </section>
            )}
          </div>

          <aside className="space-y-4">
            <ProfileList
              title="Communities"
              testId="member-communities"
              icon={MessagesSquare}
              empty={m.me ? "You're not in any groups yet." : "No groups you're both in."}
              items={communities.map((c) => ({
                id: c.id,
                label: c.name,
                href: c.kind === "general" ? portalHome(base) : `${base}/groups/${c.id}`,
                image: c.icon_url,
                icon: c.kind === "general" ? MessagesSquare : LayoutGrid,
              }))}
              color={color}
            />
            <ProfileList
              title="Courses"
              testId="member-courses"
              icon={BookOpen}
              empty={m.me ? "You're not in any courses yet." : "No courses you're both in."}
              items={courses.map((c) => ({ id: c.id, label: c.title, href: `${base}/c/${c.id}`, image: c.cover_image_url, icon: BookOpen }))}
              color={color}
            />
            {m.me ? null : <p className="px-1 text-[13px] text-[var(--muted)]">Shows the groups and courses you&apos;re both in, and posts where you can read them.</p>}
          </aside>
        </div>
      </PortalCanvas>
    </PortalShell>
  );
}

/** "instagram.com/name" for https://www.instagram.com/name/. */
const linkLabel = (href: string) => href.replace(/^https?:\/\/(www\.)?/i, "").replace(/\/$/, "");

/** A short list on the right of a profile (Communities, Courses). */
function ProfileList({
  title,
  testId,
  icon: Icon,
  items,
  empty,
  color,
}: {
  title: string;
  testId: string;
  icon: typeof BookOpen;
  items: { id: string; label: string; href: string; image: string | null; icon: typeof BookOpen }[];
  empty: string;
  color: string;
}) {
  return (
    <section data-testid={testId} aria-label={title} className={`${card} p-4`}>
      <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight">
        <Icon className="size-4 text-[var(--muted)]" aria-hidden="true" />
        {title}
        <span className="text-sm font-normal text-[var(--muted)] tabular-nums">{items.length}</span>
      </h2>
      {items.length ? (
        <ul className="mt-2 space-y-0.5">
          {items.map((it) => (
            <li key={it.id}>
              <Link href={it.href} className="-mx-2 flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5 text-sm font-medium hover:bg-black/[0.03]">
                {it.image?.startsWith("https://") ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={it.image} alt="" loading="lazy" decoding="async" className="size-8 shrink-0 rounded-lg bg-black/[0.04] object-cover" />
                ) : (
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg" style={{ backgroundColor: `${color}1a`, color }}>
                    <it.icon className="size-4" aria-hidden="true" />
                  </span>
                )}
                <span className="min-w-0 truncate">{it.label}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-2 text-sm text-[var(--muted)]">{empty}</p>
      )}
    </section>
  );
}
