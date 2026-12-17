import { channelInfo, FEED_PAGE_SIZE, moderatorQueue, studentTierBadges, portalWords, studentCommunityRoles, studentPendingPosts, studentPolls, type CommunityFeed, type FeedSort, type PortalWords } from "@asr/core";
import { BellOff, Bell, ChevronLeft, ChevronRight, Hash, Heart, Info, Lock, MessageCircle, Pin } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { channelMuteAction, deletePendingAction, likeAction, memberPostAction } from "../actions";
import { NamedIcon } from "./icon";
import { TierBadge } from "./tier-badge";
import { MemberImageField } from "./image-field";
import { ModPostMenu, ModQueue } from "./moderation";
import { authorRole, canRemove, RoleBadge } from "./role-badge";
import { PersonAvatar } from "./level";
import { PortalPoll } from "./poll";
import { plural } from "@/lib/plural";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { portalTx } from "@/lib/learn";
import { portalBase } from "@/lib/portal-base";
import { ScrollRow } from "./scroll-row";
import { EmptyState } from "./ui";
import { PostVideoPreview } from "@/components/post-video";

const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

const SORTS: { id: FeedSort; label: string }[] = [
  { id: "new", label: "New" },
  { id: "active", label: "Active" },
  { id: "top", label: "Top" },
];

/** A feed address: channel, sort and page, leaving out the defaults. */
export function feedHref(base: string, view: { ch?: string | null; sort?: FeedSort; page?: number }) {
  const q = new URLSearchParams();
  if (view.ch) q.set("c", view.ch);
  if (view.sort && view.sort !== "new") q.set("sort", view.sort);
  if (view.page && view.page > 1) q.set("page", String(view.page));
  const qs = q.toString();
  return qs ? `${base}?${qs}` : base;
}

/**
 * A community or group feed: channel filter, sort, the post box and the posts, a page at a time
 * (docs/COMMUNITY.md "Sorting and older posts"). `base` is the page the channel links go to (the
 * Community tab or the group's page).
 */
export async function Feed({ sub, contactId, feed, base, channel, color, me, words = portalWords(), compose = false }: { sub: string; contactId: string; feed: CommunityFeed; base: string; channel: string | null; color: string; /** The member's name, for the composer's avatar. */ me: string; /** What the business calls members and its team (Branding). */ words?: PortalWords; /** Open the post box (the sidebar's Create post). */ compose?: boolean }) {
  const communityId = feed.community.id;
  const selected = channel ? (feed.channels.find((c) => c.id === channel) ?? null) : null;
  const [polls, pending, roles, badges, info] = await portalTx(async (tx) => [
    await studentPolls(tx, sub, contactId, feed.posts.map((p) => p.id)),
    await studentPendingPosts(tx, sub, contactId, communityId),
    await studentCommunityRoles(tx, sub, contactId, communityId),
    // Tier badges next to names (docs/COMMUNITY.md "Tiers").
    await studentTierBadges(tx, sub, [...feed.posts.map((p) => p.author.contact_id), feed.pinned_post?.author.contact_id]).catch(() => ({}) as Awaited<ReturnType<typeof studentTierBadges>>),
    selected ? await channelInfo(tx, sub, contactId, selected.id).catch(() => null) : null,
  ] as const);
  // Owners, admins and moderators (docs/COMMUNITY.md "Roles and moderation") moderate right here.
  const queue = roles.me ? await portalTx((tx) => moderatorQueue(tx, sub, contactId, communityId)) : null;
  // Where this member may post: each channel's rules (team only, read-only, some tiers) decided in the database.
  const postable = feed.channels.filter((c) => (c.can_post ?? !c.team_only) && (!selected || c.id === selected.id));
  // A channel's emoji stands in for the # (docs/COMMUNITY.md "Channels").
  const chLabel = (c: { name: string; emoji?: string | null }) => `${c.emoji || "#"} ${c.name}`;
  const chName = Object.fromEntries(feed.channels.map((c) => [c.id, chLabel(c)]));
  const root = await portalBase(sub);
  const postUrl = (id: string) => `${root}/community/${communityId}/p/${id}`;
  const sort: FeedSort = feed.sort ?? "new";
  const page = Math.floor((feed.offset ?? 0) / FEED_PAGE_SIZE) + 1;
  const sortBar = (
    <nav aria-label="Sort posts" className="flex items-center justify-end gap-1 text-xs">
      <span className="mr-1 text-black/45">Sort</span>
      {SORTS.map((o) => {
        const on = sort === o.id;
        return (
          <Link
            key={o.id}
            href={feedHref(base, { ch: channel, sort: o.id })}
            aria-current={on ? "true" : undefined}
            className={`relative inline-flex h-8 items-center rounded-full px-3 font-medium transition before:absolute before:inset-x-0 before:-inset-y-1.5 ${on ? "bg-black/[0.07] text-black" : "text-black/55 hover:bg-black/[0.04] hover:text-black"}`}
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
          <Link href={feedHref(base, { ch: channel, sort, page: page - 1 })} className="inline-flex h-11 items-center gap-1 rounded-full bg-white px-4 font-medium text-black/70 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] hover:text-black">
            <ChevronLeft className="size-4" aria-hidden="true" /> {sort === "new" ? "Newer posts" : "Previous"}
          </Link>
        ) : (
          <span />
        )}
        <span className="text-xs text-black/45">Page {page}</span>
        {feed.has_more ? (
          <Link href={feedHref(base, { ch: channel, sort, page: page + 1 })} className="inline-flex h-11 items-center gap-1 rounded-full bg-white px-4 font-medium text-black/70 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] hover:text-black">
            {sort === "new" ? "Older posts" : "More posts"} <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        ) : (
          <span />
        )}
      </nav>
    ) : null;
  const pills = (
    <ScrollRow label="Channels" outerClassName="-mx-1 lg:hidden" className="flex gap-2 overflow-x-auto px-1 py-1 text-[13px] [scrollbar-width:none]">
      {[{ id: null as string | null, name: "All" }, ...feed.channels.map((c) => ({ id: c.id as string | null, name: chLabel(c) }))].map((c) => {
        const on = channel === c.id;
        return (
          <Link
            key={c.id ?? "all"}
            href={feedHref(base, { ch: c.id, sort })}
            aria-current={on ? "page" : undefined}
            className={`relative inline-flex h-9 shrink-0 items-center rounded-full px-3.5 font-medium whitespace-nowrap transition before:absolute before:inset-x-0 before:-inset-y-1 ${on ? "text-white shadow-sm" : "bg-white text-black/65 ring-1 ring-black/[0.07] hover:text-black hover:ring-black/15"}`}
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
        <span className="flex size-10 shrink-0 items-center justify-center rounded-[var(--radius-control,12px)] bg-[var(--primary-soft)] text-[var(--primary)]">
          <NamedIcon name={selected.icon} emoji={selected.emoji} fallback={<Hash className="size-5" aria-hidden="true" />} className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-bold tracking-tight">{selected.name}</h2>
          {selected.description ? <p className="mt-0.5 text-sm text-black/60">{selected.description}</p> : null}
        </div>
        {info ? (
          <form action={channelMuteAction.bind(null, sub, selected.id, !info.muted)}>
            <button aria-label={info.muted ? "Unmute channel" : "Mute channel"} title={info.muted ? "Unmute: show unread again" : "Mute: no unread badge"} className="flex size-11 items-center justify-center rounded-full text-black/55 hover:bg-black/[0.05] hover:text-black">
              {info.muted ? <BellOff className="size-[18px]" aria-hidden="true" /> : <Bell className="size-[18px]" aria-hidden="true" />}
            </button>
          </form>
        ) : null}
      </div>
      {info ? (
        <details className="mt-2 border-t border-black/[0.06] pt-1" data-channel-info>
          <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 text-sm font-medium text-black/65 hover:text-black [&::-webkit-details-marker]:hidden">
            <Info className="size-4" aria-hidden="true" /> Info · {plural(info.members, words.member, words.members)}
          </summary>
          <div className="space-y-2 pb-1 text-sm">
            <p className="text-black/60">
              {info.read_only ? "Read-only: only the team posts here." : info.posting_rule === "team" ? "Only the team posts here." : info.posting_rule === "tier" ? "Some tiers can post here; everyone can read and comment." : "Everyone here can post."}
              {info.muted ? " You muted this channel." : ""}
            </p>
            {info.people.length ? (
              <ul className="flex flex-wrap gap-1.5" aria-label="Who's here">
                {info.people.map((p) => (
                  <li key={p.contact_id} className="rounded-full bg-black/[0.04] px-2.5 py-1 text-xs">
                    {p.name}
                    {p.team ? <span className="ml-1 text-black/45">· {words.TeamBadge}</span> : null}
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </details>
      ) : null}
      {selected.read_only ? (
        <p data-read-only className="mt-2 flex items-center gap-2 rounded-[var(--radius-control,12px)] bg-black/[0.04] px-3 py-2 text-[13px] text-black/65">
          <Lock className="size-3.5 shrink-0" aria-hidden="true" /> {selected.read_only_note || "This channel is read-only."}
        </p>
      ) : null}
    </section>
  ) : null;
  const pinned = feed.pinned_post ? (
    <Link href={postUrl(feed.pinned_post.id)} data-channel-pinned className="block rounded-[var(--radius-card,16px)] bg-[var(--primary-soft)] p-4 ring-1 ring-black/[0.04]">
      <p className="flex items-center gap-1.5 text-xs font-semibold text-[var(--primary)]">
        <Pin className="size-3.5" aria-hidden="true" /> Pinned in this channel
      </p>
      {feed.pinned_post.title ? <p className="mt-1 font-semibold">{feed.pinned_post.title}</p> : null}
      <p className="mt-0.5 line-clamp-3 text-sm text-black/70">{feed.pinned_post.body}</p>
    </Link>
  ) : null;
  return (
    <div className="space-y-4">
      {header}
      {pinned}
      {postable.length && pending.approval && !roles.me ? <p className="-mb-2 px-1 text-xs text-black/50">The {words.team} {words.teamPlural ? "check" : "checks"} new posts here before everyone sees them.</p> : null}
      {postable.length ? (
        <details id="compose" open={compose || undefined} className="group rounded-[var(--radius-card,16px)] bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] open:ring-black/10" data-composer>
          <summary className="flex cursor-pointer list-none items-center gap-3 p-3 sm:p-4 [&::-webkit-details-marker]:hidden">
            <PersonAvatar name={me} brand={color} />
            <span className="flex-1 rounded-full bg-black/[0.04] px-4 py-2.5 text-[15px] text-black/45 group-open:hidden">Write something…</span>
            <span className="hidden flex-1 text-sm font-semibold group-open:block">New post</span>
          </summary>
          <ActionForm action={memberPostAction.bind(null, sub, communityId)} resetOnSuccess className="space-y-3 border-t border-black/5 p-4">
            <input name="title" placeholder="Title (optional)" aria-label="Title" className="w-full border-0 bg-transparent p-0 text-lg font-semibold outline-none placeholder:text-black/30" />
            <textarea name="body" rows={4} placeholder="Write something… (type @ and a name to mention someone)" aria-label="Write a post" className="w-full resize-y border-0 bg-transparent p-0 text-base leading-relaxed outline-none placeholder:text-black/35" />
            <div className="flex flex-wrap items-center justify-between gap-3 border-t border-black/5 pt-3">
              <div className="flex flex-wrap items-center gap-3">
                <MemberImageField />
                {postable.length > 1 ? (
                  <select name="channelId" defaultValue={postable.some((c) => c.id === channel) ? channel! : postable[0]!.id} aria-label="Channel" className="h-10 rounded-lg border-0 bg-black/[0.04] px-3 text-base text-black/70 outline-none sm:text-sm">
                    {postable.map((c) => (
                      <option key={c.id} value={c.id}># {c.name}</option>
                    ))}
                  </select>
                ) : (
                  <input type="hidden" name="channelId" value={postable[0]!.id} />
                )}
              </div>
              <SubmitButton className="h-11">Post</SubmitButton>
            </div>
          </ActionForm>
        </details>
      ) : null}
      {queue ? <ModQueue sub={sub} queue={queue} color={color} /> : null}
      {feed.channels.length > 1 ? pills : null}
      {page === 1 && pending.posts.length ? (
        <section aria-label="Waiting for approval" className="space-y-2">
          {pending.posts.map((q) => (
            <article key={q.id} data-pending-post className="rounded-2xl border border-dashed border-black/15 bg-white/70 p-4">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-black/50">
                <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-800">Waiting for approval</span>
                <span>{feed.channels.length > 1 ? `in # ${q.channel} · ` : ""}{TIME.format(new Date(q.created_at))}</span>
                <form action={deletePendingAction.bind(null, sub, q.id)} className="ml-auto">
                  <button className="text-black/50 hover:text-rose-600">Delete</button>
                </form>
              </p>
              {q.title ? <h2 className="mt-2 font-semibold">{q.title}</h2> : null}
              <p className="mt-1 line-clamp-4 text-[15px] whitespace-pre-wrap text-black/70">{q.body}</p>
              {q.image_url ? (
                // eslint-disable-next-line @next/next/no-img-element -- the member's own upload
                <img src={q.image_url} alt="" loading="lazy" className="mt-2 max-h-60 w-full rounded-xl object-cover opacity-80" />
              ) : null}
            </article>
          ))}
        </section>
      ) : null}
      {feed.posts.length > 1 || page > 1 ? sortBar : null}
      {feed.posts.length === 0 && page > 1 ? (
        <div className="rounded-2xl bg-white px-6 py-10 text-center shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06]">
          <p className="font-semibold">No more posts</p>
          <Link href={feedHref(base, { ch: channel, sort })} className="mt-2 inline-block text-sm font-medium underline underline-offset-2" style={{ color }}>
            Back to the first page
          </Link>
        </div>
      ) : feed.posts.length === 0 ? (
        <EmptyState icon={MessageCircle} title="No posts yet" color={color}>
          Start the conversation: say hello and introduce yourself.
        </EmptyState>
      ) : null}
      {feed.posts.map((p) => (
        <article key={p.id} data-post={p.id} className="rounded-[var(--radius-card,16px)] bg-white shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] transition hover:ring-black/10">
          {p.pinned ? (
            <p className="flex items-center gap-1.5 border-b border-black/[0.06] px-4 py-2.5 text-xs font-semibold text-black/55 sm:px-5">
              <Pin className="size-3.5" aria-label="Pinned" /> Pinned
            </p>
          ) : null}
          <div className="p-4 sm:p-5">
            <div className="flex items-center gap-3">
              <PersonAvatar name={p.author.name} team={authorRole(p.author, roles.roles) === "team"} brand={color} />
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 text-sm">
                  <span className="truncate font-semibold">{p.author.name}</span>
                  <RoleBadge role={authorRole(p.author, roles.roles)} color={color} teamLabel={words.TeamBadge} />
                  <TierBadge badge={p.author.contact_id ? (badges as Record<string, Parameters<typeof TierBadge>[0]["badge"]>)[p.author.contact_id] : null} />
                </p>
                <p className="truncate text-xs text-black/45">
                  {TIME.format(new Date(p.created_at))}
                  {p.edited_at ? " · Edited" : ""}
                  {sort === "active" && p.active_at && p.active_at !== p.created_at ? ` · Last comment ${TIME.format(new Date(p.active_at))}` : ""}
                  {feed.channels.length > 1 && chName[p.channel_id] ? <> · <span className="font-medium text-black/55">{chName[p.channel_id]}</span></> : null}
                </p>
              </div>
              {roles.me ? (
                <ModPostMenu sub={sub} postId={p.id} pinned={p.pinned} poll={polls.get(p.id) ? { closed: polls.get(p.id)!.closed } : null} canDelete={canRemove(roles.me, p.author, roles.roles)} />
              ) : null}
            </div>
            <Link href={postUrl(p.id)} className="mt-3 block">
              {p.title ? <h2 className="text-[17px] leading-snug font-semibold">{p.title}</h2> : null}
              <p className={`${p.title ? "mt-1" : ""} line-clamp-5 text-[15px] leading-relaxed whitespace-pre-wrap text-black/75`}>{p.body}</p>
              {p.image_url ? (
                // eslint-disable-next-line @next/next/no-img-element -- an https image chosen by the team, or a member's upload
                <img src={p.image_url} alt="" loading="lazy" className="mt-3 max-h-96 w-full rounded-xl object-cover" />
              ) : (
                <PostVideoPreview body={p.body} />
              )}
            </Link>
            {polls.get(p.id) ? <PortalPoll sub={sub} communityId={communityId} poll={polls.get(p.id)!} color={color} /> : null}
            <div className="mt-2 -mb-2 -ml-3 flex items-center gap-1 text-sm text-black/55">
              <form action={likeAction.bind(null, sub, communityId, p.id)}>
                <button aria-label={p.liked ? "Unlike" : "Like"} className={`inline-flex h-11 items-center gap-1.5 rounded-full px-3 tabular-nums hover:bg-black/[0.04] ${p.liked ? "text-rose-600" : ""}`}>
                  <Heart className={`size-4 ${p.liked ? "fill-current" : ""}`} /> {p.like_count}
                </button>
              </form>
              <Link href={postUrl(p.id)} aria-label={plural(p.comment_count, "comment")} className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 hover:bg-black/[0.04] hover:text-black">
                <MessageCircle className="size-4" /> {p.comment_count ? plural(p.comment_count, "comment") : "Comment"}
              </Link>
            </div>
          </div>
        </article>
      ))}
      {pager}
    </div>
  );
}
