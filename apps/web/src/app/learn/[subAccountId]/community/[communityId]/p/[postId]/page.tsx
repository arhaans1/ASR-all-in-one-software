import { communityPost, portalWords, studentCommunityRoles, studentPolls, studentTierBadges, type TierBadge as TierBadgeData } from "@asr/core";
import { ArrowLeft, Bell, BellOff, Heart } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { requirePortal } from "../../../../_ui/load";
import { PortalShell } from "../../../../_ui/shell";
import { ConfirmSubmit } from "../../../../_ui/confirm-submit";
import { PortalPoll } from "../../../../_ui/poll";
import { PersonAvatar } from "../../../../_ui/level";
import { ModDeleteComment, ModPostMenu } from "../../../../_ui/moderation";
import { authorRole, canRemove, RoleBadge } from "../../../../_ui/role-badge";
import { TierBadge } from "../../../../_ui/tier-badge";
import { OwnCommentBlock, OwnPost } from "../../../../_ui/own-edit";
import { ReplyButton, ReplyThread } from "../../../../_ui/reply-thread";
import { commentLikeAction, deleteOwnAction, editOwnCommentAction, editOwnPostAction, followPostAction, likeAction, memberCommentAction, memberReplyAction } from "../../../../actions";
import { plural } from "@/lib/plural";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { portalTx } from "@/lib/learn";
import { portalBase, portalHome } from "@/lib/portal-base";
import { LinkedText } from "@/components/linked-text";
import { PostVideo } from "@/components/post-video";

export const dynamic = "force-dynamic";
export const metadata = { robots: { index: false } };
const TIME = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
const CLOCK = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, hour: "numeric", minute: "2-digit" });
const DAY = new Intl.DateTimeFormat("en-IN", { timeZone: DEFAULT_TIME_ZONE, day: "numeric", month: "short" });
/** A comment's time, short enough that its actions stay on one line on phones: the time today, else the date (full on hover). */
function CommentTime({ at, edited }: { at: string; edited: boolean }) {
  const d = new Date(at);
  const recent = Date.now() - d.getTime() < 20 * 3600_000;
  return (
    <time dateTime={at} title={TIME.format(d)} className="whitespace-nowrap">
      {recent ? CLOCK.format(d) : DAY.format(d)}
      {edited ? " · Edited" : ""}
    </time>
  );
}

export default async function MemberPost({ params }: { params: Promise<{ subAccountId: string; communityId: string; postId: string }> }) {
  const { subAccountId, communityId, postId } = await params;
  const base = await portalBase(subAccountId);
  const { contactId, home, space, color } = await requirePortal(subAccountId);
  const post = await portalTx((tx) => communityPost(tx, subAccountId, contactId, postId));
  if (!post || post.community_id !== communityId) notFound();
  const [poll, roles, tiers] = await portalTx(async (tx) => [
    (await studentPolls(tx, subAccountId, contactId, [post.id])).get(post.id),
    await studentCommunityRoles(tx, subAccountId, contactId, communityId),
    // Tier badges next to names (docs/COMMUNITY.md "Tiers").
    await studentTierBadges(tx, subAccountId, [post.author.contact_id, ...post.comments.map((c) => c.author.contact_id)]).catch(() => ({}) as Record<string, TierBadgeData>),
  ] as const);
  const general = space.general?.id === communityId;
  const back = general ? portalHome(base) : `${base}/groups/${communityId}`;
  const badge = (author: { team: boolean; contact_id?: string }) => (
    <>
      <RoleBadge role={authorRole(author, roles.roles)} color={color} teamLabel={portalWords(home.branding).TeamBadge} />
      <TierBadge badge={author.contact_id ? tiers[author.contact_id] : null} />
    </>
  );
  const me = (home.student.first_name ?? home.student.email ?? "You").trim() || "You";
  const commentLike = (c: (typeof post.comments)[number]) => (
    <form action={commentLikeAction.bind(null, subAccountId, c.id)}>
      <button aria-label={c.liked ? "Unlike comment" : "Like comment"} className={`inline-flex items-center gap-1 hover:text-black ${c.liked ? "text-rose-600 hover:text-rose-700" : ""}`}>
        <Heart className={`size-3.5 ${c.liked ? "fill-current" : ""}`} />
        {c.like_count ? c.like_count : "Like"}
      </button>
    </form>
  );
  // Replies sit under their top-level comment (one level; docs/COMMUNITY.md "Replies to comments").
  const tops = post.comments.filter((c) => !c.parent_id);
  const repliesOf = (id: string) => post.comments.filter((c) => c.parent_id === id);
  const comment = (c: (typeof post.comments)[number]) => (
    <div className="flex gap-3">
      <PersonAvatar name={c.author.name} team={authorRole(c.author, roles.roles) === "team"} brand={color} size="sm" />
      <div className="min-w-0 flex-1">
        {c.mine ? (
          <OwnCommentBlock
            body={c.body}
            save={editOwnCommentAction.bind(null, subAccountId, c.id)}
            header={<p className="flex items-center gap-1.5 text-xs"><span className="font-semibold text-black">{c.author.name}</span>{badge(c.author)}</p>}
            footer={
              <>
                <CommentTime at={c.created_at} edited={!!c.edited_at} />
                {commentLike(c)}
                <ReplyButton name="" />
                <form action={deleteOwnAction.bind(null, subAccountId, communityId, "comment", c.id, post.id)}>
                  <ConfirmSubmit message={c.parent_id ? "Delete your reply?" : "Delete your comment? Its replies go with it."} className="text-red-600 hover:underline">Delete</ConfirmSubmit>
                </form>
              </>
            }
          />
        ) : (
          <>
            <div className="rounded-2xl rounded-tl-sm bg-black/[0.035] px-3.5 py-2.5">
              <p className="flex items-center gap-1.5 text-xs"><span className="font-semibold text-black">{c.author.name}</span>{badge(c.author)}</p>
              <LinkedText text={c.body} className="mt-0.5 text-[15px] whitespace-pre-wrap break-words" />
            </div>
            <p data-tap-row className="mt-1 flex flex-wrap items-center gap-x-3.5 gap-y-1 px-1 text-xs text-black/45">
              <CommentTime at={c.created_at} edited={!!c.edited_at} />
              {commentLike(c)}
              <ReplyButton name={c.author.name === "Member" ? "" : c.author.name} />
              {canRemove(roles.me, c.author, roles.roles) ? <ModDeleteComment sub={subAccountId} commentId={c.id} /> : null}
            </p>
          </>
        )}
      </div>
    </div>
  );
  return (
    <PortalShell sub={subAccountId} tab={general ? "community" : "groups"} home={home} active={{ community: communityId }} rail>
      <div className="mx-auto max-w-2xl space-y-4 px-4 pt-4 pb-6 sm:px-6 sm:pt-6">
        <Link href={back} className="-my-1 -ml-1 inline-flex h-11 max-w-full items-center gap-1.5 px-1 text-sm font-medium text-black/55 hover:text-black"><ArrowLeft className="size-4 shrink-0" /> Back to {general ? "the community" : (space.groups.find((g) => g.id === communityId)?.name ?? "the group")}</Link>
        <article className="rounded-2xl bg-white p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] sm:p-6">
          <div className="flex items-center gap-3">
            <PersonAvatar name={post.author.name} team={authorRole(post.author, roles.roles) === "team"} brand={color} />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-sm"><span className="truncate font-semibold">{post.author.name}</span>{badge(post.author)}</p>
              <p className="text-xs text-black/45">{TIME.format(new Date(post.created_at))}{post.edited_at ? " · Edited" : ""}{post.pinned ? " · Pinned" : ""}</p>
            </div>
            {roles.me ? <ModPostMenu sub={subAccountId} postId={post.id} pinned={post.pinned} poll={poll ? { closed: poll.closed } : null} canDelete={canRemove(roles.me, post.author, roles.roles)} after={back} /> : null}
          </div>
          <OwnPost
            title={post.title}
            body={post.body}
            save={post.can_edit ? editOwnPostAction.bind(null, subAccountId, post.id, !!post.image_url) : null}
          />
          <PostVideo body={post.body} title={post.title} />
          {post.image_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- any https image, chosen by the team
            <img src={post.image_url} alt="" className="mt-4 max-h-[32rem] w-full rounded-xl object-contain" />
          ) : null}
          {poll ? <PortalPoll sub={subAccountId} communityId={communityId} poll={poll} color={color} /> : null}
          <div className="mt-4 -mb-2 flex items-center gap-1 border-t border-black/[0.06] pt-2 text-sm text-black/55">
            <form action={likeAction.bind(null, subAccountId, communityId, post.id)}>
              <button aria-label={post.liked ? "Unlike" : "Like"} className={`inline-flex h-11 items-center gap-1.5 rounded-full px-3 tabular-nums hover:bg-black/[0.04] ${post.liked ? "text-rose-600" : ""}`}>
                <Heart className={`size-4 ${post.liked ? "fill-current" : ""}`} /> {post.like_count}
              </button>
            </form>
            {post.mine ? null : (
              // Follow: new comments come to the bell (docs/COMMUNITY.md "Following posts"); commenting follows too.
              <form action={followPostAction.bind(null, subAccountId, post.id, !post.following)}>
                <button
                  title={post.following ? "You get a notification when someone comments. Click to stop." : "Get a notification when someone comments"}
                  className="inline-flex h-11 items-center gap-1.5 rounded-full px-3 hover:bg-black/[0.04]"
                >
                  {post.following ? <BellOff className="size-4" /> : <Bell className="size-4" />} {post.following ? "Unfollow" : "Follow"}
                </button>
              </form>
            )}
            {post.mine ? (
              <form action={deleteOwnAction.bind(null, subAccountId, communityId, "post", post.id, post.id)} className="ml-auto">
                <ConfirmSubmit message="Delete your post? Its comments go with it." className="inline-flex h-11 items-center rounded-full px-3 text-[13px] text-red-600 hover:bg-red-50">Delete my post</ConfirmSubmit>
              </form>
            ) : null}
          </div>
        </article>
        <section className="rounded-2xl bg-white p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] sm:p-6">
          <h2 className="text-[15px] font-semibold">{plural(post.comments.length, "comment")}</h2>
          {tops.length ? (
            <ul className="mt-4 space-y-4">
              {tops.map((c) => (
                <li key={c.id}>
                  <ReplyThread save={memberReplyAction.bind(null, subAccountId, c.id)}>
                    {comment(c)}
                    {repliesOf(c.id).length ? (
                      <ul className="mt-3 ml-11 space-y-3">
                        {repliesOf(c.id).map((r) => <li key={r.id}>{comment(r)}</li>)}
                      </ul>
                    ) : null}
                  </ReplyThread>
                </li>
              ))}
            </ul>
          ) : null}
          <ActionForm action={memberCommentAction.bind(null, subAccountId, communityId, post.id)} resetOnSuccess className="mt-5 flex gap-3 border-t border-black/[0.06] pt-4">
            <PersonAvatar name={me} brand={color} size="sm" />
            <div className="min-w-0 flex-1 space-y-2">
              <textarea name="body" required rows={2} placeholder="Write a comment… (@Name mentions someone)" aria-label="Write a comment" className="w-full rounded-xl border border-black/10 bg-white px-3 py-2 text-base outline-none focus:border-black/25" />
              <SubmitButton className="h-11">Comment</SubmitButton>
            </div>
          </ActionForm>
        </section>
      </div>
    </PortalShell>
  );
}
