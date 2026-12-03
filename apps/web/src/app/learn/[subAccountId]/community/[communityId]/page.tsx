import { communityFeed } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { ArrowLeft, Heart, MessageCircle, Pin } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { currentStudent } from "@/lib/learn";
import { likeAction, memberPostAction } from "../../actions";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false } };
const TIME = new Intl.DateTimeFormat("en-IN", { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export default async function MemberFeed({ params, searchParams }: { params: Promise<{ subAccountId: string; communityId: string }>; searchParams: Promise<{ ch?: string }> }) {
  const { subAccountId, communityId } = await params;
  const ch = (await searchParams).ch ?? null;
  const contactId = await currentStudent(subAccountId);
  if (!contactId) redirect(`/learn/${subAccountId}`);
  const feed = await withService(getDatabase(), (tx) => communityFeed(tx, subAccountId, contactId, communityId, ch));
  if (!feed) notFound();
  const base = `/learn/${subAccountId}/community/${communityId}`;
  const postable = feed.channels.filter((c) => !c.team_only);
  const chName = Object.fromEntries(feed.channels.map((c) => [c.id, c.name]));
  return (
    <main className="min-h-screen bg-[#f6f6f8] text-[#0b0b10]">
      <header className="border-b border-black/5 bg-white">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-5 py-3">
          <Link href={`/learn/${subAccountId}`} className="text-black/50 hover:text-black" aria-label="Home"><ArrowLeft className="size-5" /></Link>
          <p className="font-semibold">{feed.community.name}</p>
          <Link href={`/learn/${subAccountId}/account`} className="ml-auto text-sm text-black/60 hover:text-black">My account</Link>
        </div>
        <nav className="mx-auto flex max-w-4xl gap-1 overflow-x-auto px-5 pb-2 text-sm">
          <Link href={base} className={`rounded-full px-3 py-1 ${!ch ? "bg-black text-white" : "bg-black/5 text-black/70"}`}>All</Link>
          {feed.channels.map((c) => <Link key={c.id} href={`${base}?ch=${c.id}`} className={`rounded-full px-3 py-1 whitespace-nowrap ${ch === c.id ? "bg-black text-white" : "bg-black/5 text-black/70"}`}># {c.name}</Link>)}
        </nav>
      </header>
      <div className="mx-auto max-w-2xl space-y-4 px-5 py-6">
        {postable.length ? (
          <ActionForm action={memberPostAction.bind(null, subAccountId, communityId)} resetOnSuccess className="space-y-2 rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
            <div className="flex gap-2">
              <select name="channelId" defaultValue={postable.some((c) => c.id === ch) ? ch! : postable[0]!.id} aria-label="Channel" className="rounded-lg border border-black/10 bg-white px-2 text-sm">{postable.map((c) => <option key={c.id} value={c.id}># {c.name}</option>)}</select>
              <input name="title" placeholder="Title (optional)" aria-label="Title" className="min-w-0 flex-1 rounded-lg border border-black/10 px-3 py-2 text-sm outline-none" />
            </div>
            <textarea name="body" required rows={3} placeholder="Share something with the group…" aria-label="Write a post" className="w-full rounded-lg border border-black/10 px-3 py-2 text-[15px] outline-none" />
            <div className="flex justify-end"><SubmitButton size="sm">Post</SubmitButton></div>
          </ActionForm>
        ) : null}
        {feed.posts.length === 0 ? <p className="py-10 text-center text-black/50">No posts yet. Say hello!</p> : null}
        {feed.posts.map((p) => (
          <article key={p.id} className="rounded-2xl bg-white p-4 shadow-sm ring-1 ring-black/5">
            <p className="flex items-center gap-2 text-xs text-black/50">
              <span className="font-semibold text-black">{p.author.name}</span>
              {p.author.team ? <span className="rounded bg-black px-1.5 py-0.5 text-[10px] font-semibold text-white">TEAM</span> : null}
              <span>in # {chName[p.channel_id]} · {TIME.format(new Date(p.created_at))}</span>
              {p.pinned ? <Pin className="ml-auto size-3.5" aria-label="Pinned" /> : null}
            </p>
            <Link href={`${base}/p/${p.id}`} className="block">
              {p.title ? <h2 className="mt-2 font-semibold">{p.title}</h2> : null}
              <p className="mt-1 line-clamp-6 text-[15px] whitespace-pre-wrap text-black/80">{p.body}</p>
            </Link>
            <div className="mt-3 flex items-center gap-4 text-sm text-black/60">
              <form action={likeAction.bind(null, subAccountId, communityId, p.id)}>
                <button aria-label={p.liked ? "Unlike" : "Like"} className={`inline-flex items-center gap-1 ${p.liked ? "text-rose-600" : ""}`}><Heart className={`size-4 ${p.liked ? "fill-current" : ""}`} /> {p.like_count}</button>
              </form>
              <Link href={`${base}/p/${p.id}`} className="inline-flex items-center gap-1 hover:text-black"><MessageCircle className="size-4" /> {p.comment_count}</Link>
            </div>
          </article>
        ))}
      </div>
    </main>
  );
}
