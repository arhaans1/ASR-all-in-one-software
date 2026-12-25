import { communityPost, portalWords, studentCommunityRoles, studentMemberLevels, studentPolls, studentTierBadges, type CommunityPost, type PostExtras, type ReactionSummary, type TierBadge as TierBadgeData } from "@asr/core";
import { ArrowLeft, Bell, BellOff, EyeOff, Lock } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { levelLooksFor, requirePortal } from "../../../../_ui/load";
import { PortalShell } from "../../../../_ui/shell";
import { PortalCanvas } from "../../../../_ui/ui";
import { ConfirmSubmit } from "../../../../_ui/confirm-submit";
import { PortalPoll } from "../../../../_ui/poll";
import { PersonAvatar } from "../../../../_ui/level";
import { ModDeleteComment, ModHideComment, ModPostMenu } from "../../../../_ui/moderation";
import { authorRole, canRemove, RoleBadge } from "../../../../_ui/role-badge";
import { TierBadge } from "../../../../_ui/tier-badge";
import { MemberLevel } from "../../../../_ui/level-badge";
import { NameBadges } from "../../../../_ui/member-badges";
import { nameBadgesFor } from "../../../../_ui/name-badges";
import { OwnCommentBlock, OwnPost } from "../../../../_ui/own-edit";
import { ReplyButton, ReplyThread } from "../../../../_ui/reply-thread";
import { deleteOwnAction, editOwnCommentAction, editOwnPostAction, followPostAction, memberCommentAction, memberReplyAction } from "../../../../actions";
import { Reactions } from "../../../../_ui/feed/reactions";
import { CountView, MediaGrid, PostActions, PostFiles } from "../../../../_ui/feed/post-parts";
import { LinkCard, TagChip } from "../../../../_ui/feed/post-card";
import { CommentField, ReportButton } from "../../../../_ui/feed/comment-parts";
import { plural } from "@/lib/plural";
import { DEFAULT_TIME_ZONE } from "@/lib/zone-time";
import { portalTx } from "@/lib/learn";
import { portalBase, portalHome } from "@/lib/portal-base";
import { LinkedText } from "@/components/linked-text";
import { PostVideo } from "@/components/post-video";

/** What community_post returns since Phase 2 (1445): the post's extras, and reactions and hiding on comments. */
type RichPost = CommunityPost &
  Partial<PostExtras> & {
    is_moderator?: boolean;
    read_only?: boolean;
    comments: (CommunityPost["comments"][number] & { reactions?: ReactionSummary; hidden?: boolean })[];
  };
type CommentSort = "oldest" | "newest" | "top";
const COMMENT_SORTS: { id: CommentSort; label: string }[] = [
  { id: "oldest", label: "Oldest" },
  { id: "newest", label: "Newest" },
  { id: "top", label: "Top" },
];
/** Replies shown before "View N more replies". */
const REPLIES_SHOWN = 2;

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

export default async function MemberPost({ params, searchParams }: { params: Promise<{ subAccountId: string; communityId: string; postId: string }>; searchParams: Promise<{ sort?: string }> }) {
  const { subAccountId, communityId, postId } = await params;
  const sp = await searchParams;
  const csort: CommentSort = sp.sort === "newest" || sp.sort === "top" ? sp.sort : "oldest";
  const base = await portalBase(subAccountId);
  const { contactId, home, space, color } = await requirePortal(subAccountId);
  const post = (await portalTx((tx) => communityPost(tx, subAccountId, contactId, postId))) as RichPost | null;
  if (!post || post.community_id !== communityId) notFound();
  const { levels: looks } = await levelLooksFor(subAccountId);
  const [poll, roles, tiers, levels] = await portalTx(async (tx) => [
    (await studentPolls(tx, subAccountId, contactId, [post.id])).get(post.id),
    await studentCommunityRoles(tx, subAccountId, contactId, communityId),
    // Tier badges next to names (docs/COMMUNITY.md "Tiers").
    await studentTierBadges(tx, subAccountId, [post.author.contact_id, ...post.comments.map((c) => c.author.contact_id)]).catch(() => ({}) as Record<string, TierBadgeData>),
    await studentMemberLevels(tx, subAccountId, [post.author.contact_id, ...post.comments.map((c) => c.author.contact_id)]).catch(() => ({}) as Record<string, number>),
  ] as const);
  const earned = nameBadgesFor(subAccountId, [post.author.contact_id, ...post.comments.map((c) => c.author.contact_id)]);
  const general = space.general?.id === communityId;
  const back = general ? portalHome(base) : `${base}/groups/${communityId}`;
  const badge = (author: { team: boolean; contact_id?: string }) => (
    <>
      <RoleBadge role={authorRole(author, roles.roles)} color={color} teamLabel={portalWords(home.branding).TeamBadge} />
      <MemberLevel level={author.contact_id ? levels[author.contact_id] : null} looks={looks} />
      <NameBadges all={earned} id={author.contact_id} />
      <TierBadge badge={author.contact_id ? tiers[author.contact_id] : null} />
    </>
  );
  const me = (home.student.first_name ?? home.student.email ?? "You").trim() || "You";
  const isMod = !!(post.is_moderator ?? roles.me);
  // A read-only channel takes no comments from members (docs/COMMUNITY.md "Channels"); moderators still can.
  const canComment = !post.read_only || isMod;
  const summary = (c: (typeof post.comments)[number]): ReactionSummary =>
    c.reactions ?? { total: c.like_count ?? 0, counts: c.like_count ? { like: c.like_count } : {}, top: c.like_count ? ["like"] : [], mine: c.liked ? "like" : null };
  // Reactions on comments (Phase 2): the heart is the old like; the others are a long-press away.
  const commentLike = (c: (typeof post.comments)[number]) => <Reactions sub={subAccountId} target={{ type: "comment", id: c.id }} initial={summary(c)} size="sm" />;
  // Replies sit under their top-level comment (one level; docs/COMMUNITY.md "Replies to comments"), oldest first.
  const all = post.comments;
  const tops = all.filter((c) => !c.parent_id);
  if (csort === "newest") tops.reverse();
  if (csort === "top") {
    const score = (c: (typeof all)[number]) => summary(c).total * 2 + all.filter((r) => r.parent_id === c.id).length;
    tops.sort((a, b) => score(b) - score(a) || a.created_at.localeCompare(b.created_at));
  }
  const repliesOf = (id: string) => all.filter((c) => c.parent_id === id);
  const url = `${base}/community/${communityId}/p/${post.id}`;
  const images = (post.media ?? []).filter((m) => m.kind === "image");
  const files = (post.media ?? []).filter((m) => m.kind === "file");
  const comment = (c: (typeof post.comments)[number]) => (
    <div className="flex gap-3">
      <PersonAvatar name={c.author.name} team={authorRole(c.author, roles.roles) === "team"} brand={color} size="sm" />
      <div className="min-w-0 flex-1">
        {c.mine ? (
          <OwnCommentBlock
            body={c.body}
            save={editOwnCommentAction.bind(null, subAccountId, c.id)}
            header={<p className="flex items-center gap-1.5 text-[13px]"><span className="font-semibold text-black">{c.author.name}</span>{badge(c.author)}</p>}
            footer={
              <>
                <CommentTime at={c.created_at} edited={!!c.edited_at} />
                {commentLike(c)}
                {canComment ? <ReplyButton name="" /> : null}
                <form action={deleteOwnAction.bind(null, subAccountId, communityId, "comment", c.id, post.id)}>
                  <ConfirmSubmit message={c.parent_id ? "Delete your reply?" : "Delete your comment? Its replies go with it."} className="text-[var(--danger)] hover:underline">Delete</ConfirmSubmit>
                </form>
              </>
            }
          />
        ) : (
          <>
            <div data-comment={c.id} className={`rounded-2xl rounded-tl-sm bg-black/[0.035] px-3.5 py-2.5 ${c.hidden ? "ring-1 ring-[var(--border)]" : ""}`}>
              <p className="flex flex-wrap items-center gap-1.5 text-[13px]">
                <span className="font-semibold text-black">{c.author.name}</span>
                {badge(c.author)}
                {c.hidden ? (
                  <span className="inline-flex items-center gap-1 text-[var(--muted)]">
                    <EyeOff className="size-3" aria-hidden="true" /> Hidden from members
                  </span>
                ) : null}
              </p>
              <LinkedText text={c.body} className="mt-0.5 text-[15px] whitespace-pre-wrap break-words" />
            </div>
            <p data-tap-row className="mt-1 flex flex-wrap items-center gap-x-3.5 gap-y-1 px-1 text-[13px] text-[var(--muted)]">
              <CommentTime at={c.created_at} edited={!!c.edited_at} />
              {commentLike(c)}
              {canComment ? <ReplyButton name={c.author.name === "Member" ? "" : c.author.name} /> : null}
              {roles.me ? <ModHideComment sub={subAccountId} commentId={c.id} hidden={!!c.hidden} /> : null}
              {canRemove(roles.me, c.author, roles.roles) ? <ModDeleteComment sub={subAccountId} commentId={c.id} /> : null}
              {!roles.me ? <ReportButton sub={subAccountId} target={{ type: "comment", id: c.id }} /> : null}
            </p>
          </>
        )}
      </div>
    </div>
  );
  return (
    <PortalShell sub={subAccountId} tab={general ? "community" : "groups"} home={home} active={{ community: communityId }} rail>
      <PortalCanvas width="max-w-2xl" className="space-y-4">
        <Link href={back} className="-my-1 -ml-1 inline-flex h-11 max-w-full items-center gap-1.5 px-1 text-sm font-medium text-[var(--muted)] hover:text-black"><ArrowLeft className="size-4 shrink-0" /> Back to {general ? "the community" : (space.groups.find((g) => g.id === communityId)?.name ?? "the group")}</Link>
        <CountView sub={subAccountId} postId={post.id} />
        <article data-post-page={post.id} className="rounded-[var(--radius-card,16px)] border border-[var(--border)] bg-[var(--surface)] p-5 text-[var(--text)] sm:p-6">
          {isMod && post.hidden ? (
            <p data-hidden-badge className="-mx-5 -mt-5 mb-4 flex items-center gap-1.5 rounded-t-[var(--radius-card,16px)] border-b border-[var(--border)] bg-[var(--surface-alt)] px-5 py-2 text-[13px] font-medium text-[var(--muted)] sm:-mx-6 sm:-mt-6 sm:px-6">
              <EyeOff className="size-3.5" aria-hidden="true" /> Hidden from members. Only moderators see it.
            </p>
          ) : null}
          <div className="flex items-center gap-3">
            <PersonAvatar name={post.author.name} team={authorRole(post.author, roles.roles) === "team"} brand={color} />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 text-sm"><span className="truncate font-semibold">{post.author.name}</span>{badge(post.author)}</p>
              <p className="text-[13px] text-[var(--muted)]">{TIME.format(new Date(post.created_at))}{post.edited_at ? " · Edited" : ""}{post.pinned ? " · Pinned" : ""}</p>
            </div>
            {roles.me ? <ModPostMenu sub={subAccountId} postId={post.id} pinned={post.pinned} poll={poll ? { closed: poll.closed } : null} canDelete={canRemove(roles.me, post.author, roles.roles)} after={back} hidden={!!post.hidden} /> : null}
          </div>
          <OwnPost
            title={post.title}
            body={post.body}
            save={post.can_edit ? editOwnPostAction.bind(null, subAccountId, post.id, !!post.image_url) : null}
          />
          <PostVideo body={post.body} title={post.title} />
          {images.length ? (
            <MediaGrid images={images} alt={post.title || `${post.author.name}'s image`} />
          ) : post.image_url ? (
            // eslint-disable-next-line @next/next/no-img-element -- any https image, chosen by the team
            <img src={post.image_url} alt="" className="mt-4 max-h-[32rem] w-full rounded-xl object-contain" />
          ) : null}
          <PostFiles sub={subAccountId} files={files} />
          {post.link ? <LinkCard link={post.link} /> : null}
          {poll ? <PortalPoll sub={subAccountId} communityId={communityId} poll={poll} color={color} /> : null}
          {post.tags?.length ? (
            <p className="mt-3 flex flex-wrap gap-1.5" aria-label="Tags">
              {post.tags.map((t) => (
                <TagChip key={t.id} tag={t} href={`${back}?tag=${t.slug}`} />
              ))}
            </p>
          ) : null}
          <PostActions
            sub={subAccountId}
            postId={post.id}
            url={url}
            reactions={post.reactions ?? { total: post.like_count, counts: post.like_count ? { like: post.like_count } : {}, top: post.like_count ? ["like"] : [], mine: post.liked ? "like" : null }}
            comments={post.comments.length}
            views={post.views ?? 0}
            saved={!!post.saved}
            mine={post.mine}
            menu
          />
          <div className="mt-2 -mb-2 flex items-center gap-1 border-t border-black/[0.06] pt-2 text-sm text-[var(--muted)]">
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
                <ConfirmSubmit message="Delete your post? Its comments go with it." className="inline-flex h-11 items-center rounded-full px-3 text-[13px] text-[var(--danger)] hover:bg-[var(--surface-alt)]">Delete my post</ConfirmSubmit>
              </form>
            ) : null}
          </div>
        </article>
        <section className="rounded-2xl bg-white p-5 shadow-[0_1px_2px_rgba(16,24,40,0.04)] ring-1 ring-black/[0.06] sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-bold tracking-tight">{plural(post.comments.length, "comment")}</h2>
            {tops.length > 1 ? (
              <nav aria-label="Sort comments" className="flex gap-1 text-[13px]">
                {COMMENT_SORTS.map((o) => (
                  <Link
                    key={o.id}
                    href={o.id === "oldest" ? url : `${url}?sort=${o.id}`}
                    aria-current={csort === o.id ? "true" : undefined}
                    className={`inline-flex h-9 items-center rounded-full px-3 font-medium ${csort === o.id ? "bg-black/[0.07] text-black" : "text-[var(--muted)] hover:bg-black/[0.04] hover:text-black"}`}
                  >
                    {o.label}
                  </Link>
                ))}
              </nav>
            ) : null}
          </div>
          {tops.length ? (
            <ul className="mt-4 space-y-4">
              {tops.map((c) => (
                <li key={c.id}>
                  <ReplyThread save={memberReplyAction.bind(null, subAccountId, c.id)} sub={subAccountId}>
                    {comment(c)}
                    {repliesOf(c.id).length ? (
                      <ul className="mt-3 ml-11 space-y-3">
                        {repliesOf(c.id).slice(0, REPLIES_SHOWN).map((r) => <li key={r.id}>{comment(r)}</li>)}
                      </ul>
                    ) : null}
                    {repliesOf(c.id).length > REPLIES_SHOWN ? (
                      <details className="group mt-2 ml-11" data-more-replies>
                        <summary className="inline-flex min-h-11 cursor-pointer list-none items-center text-[13px] font-semibold text-[var(--muted)] hover:text-black group-open:hidden [&::-webkit-details-marker]:hidden">
                          View {plural(repliesOf(c.id).length - REPLIES_SHOWN, "more reply", "more replies")}
                        </summary>
                        <ul className="mt-1 space-y-3">
                          {repliesOf(c.id).slice(REPLIES_SHOWN).map((r) => <li key={r.id}>{comment(r)}</li>)}
                        </ul>
                      </details>
                    ) : null}
                  </ReplyThread>
                </li>
              ))}
            </ul>
          ) : null}
          {canComment ? (
            <ActionForm action={memberCommentAction.bind(null, subAccountId, communityId, post.id)} resetOnSuccess className="mt-5 flex gap-3 border-t border-black/[0.06] pt-4">
              <PersonAvatar name={me} brand={color} size="sm" />
              <div className="min-w-0 flex-1 space-y-2">
                <CommentField sub={subAccountId} required rows={2} maxLength={5000} placeholder="Write a comment… (type @ to mention someone)" aria-label="Write a comment" className="w-full rounded-xl border border-black/10 bg-white px-3 py-2 text-base leading-relaxed outline-none focus:border-black/25" />
                <SubmitButton className="h-11">Comment</SubmitButton>
              </div>
            </ActionForm>
          ) : (
            <p data-read-only className="mt-5 flex items-center gap-2 border-t border-black/[0.06] pt-4 text-sm text-[var(--muted)]">
              <Lock className="size-4" aria-hidden="true" /> This channel is read-only, so comments are off.
            </p>
          )}
        </section>
      </PortalCanvas>
    </PortalShell>
  );
}
