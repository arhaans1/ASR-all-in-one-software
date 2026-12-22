import { canManage, getPost, listComments, postAsChoices, postAuthorName, postFollowerCount, postReactionCounts } from "@asr/core";
import { ReactionCounts } from "@/components/community/reaction-counts";
import { ArrowLeft } from "lucide-react";
import { IntentLink as Link } from "@/components/intent-link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, Textarea } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { changeAuthorAction, deleteCommentAction, deletePostAction, removePostImageAction, teamCommentAction } from "../../../actions";
import { ChangeAuthor, PostAsSelect } from "../../../post-as";
import { plural } from "@/lib/plural";
import { LinkedText } from "@/components/linked-text";
import { PostVideo } from "@/components/post-video";

export const metadata = { title: "Post" };

export default async function StaffPost({ params }: { params: Promise<{ subAccountId: string; communityId: string; postId: string }> }) {
  const { subAccountId, communityId, postId } = await params;
  const ctx = await requireModule(subAccountId, "community");
  if (!/^[0-9a-f-]{36}$/i.test(postId)) notFound();
  const data = await asUser(async (tx) => {
    const post = await getPost(tx, subAccountId, postId);
    if (!post) return null;
    const comments = await listComments(tx, postId);
    const followers = await postFollowerCount(tx, postId);
    const reactions = await postReactionCounts(tx, subAccountId, postId);
    // Owners and admins: post as / change author (docs/COMMUNITY.md "Post as and changing authors").
    const authors = await postAsChoices(tx, subAccountId);
    return { post, comments, followers, reactions, authors, authorName: await postAuthorName(tx, post) };
  });
  if (!data) notFound();
  const { post, comments, followers, reactions, authors, authorName } = data;
  // Moderators: agency staff and client-account admins, plus staff given "Moderate the community".
  const manager = canManage(ctx.level) || ctx.permissions.includes("community.moderate");
  // Replies sit under their top-level comment (docs/COMMUNITY.md "Replies to comments").
  const tops = comments.filter((c) => !c.parentId);
  const repliesOf = (id: string) => comments.filter((c) => c.parentId === id);
  type Comment = (typeof comments)[number];
  const comment = (c: Comment) => (
    <>
      <p className="flex items-center gap-2 text-xs text-muted"><span className="font-medium text-ink">{c.authorName}</span>{c.authorIsTeam ? <Badge tone="brand">Team</Badge> : null}<span>{zoneTime(c.createdAt, ctx.subAccount.timezone, SHORT_TIME)}{c.editedAt ? " · Edited" : ""}</span>{c.likeCount ? <span>{plural(c.likeCount, "like")}</span> : null}
        <span className="ml-auto flex items-center gap-1">
          {c.authorIsTeam ? <ChangeAuthor authors={authors} current={c.authorUserId} action={changeAuthorAction.bind(null, subAccountId, communityId, "comment", c.id, postId)} /> : null}
          {manager ? <ActionForm action={deleteCommentAction.bind(null, subAccountId, communityId, postId, c.id)}><SubmitButton variant="ghost" size="sm" className="h-6 text-xs text-danger" confirm="Delete this comment?">Delete</SubmitButton></ActionForm> : null}
        </span>
      </p>
      <LinkedText text={c.body} className="mt-1 text-sm whitespace-pre-wrap break-words text-ink" linkClassName="text-brand underline underline-offset-2 [overflow-wrap:anywhere]" />
    </>
  );
  return (
    <div className="max-w-2xl">
      <Link href={`/s/${subAccountId}/learning/community/${communityId}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" /> Feed</Link>
      <Card>
        <CardBody className="space-y-2">
          <div className="flex items-center gap-2 text-sm">
            <span className="font-medium text-ink" data-post-author>{authorName}</span>
            {post.authorUserId ? <Badge tone="brand">Team</Badge> : null}
            {post.authorUserId ? <span className="ml-auto"><ChangeAuthor authors={authors} current={post.authorUserId} action={changeAuthorAction.bind(null, subAccountId, communityId, "post", postId, postId)} /></span> : null}
          </div>
          <p className="text-xs text-muted">{zoneTime(post.createdAt, ctx.subAccount.timezone, SHORT_TIME)}{post.editedAt ? " · Edited" : ""} · <ReactionCounts reactions={Object.entries(reactions.counts).map(([emoji, n]) => ({ emoji, n: n ?? 0 }))} /> · {plural(followers, "member")} following</p>
          {post.title ? <p className="text-lg font-semibold text-ink">{post.title}</p> : null}
          <LinkedText text={post.body} className="text-sm whitespace-pre-wrap break-words text-ink" linkClassName="text-brand underline underline-offset-2 [overflow-wrap:anywhere]" />
          <PostVideo body={post.body} title={post.title} />
          {post.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- an https image chosen by the team, or a member's upload
            <img src={post.imageUrl} alt="" className="max-h-[32rem] w-full rounded-md border border-line object-contain" />
          ) : null}
          {manager ? (
            <div className="-ml-2 flex flex-wrap gap-1">
              <ActionForm action={deletePostAction.bind(null, subAccountId, communityId, postId)}><SubmitButton variant="ghost" size="sm" className="text-danger" confirm="Delete this post with its comments? It can't be undone.">Delete post</SubmitButton></ActionForm>
              {post.imageUrl ? <ActionForm action={removePostImageAction.bind(null, subAccountId, communityId, postId)}><SubmitButton variant="ghost" size="sm" className="text-danger">Remove image</SubmitButton></ActionForm> : null}
            </div>
          ) : null}
        </CardBody>
      </Card>
      <h2 className="mt-6 mb-3 text-sm font-semibold text-ink">{plural(comments.length, "comment")}</h2>
      <ul className="space-y-3">
        {tops.map((c) => (
          <li key={c.id} className="rounded-xl border border-line bg-surface px-4 py-3">
            {comment(c)}
            {repliesOf(c.id).length ? (
              <ul className="mt-3 space-y-3 border-l-2 border-line pl-4">
                {repliesOf(c.id).map((r) => <li key={r.id}>{comment(r)}</li>)}
              </ul>
            ) : null}
            <details className="mt-2">
              <summary className="cursor-pointer text-xs text-muted hover:text-ink">Reply</summary>
              <ActionForm action={teamCommentAction.bind(null, subAccountId, communityId, postId, c.id)} resetOnSuccess className="mt-2 space-y-2">
                <Textarea name="body" rows={2} required placeholder={`Reply to ${c.authorName}…`} aria-label={`Reply to ${c.authorName}`} />
                <div className="flex flex-wrap items-center gap-3">
                  <SubmitButton size="sm">Reply</SubmitButton>
                  <PostAsSelect authors={authors} />
                </div>
              </ActionForm>
            </details>
          </li>
        ))}
      </ul>
      <ActionForm action={teamCommentAction.bind(null, subAccountId, communityId, postId, null)} resetOnSuccess className="mt-4 space-y-2">
        <Textarea name="body" rows={2} required placeholder="Comment as team…" aria-label="Comment" />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton size="sm">Comment</SubmitButton>
          <PostAsSelect authors={authors} />
        </div>
      </ActionForm>
    </div>
  );
}
