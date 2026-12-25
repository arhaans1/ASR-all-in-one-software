import { channelInfo, FEED_PAGE_SIZE, feedOptions, moderatorQueue, moderatorReports, studentTierBadges, portalWords, studentCommunityRoles, studentMemberLevels, studentPendingPosts, studentPolls, type FeedFilters, type FeedSort, type FeedType, type PortalWords, type RichFeed } from "@asr/core";
import { BellOff, Bell, Bookmark, ChevronLeft, ChevronRight, Hash, Info, Lock, MessageCircle, Pin, SlidersHorizontal, X } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { channelMuteAction, deletePendingAction } from "../actions";
import { NamedIcon } from "./icon";
import { TierBadge } from "./tier-badge";
import { MemberLevel } from "./level-badge";
import { NameBadges } from "./member-badges";
import { nameBadgesFor } from "./name-badges";
import { levelLooksFor } from "./load";
import { ModPostMenu, ModQueue } from "./moderation";
import { authorRole, canRemove, RoleBadge } from "./role-badge";
import { PersonAvatar } from "./level";
import { plural } from "@/lib/plural";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { ScrollRow } from "./scroll-row";
import { EmptyState } from "./ui";
import { Composer } from "./feed/composer";
import { PostCard, TagChip } from "./feed/post-card";

const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const SORTS: { id: FeedSort; label: string }[] = [
  { id: "new", label: "New" },
  { id: "active", label: "Active" },
  { id: "top", label: "Top" },
];

const TYPES: { id: FeedType; label: string }[] = [
  { id: "text", label: "Text" },
  { id: "image", label: "Images" },
  { id: "video", label: "Videos" },
  { id: "poll", label: "Polls" },
  { id: "file", label: "Files" },
];

type View = { ch?: string | null; sort?: FeedSort; page?: number } & FeedFilters;

/** A feed address: channel, sort, page and filters (?tag=&type=&saved=1), leaving out the defaults. */
export function feedHref(base: string, view: View) {
  const q = new URLSearchParams();
  if (view.ch) q.set("c", view.ch);
  if (view.sort && view.sort !== "new") q.set("sort", view.sort);
  if (view.tag) q.set("tag", view.tag);
  if (view.type) q.set("type", view.type);
  if (view.saved) q.set("saved", "1");
  if (view.page && view.page > 1) q.set("page", String(view.page));
  const qs = q.toString();
  return qs ? `${base}?${qs}` : base;
}

/**
 * A community or group feed: channel filter, sort, the post box and the posts, a page at a time
 * (docs/COMMUNITY.md "Sorting and older posts"). `base` is the page the channel links go to (the
 * Community tab or the group's page).
 */
export async function Feed({ sub, contactId, feed, base, channel, color, me, words = portalWords(), compose = false }: { sub: string; contactId: string; feed: RichFeed; base: string; channel: string | null; color: string; /** The member's name, for the composer's avatar. */ me: string; /** What the business calls members and its team (Branding). */ words?: PortalWords; /** Open the post box (the sidebar's Create post). */ compose?: boolean }) {
  const communityId = feed.community.id;
  const selected = channel ? (feed.channels.find((c) => c.id === channel) ?? null) : null;
  const filters: FeedFilters = feed.filters ?? {};
  const filtered = !!(filters.tag || filters.type || filters.saved);
  const { levels: looks } = await levelLooksFor(sub);
  const [polls, pending, roles, badges, info, options, levels] = await portalTx(async (tx) => [
    await studentPolls(tx, sub, contactId, feed.posts.map((p) => p.id)),
    await studentPendingPosts(tx, sub, contactId, communityId),
    await studentCommunityRoles(tx, sub, contactId, communityId),
    // Tier badges next to names (docs/COMMUNITY.md "Tiers").
    await studentTierBadges(tx, sub, [...feed.posts.map((p) => p.author.contact_id), feed.pinned_post?.author.contact_id]).catch(() => ({}) as Awaited<ReturnType<typeof studentTierBadges>>),
    selected ? await channelInfo(tx, sub, contactId, selected.id).catch(() => null) : null,
    // Tags to filter by and to put on posts, and whether members may add polls (Phase 2).
    await feedOptions(tx, sub, contactId).catch(() => ({ tags: [], member_polls: false })),
    // Level badges next to names (docs/COMMUNITY.md "Level badges").
    await studentMemberLevels(tx, sub, [...feed.posts.map((p) => p.author.contact_id), feed.pinned_post?.author.contact_id]).catch(() => ({}) as Record<string, number>),
  ] as const);
  // Earned badges beside names (docs/COMMUNITY.md "Badges"), read while the page is already on its way.
  const earned = nameBadgesFor(sub, feed.posts.map((p) => p.author.contact_id));
  // Owners, admins and moderators (docs/COMMUNITY.md "Roles and moderation") moderate right here, reports included.
  const [queue, reports] = roles.me
    ? await portalTx(async (tx) => [await moderatorQueue(tx, sub, contactId, communityId), await moderatorReports(tx, sub, contactId, communityId).catch(() => null)] as const)
    : [null, null];
  // Where this member may post: each channel's rules (team only, read-only, some tiers) decided in the database.
  const postable = feed.channels.filter((c) => (c.can_post ?? !c.team_only) && (!selected || c.id === selected.id));
  // A channel's emoji stands in for the # (docs/COMMUNITY.md "Channels").
  const chLabel = (c: { name: string; emoji?: string | null; lock?: unknown }) => `${c.emoji || "#"} ${c.name}${c.lock ? " 🔒" : ""}`;
  const lock = info?.lock ?? selected?.lock ?? null;
  const chName = Object.fromEntries(feed.channels.map((c) => [c.id, chLabel(c)]));
  const root = await portalBase(sub);
  const postUrl = (id: string) => `${root}/community/${communityId}/p/${id}`;
  const sort: FeedSort = feed.sort ?? "new";
  const page = Math.floor((feed.offset ?? 0) / FEED_PAGE_SIZE) + 1;
  const here: View = { ch: channel, sort, ...filters };
  const tagsById = options.tags;
  const activeTag = filters.tag ? tagsById.find((t) => t.slug === filters.tag) : undefined;
  const chip = (on: boolean) =>
    `inline-flex min-h-9 items-center gap-1 rounded-full border px-3 text-[13px] font-medium motion-safe:transition-colors motion-safe:duration-150 ${on ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary-ink)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--muted)] hover:text-[var(--text)]"}`;
  // Filters (docs/COMMUNITY.md "Filters"): type, tag and Saved, kept in the address so they can be shared.
  const filterPanel = (
    <details data-feed-filters open={filtered || undefined} className="group rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)]">
      <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-4 text-sm font-medium text-[var(--text)] [&::-webkit-details-marker]:hidden">
        <SlidersHorizontal className="size-4 text-[var(--muted)]" aria-hidden="true" /> Filters
        {filtered ? <span className="rounded-full bg-[var(--primary)] px-1.5 text-[13px] font-semibold text-[var(--primary-fg)] tabular-nums">{[filters.tag, filters.type, filters.saved].filter(Boolean).length}</span> : null}
        {filtered ? (
          <Link href={feedHref(base, { ch: channel, sort })} className="ml-auto inline-flex min-h-9 items-center gap-1 rounded-full px-2 text-[13px] text-[var(--muted)] hover:text-[var(--text)]">
            <X className="size-3.5" aria-hidden="true" /> Clear
          </Link>
        ) : null}
      </summary>
      <div className="space-y-3 border-t border-[var(--border)] px-4 py-3">
        <div role="group" aria-label="Post type" className="flex flex-wrap gap-1.5">
          <Link href={feedHref(base, { ...here, type: undefined, page: 1 })} className={chip(!filters.type)} aria-current={!filters.type ? "true" : undefined}>
            All types
          </Link>
          {TYPES.map((t) => (
            <Link key={t.id} href={feedHref(base, { ...here, type: filters.type === t.id ? undefined : t.id, page: 1 })} className={chip(filters.type === t.id)} aria-current={filters.type === t.id ? "true" : undefined} data-filter-type={t.id}>
              {t.label}
            </Link>
          ))}
        </div>
        {tagsById.length ? (
          <div role="group" aria-label="Tags" className="flex flex-wrap gap-1.5">
            {tagsById.map((t) => (
              <TagChip key={t.id} tag={t} on={filters.tag === t.slug} href={feedHref(base, { ...here, tag: filters.tag === t.slug ? undefined : t.slug, page: 1 })} />
            ))}
          </div>
        ) : null}
        <Link href={feedHref(base, { ...here, saved: !filters.saved || undefined, page: 1 })} className={chip(!!filters.saved)} aria-current={filters.saved ? "true" : undefined} data-filter-saved>
          <Bookmark className={`size-3.5 ${filters.saved ? "fill-current" : ""}`} aria-hidden="true" /> Saved only
        </Link>
      </div>
    </details>
  );
  const sortBar = (
    <nav aria-label="Sort posts" className="flex items-center gap-1 text-[15px]">
      <span className="mr-1.5 font-medium text-[var(--text-soft)]">Sort</span>
      {SORTS.map((o) => {
        const on = sort === o.id;
        return (
          <Link
            key={o.id}
            href={feedHref(base, { ...here, sort: o.id, page: 1 })}
            aria-current={on ? "true" : undefined}
            className={`relative inline-flex h-10 items-center rounded-full px-3.5 transition before:absolute before:inset-x-0 before:-inset-y-0.5 sm:px-4 ${on ? "bg-[var(--primary-soft)] font-semibold text-[var(--primary-ink)]" : "font-medium text-[var(--text-soft)] hover:bg-black/[0.04] hover:text-black"}`}
          >
            {o.label}
          </Link>
        );
      })}
    </nav>
  );
  const pager =
    page > 1 || feed.has_more ? (
      <nav aria-label="Pages" className="flex items-center justify-between gap-3 pt-1 text-sm">
        {page > 1 ? (
          <Link href={feedHref(base, { ...here, page: page - 1 })} className="inline-flex h-11 items-center gap-1 rounded-full bg-white px-4 font-medium text-[var(--text-soft)] shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] hover:text-black">
            <ChevronLeft className="size-4" aria-hidden="true" /> {sort === "new" ? "Newer posts" : "Previous"}
          </Link>
        ) : (
          <span />
        )}
        <span className="text-sm text-[var(--muted)]">Page {page}</span>
        {feed.has_more ? (
          <Link href={feedHref(base, { ...here, page: page + 1 })} className="inline-flex h-11 items-center gap-1 rounded-full bg-white px-4 font-medium text-[var(--text-soft)] shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] hover:text-black">
            {sort === "new" ? "Older posts" : "More posts"} <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        ) : (
          <span />
        )}
      </nav>
    ) : null;
  const pills = (
    <ScrollRow label="Channels" outerClassName="-mx-1 lg:hidden" className="flex gap-2 overflow-x-auto px-1 py-1 text-sm [scrollbar-width:none]">
      {[{ id: null as string | null, name: "All" }, ...feed.channels.map((c) => ({ id: c.id as string | null, name: chLabel(c) }))].map((c) => {
        const on = channel === c.id;
        return (
          <Link
            key={c.id ?? "all"}
            href={feedHref(base, { ...here, ch: c.id, page: 1 })}
            aria-current={on ? "page" : undefined}
            className={`relative inline-flex h-9 shrink-0 items-center rounded-full px-3.5 font-medium whitespace-nowrap transition before:absolute before:inset-x-0 before:-inset-y-1 ${on ? "text-white shadow-sm" : "bg-white text-[var(--text-soft)] ring-1 ring-black/[0.07] hover:text-black hover:ring-black/15"}`}
            style={on ? { backgroundColor: color } : undefined}
          >
            {c.name}
          </Link>
        );
      })}
    </ScrollRow>
  );
  const header = selected ? (
    <section data-channel-header className="rounded-[var(--radius-card,16px)] bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
      <div className="flex items-start gap-3">
        <span className="flex size-10 shrink-0 items-center justify-center rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] text-[var(--primary-ink)]">
          <NamedIcon name={selected.icon} emoji={selected.emoji} fallback={<Hash className="size-5" aria-hidden="true" />} className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold tracking-tight">{selected.name}</h2>
          {selected.description ? <p className="mt-0.5 text-[15px] text-[var(--text-soft)]">{selected.description}</p> : null}
        </div>
        {info ? (
          <form action={channelMuteAction.bind(null, sub, selected.id, !info.muted)}>
            <button aria-label={info.muted ? "Unmute channel" : "Mute channel"} title={info.muted ? "Unmute: show unread again" : "Mute: no unread badge"} className="flex size-11 items-center justify-center rounded-full text-[var(--muted)] hover:bg-black/[0.05] hover:text-black">
              {info.muted ? <BellOff className="size-[18px]" aria-hidden="true" /> : <Bell className="size-[18px]" aria-hidden="true" />}
            </button>
          </form>
        ) : null}
      </div>
      {info ? (
        <details className="mt-2 border-t border-black/[0.06] pt-1" data-channel-info>
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium text-[var(--text-soft)] hover:text-black [&::-webkit-details-marker]:hidden">
            <Info className="size-4" aria-hidden="true" /> Info · {plural(info.members, words.member, words.members)}
          </summary>
          <div className="space-y-2 pb-1 text-sm">
            <p className="text-[var(--muted)]">
              {info.read_only ? "Read-only: only the team posts here." : info.posting_rule === "team" ? "Only the team posts here." : info.posting_rule === "tier" ? "Some tiers can post here; everyone can read and comment." : "Everyone here can post."}
              {info.muted ? " You muted this channel." : ""}
            </p>
            {info.people.length ? (
              <ul className="flex flex-wrap gap-1.5" aria-label="Who's here">
                {info.people.map((p) => (
                  <li key={p.contact_id} className="rounded-full bg-black/[0.04] px-2.5 py-1 text-[13px]">
                    {p.name}
                    {p.team ? <span className="ml-1 text-[var(--muted)]">· {words.TeamBadge}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </details>
      ) : null}
      {lock ? (
        <div data-channel-locked className="mt-3 rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] px-3 py-3 text-sm">
          <p className="flex items-center gap-2 font-semibold">
            <Lock className="size-4 shrink-0 text-[var(--primary-ink)]" aria-hidden="true" /> This channel is locked
          </p>
          <p className="mt-1 text-[var(--text-soft)]">
            {lock.mode === "tier"
              ? `It opens for ${lock.tiers?.length ? lock.tiers.map((t) => t.name).join(" or ") : "some"} members.`
              : lock.reward
                ? `It opens at ${lock.reward.min_points.toLocaleString("en-IN")} points (the “${lock.reward.name}” reward). You have ${lock.my_points.toLocaleString("en-IN")}${lock.reward.min_points > lock.my_points ? `: ${(lock.reward.min_points - lock.my_points).toLocaleString("en-IN")} to go` : ""}.`
                : "It opens with a points reward the team gives."}
          </p>
        </div>
      ) : null}
      {selected.read_only ? (
        <p data-read-only className="mt-2 flex items-center gap-2 rounded-[var(--radius-control,12px)] bg-black/[0.04] px-3 py-2 text-[13px] text-[var(--text-soft)]">
          <Lock className="size-3.5 shrink-0" aria-hidden="true" /> {selected.read_only_note || "This channel is read-only."}
        </p>
      ) : null}
    </section>
  ) : null;
  const pinned = feed.pinned_post ? (
    <Link href={postUrl(feed.pinned_post.id)} data-channel-pinned className="block rounded-[var(--radius-card,16px)] bg-[var(--primary-soft)] p-4 ring-1 ring-black/[0.04]">
      <p className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--primary-ink)]">
        <Pin className="size-3.5" aria-hidden="true" /> Pinned in this channel
      </p>
      {feed.pinned_post.title ? <p className="mt-1 font-semibold">{feed.pinned_post.title}</p> : null}
      <p className="mt-0.5 line-clamp-3 text-sm text-[var(--text-soft)]">{feed.pinned_post.body}</p>
    </Link>
  ) : null;
  return (
    <div className="space-y-4">
      {header}
      {pinned}
      {postable.length && pending.approval && !roles.me ? <p className="px-1 text-sm text-[var(--text-soft)]">The {words.team} {words.teamPlural ? "check" : "checks"} new posts here before everyone sees them.</p> : null}
      {postable.length ? (
        <div id="compose" className="scroll-mt-20">
          <Composer
            sub={sub}
            communityId={communityId}
            channels={postable}
            defaultChannel={postable.some((c) => c.id === channel) ? channel! : postable[0]!.id}
            tags={options.tags}
            memberPolls={options.member_polls || !!roles.me}
            avatar={<PersonAvatar name={me} brand={color} />}
            open={compose}
          />
        </div>
      ) : null}
      {queue ? <ModQueue sub={sub} queue={queue} color={color} reports={reports ?? []} base={`${root}/community/${communityId}`} /> : null}
      {feed.channels.length > 1 ? pills : null}
      {page === 1 && pending.posts.length ? (
        <section aria-label="Waiting for approval" className="space-y-2">
          {pending.posts.map((q) => (
            <article key={q.id} data-pending-post className="rounded-2xl border border-dashed border-black/15 bg-white/70 p-4">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[13px] text-[var(--muted)]">
                <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">Waiting for approval</span>
                <span>{feed.channels.length > 1 ? `in # ${q.channel} · ` : ""}{TIME.format(new Date(q.created_at))}</span>
                <form action={deletePendingAction.bind(null, sub, q.id)} className="ml-auto">
                  <button className="text-[var(--muted)] hover:text-[var(--danger)]">Delete</button>
                </form>
              </p>
              {q.title ? <h2 className="mt-2 font-semibold">{q.title}</h2> : null}
              <p className="mt-1 line-clamp-4 text-[15px] whitespace-pre-wrap text-[var(--text-soft)]">{q.body}</p>
              {q.image_url ? (
                // eslint-disable-next-line @next/next/no-img-element -- the member's own upload
                <img src={q.image_url} alt="" loading="lazy" className="mt-2 max-h-60 w-full rounded-xl object-cover opacity-80" />
              ) : null}
            </article>
          ))}
        </section>
      ) : null}
      {filterPanel}
      {feed.posts.length > 1 || page > 1 ? sortBar : null}
      {feed.posts.length === 0 && page > 1 ? (
        <div className="rounded-2xl bg-white px-6 py-10 text-center shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
          <p className="font-semibold">No more posts</p>
          <Link href={feedHref(base, { ...here, page: 1 })} className="mt-2 inline-block text-sm font-medium underline underline-offset-2" style={{ color: "var(--primary-ink)" }}>
            Back to the first page
          </Link>
        </div>
      ) : feed.posts.length === 0 && filtered ? (
        <EmptyState
          icon={filters.saved ? Bookmark : SlidersHorizontal}
          title={filters.saved ? "Nothing saved here yet" : "No posts match"}
          color={color}
          testId="feed-filtered"
          action={
            <Link href={feedHref(base, { ch: channel, sort })} className="inline-flex h-11 items-center rounded-full bg-[var(--primary)] px-5 text-sm font-semibold text-[var(--primary-fg)]">
              Show all posts
            </Link>
          }
        >
          {filters.saved ? "Tap the bookmark on a post to keep it for later." : `Nothing ${activeTag ? `tagged #${activeTag.name}` : "of this kind"} yet.`}
        </EmptyState>
      ) : feed.posts.length === 0 ? (
        <EmptyState icon={MessageCircle} title="No posts yet" color={color}>
          Start the conversation: say hello and introduce yourself.
        </EmptyState>
      ) : null}
      {feed.posts.map((p) => {
        const role = authorRole(p.author, roles.roles);
        const poll = polls.get(p.id) ?? null;
        return (
          <PostCard
            key={p.id}
            sub={sub}
            post={p}
            url={postUrl(p.id)}
            tagHref={(slug) => feedHref(base, { ...here, tag: slug, page: 1 })}
            color={color}
            poll={poll}
            communityId={communityId}
            showHidden={!!roles.me}
            badges={
              <>
                <RoleBadge role={role} color={color} teamLabel={words.TeamBadge} />
                <MemberLevel level={p.author.contact_id ? levels[p.author.contact_id] : null} looks={looks} />
                <NameBadges all={earned} id={p.author.contact_id} />
                <TierBadge badge={p.author.contact_id ? (badges as Record<string, Parameters<typeof TierBadge>[0]["badge"]>)[p.author.contact_id] : null} />
              </>
            }
            meta={
              <>
                {sort === "active" && p.active_at && p.active_at !== p.created_at ? ` · Last comment ${TIME.format(new Date(p.active_at))}` : ""}
                {feed.channels.length > 1 && chName[p.channel_id] ? (
                  <>
                    {" "}
                    · <span className="font-medium">{chName[p.channel_id]}</span>
                  </>
                ) : null}
              </>
            }
            menu={roles.me ? <ModPostMenu sub={sub} postId={p.id} pinned={p.pinned} poll={poll ? { closed: poll.closed } : null} canDelete={canRemove(roles.me, p.author, roles.roles)} hidden={!!p.hidden} /> : null}
          />
        );
      })}
      {pager}
    </div>
  );
}
