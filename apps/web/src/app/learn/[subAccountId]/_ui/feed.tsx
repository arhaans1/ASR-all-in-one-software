import { studentPendingPosts, studentPolls, type CommunityFeed } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { Heart, MessageCircle, Pin } from "lucide-react";
import Link from "next/link";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { deletePendingAction, likeAction, memberPostAction } from "../actions";
import { MemberImageField } from "./image-field";
import { PortalPoll } from "./poll";
import { plural } from "@/lib/plural";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/**
 * A community or group feed: channel filter, the post box and the posts. `base` is the page the
 * channel links go to (the Community tab or the group's page).
 */
export async function Feed({ sub, contactId, feed, base, channel, color }: { sub: string; contactId: string; feed: CommunityFeed; base: string; channel: string | null; color: string }) {
  const communityId = feed.community.id;
  const [polls, pending] = await withService(getDatabase(), async (tx) => [
    await studentPolls(tx, sub, contactId, feed.posts.map((p) => p.id)),
    await studentPendingPosts(tx, sub, contactId, communityId),
  ] as const);
  const postable = feed.channels.filter((c) => !c.team_only);
  const chName = Object.fromEntries(feed.channels.map((c) => [c.id, c.name]));
  const postUrl = (id: string) => `/learn/${sub}/community/${communityId}/p/${id}`;
  return (
    <div className="space-y-4">
      {feed.channels.length > 1 ? (
        <nav aria-label="Channels" className="-mx-1 flex gap-1.5 overflow-x-auto px-1 pb-1 text-sm">
          <Link href={base} className={`rounded-full px-3 py-1 whitespace-nowrap ${!channel ? "text-white" : "bg-black/5 text-black/70"}`} style={!channel ? { backgroundColor: color } : undefined}>
            All
          </Link>
          {feed.channels.map((c) => (
            <Link
              key={c.id}
              href={`${base}?ch=${c.id}`}
              className={`rounded-full px-3 py-1 whitespace-nowrap ${channel === c.id ? "text-white" : "bg-black/5 text-black/70"}`}
              style={channel === c.id ? { backgroundColor: color } : undefined}
            >
              # {c.name}
            </Link>
          ))}
        </nav>
      ) : null}
      {postable.length ? (
        <ActionForm action={memberPostAction.bind(null, sub, communityId)} resetOnSuccess className="space-y-2 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
          <div className="flex gap-2">
            {postable.length > 1 ? (
              <select name="channelId" defaultValue={postable.some((c) => c.id === channel) ? channel! : postable[0]!.id} aria-label="Channel" className="rounded-lg border border-black/10 bg-white px-2 text-sm">
                {postable.map((c) => (
                  <option key={c.id} value={c.id}># {c.name}</option>
                ))}
              </select>
            ) : (
              <input type="hidden" name="channelId" value={postable[0]!.id} />
            )}
            <input name="title" placeholder="Title (optional)" aria-label="Title" className="min-w-0 flex-1 rounded-lg border border-black/10 px-3 py-2 text-sm outline-none" />
          </div>
          <textarea name="body" rows={3} placeholder="Write something… (type @ and a name to mention someone)" aria-label="Write a post" className="w-full rounded-lg border border-black/10 px-3 py-2 text-[15px] outline-none" />
          <div className="flex flex-wrap items-end justify-between gap-2">
            <MemberImageField />
            <SubmitButton size="sm">Post</SubmitButton>
          </div>
          {pending.approval ? <p className="text-xs text-black/50">The team checks new posts here before everyone sees them.</p> : null}
        </ActionForm>
      ) : null}
      {pending.posts.length ? (
        <section aria-label="Waiting for approval" className="space-y-2">
          {pending.posts.map((q) => (
            <article key={q.id} data-pending-post className="rounded-2xl border border-dashed border-black/15 bg-white/70 p-4">
              <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-black/50">
                <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800">Waiting for approval</span>
                <span>{feed.channels.length > 1 ? `in # ${q.channel} · ` : ""}{TIME.format(new Date(q.created_at))}</span>
                <form action={deletePendingAction.bind(null, sub, q.id)} className="ml-auto">
                  <button className="text-black/50 hover:text-rose-600">Delete</button>
                </form>
              </p>
              {q.title ? <h2 className="mt-2 font-semibold">{q.title}</h2> : null}
              <p className="mt-1 line-clamp-4 text-[15px] whitespace-pre-wrap text-black/70">{q.body}</p>
              {q.image_url ? (
                // eslint-disable-next-line @next/next/no-img-element -- the member's own upload
                <img src={q.image_url} alt="" loading="lazy" className="mt-2 max-h-60 w-full rounded-lg object-cover opacity-80" />
              ) : null}
            </article>
          ))}
        </section>
      ) : null}
      {feed.posts.length === 0 ? <p className="py-10 text-center text-black/50">No posts yet. Say hello!</p> : null}
      {feed.posts.map((p) => (
        <article key={p.id} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-black/50">
            <span className="font-semibold text-black">{p.author.name}</span>
            {p.author.team ? <span className="rounded bg-black px-1.5 py-0.5 text-[10px] font-semibold text-white">TEAM</span> : null}
            <span>
              {feed.channels.length > 1 ? `in # ${chName[p.channel_id]} · ` : ""}
              {TIME.format(new Date(p.created_at))}
            </span>
            {p.pinned ? <Pin className="ml-auto size-3.5" aria-label="Pinned" /> : null}
          </p>
          <Link href={postUrl(p.id)} className="block">
            {p.title ? <h2 className="mt-2 font-semibold">{p.title}</h2> : null}
            <p className="mt-1 line-clamp-6 text-[15px] whitespace-pre-wrap text-black/80">{p.body}</p>
            {p.image_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- an https image chosen by the team, or a member's upload
              <img src={p.image_url} alt="" loading="lazy" className="mt-2 max-h-80 w-full rounded-lg object-cover" />
            ) : null}
          </Link>
          {polls.get(p.id) ? <PortalPoll sub={sub} communityId={communityId} poll={polls.get(p.id)!} color={color} /> : null}
          <div className="mt-3 flex items-center gap-4 text-sm text-black/60">
            <form action={likeAction.bind(null, sub, communityId, p.id)}>
              <button aria-label={p.liked ? "Unlike" : "Like"} className={`inline-flex items-center gap-1 ${p.liked ? "text-rose-600" : ""}`}>
                <Heart className={`size-4 ${p.liked ? "fill-current" : ""}`} /> {p.like_count}
              </button>
            </form>
            <Link href={postUrl(p.id)} aria-label={plural(p.comment_count, "comment")} className="inline-flex items-center gap-1 hover:text-black">
              <MessageCircle className="size-4" /> {p.comment_count}
            </Link>
          </div>
        </article>
      ))}
    </div>
  );
}
