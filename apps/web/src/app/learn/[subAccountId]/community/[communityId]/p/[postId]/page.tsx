import { communityPost, studentPolls } from "@asr/core";
import { getDatabase, withService } from "@asr/db";
import { ArrowLeft, Heart } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requirePortal } from "../../../../_ui/load";
import { PortalShell } from "../../../../_ui/shell";
import { ConfirmSubmit } from "../../../../_ui/confirm-submit";
import { PortalPoll } from "../../../../_ui/poll";
import { deleteOwnAction, likeAction, memberCommentAction } from "../../../../actions";
import { plural } from "@/lib/plural";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false } };
const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

export default async function MemberPost({ params }: { params: Promise<{ subAccountId: string; communityId: string; postId: string }> }) {
  const { subAccountId, communityId, postId } = await params;
  const { contactId, home, space, color } = await requirePortal(subAccountId);
  const post = await withService(getDatabase(), (tx) => communityPost(tx, subAccountId, contactId, postId));
  if (!post || post.community_id !== communityId) notFound();
  const poll = (await withService(getDatabase(), (tx) => studentPolls(tx, subAccountId, contactId, [post.id]))).get(post.id);
  const general = space.general?.id === communityId;
  const back = general ? `/learn/${subAccountId}` : `/learn/${subAccountId}/groups/${communityId}`;
  const badge = (team: boolean) => (team ? <span className="rounded bg-black px-1.5 py-0.5 text-[10px] font-semibold text-white">TEAM</span> : null);
  return (
    <PortalShell sub={subAccountId} tab={general ? "community" : "groups"} home={home}>
      <div className="mx-auto max-w-2xl space-y-4 px-4 py-5 sm:px-5">
        <Link href={back} className="inline-flex items-center gap-1.5 text-sm text-black/60 hover:text-black"><ArrowLeft className="size-4" /> Back to {general ? "the community" : (space.groups.find((g) => g.id === communityId)?.name ?? "the group")}</Link>
        <article className="rounded-2xl bg-white p-5 shadow-sm ring-1 ring-black/5">
          <p className="flex items-center gap-2 text-xs text-black/50"><span className="font-semibold text-black">{post.author.name}</span>{badge(post.author.team)}<span>{TIME.format(new Date(post.created_at))}</span></p>
          {post.title ? <h1 className="mt-2 text-xl font-bold">{post.title}</h1> : null}
          <p className="mt-2 text-[15px] whitespace-pre-wrap text-black/80">{post.body}</p>
          {post.image_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- any https image, chosen by the team
            <img src={post.image_url} alt="" className="mt-3 max-h-[32rem] w-full rounded-lg object-contain" />
          ) : null}
          {poll ? <PortalPoll sub={subAccountId} communityId={communityId} poll={poll} color={color} /> : null}
          <div className="mt-3 flex items-center gap-4 text-sm text-black/60">
            <form action={likeAction.bind(null, subAccountId, communityId, post.id)}><button aria-label={post.liked ? "Unlike" : "Like"} className={`inline-flex items-center gap-1 ${post.liked ? "text-rose-600" : ""}`}><Heart className={`size-4 ${post.liked ? "fill-current" : ""}`} /> {post.like_count}</button></form>
            {post.mine ? <form action={deleteOwnAction.bind(null, subAccountId, communityId, "post", post.id, post.id)}><ConfirmSubmit message="Delete your post? Its comments go with it." className="text-xs text-red-600 hover:underline">Delete my post</ConfirmSubmit></form> : null}
          </div>
        </article>
        <section className="space-y-3">
          <h2 className="text-sm font-semibold">{plural(post.comments.length, "comment")}</h2>
          {post.comments.map((c) => (
            <div key={c.id} className="rounded-xl bg-white px-4 py-3 shadow-sm ring-1 ring-black/5">
              <p className="flex items-center gap-2 text-xs text-black/50"><span className="font-semibold text-black">{c.author.name}</span>{badge(c.author.team)}<span>{TIME.format(new Date(c.created_at))}</span>
                {c.mine ? <form action={deleteOwnAction.bind(null, subAccountId, communityId, "comment", c.id, post.id)} className="ml-auto"><ConfirmSubmit message="Delete your comment?" className="text-red-600 hover:underline">Delete</ConfirmSubmit></form> : null}
              </p>
              <p className="mt-1 text-[15px] whitespace-pre-wrap">{c.body}</p>
            </div>
          ))}
          <ActionForm action={memberCommentAction.bind(null, subAccountId, communityId, post.id)} resetOnSuccess className="space-y-2">
            <textarea name="body" required rows={2} placeholder="Write a comment… (@Name mentions someone)" aria-label="Write a comment" className="w-full rounded-xl border border-black/10 bg-white px-3 py-2 text-[15px] outline-none" />
            <SubmitButton size="sm">Comment</SubmitButton>
          </ActionForm>
        </section>
      </div>
    </PortalShell>
  );
}
