import { canManage, getPost, listComments } from "@asr/core";
import { ArrowLeft } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionForm, SubmitButton } from "@/components/action-form";
import { Badge, Card, CardBody, Textarea } from "@/components/ui";
import { asUser, requireModule } from "@/lib/session";
import { SHORT_TIME, zoneTime } from "@/lib/zone-time";
import { deleteCommentAction, deletePostAction, removePostImageAction, teamCommentAction } from "../../../actions";
import { plural } from "@/lib/plural";

export const metadata = { title: "Post" };

export default async function StaffPost({ params }: { params: Promise<{ subAccountId: string; communityId: string; postId: string }> }) {
  const { subAccountId, communityId, postId } = await params;
  const ctx = await requireModule(subAccountId, "community");
  if (!/^[0-9a-f-]{36}$/i.test(postId)) notFound();
  const data = await asUser(async (tx) => {
    const post = await getPost(tx, subAccountId, postId);
    return post ? { post, comments: await listComments(tx, postId) } : null;
  });
  if (!data) notFound();
  const { post, comments } = data;
  // Moderators: agency staff and client-account admins, plus staff given "Moderate the community".
  const manager = canManage(ctx.level) || ctx.permissions.includes("community.moderate");
  return (
    <div className="max-w-2xl">
      <Link href={`/s/${subAccountId}/learning/community/${communityId}`} className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted hover:text-ink"><ArrowLeft className="size-4" /> Feed</Link>
      <Card>
        <CardBody className="space-y-2">
          <p className="text-xs text-muted">{zoneTime(post.createdAt, ctx.subAccount.timezone, SHORT_TIME)} · {plural(post.likeCount, "like")}</p>
          {post.title ? <p className="text-lg font-semibold text-ink">{post.title}</p> : null}
          <p className="text-sm whitespace-pre-wrap text-ink">{post.body}</p>
          {post.imageUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- an https image chosen by the team, or a member's upload
            <img src={post.imageUrl} alt="" className="max-h-[32rem] w-full rounded-md border border-line object-contain" />
          ) : null}
          {manager ? (
            <div className="-ml-2 flex flex-wrap gap-1">
              <ActionForm action={deletePostAction.bind(null, subAccountId, communityId, postId)}><SubmitButton variant="ghost" size="sm" className="text-danger">Delete post</SubmitButton></ActionForm>
              {post.imageUrl ? <ActionForm action={removePostImageAction.bind(null, subAccountId, communityId, postId)}><SubmitButton variant="ghost" size="sm" className="text-danger">Remove image</SubmitButton></ActionForm> : null}
            </div>
          ) : null}
        </CardBody>
      </Card>
      <h2 className="mt-6 mb-3 text-sm font-semibold text-ink">{plural(comments.length, "comment")}</h2>
      <ul className="space-y-3">
        {comments.map((c) => (
          <li key={c.id} className="rounded-xl border border-line bg-surface px-4 py-3">
            <p className="flex items-center gap-2 text-xs text-muted"><span className="font-medium text-ink">{c.authorName}</span>{c.authorIsTeam ? <Badge tone="brand">Team</Badge> : null}<span>{zoneTime(c.createdAt, ctx.subAccount.timezone, SHORT_TIME)}</span>
              {manager ? <ActionForm action={deleteCommentAction.bind(null, subAccountId, communityId, postId, c.id)} className="ml-auto"><SubmitButton variant="ghost" size="sm" className="h-6 text-xs text-danger">Delete</SubmitButton></ActionForm> : null}
            </p>
            <p className="mt-1 text-sm whitespace-pre-wrap text-ink">{c.body}</p>
          </li>
        ))}
      </ul>
      <ActionForm action={teamCommentAction.bind(null, subAccountId, communityId, postId)} resetOnSuccess className="mt-4 space-y-2">
        <Textarea name="body" rows={2} required placeholder="Reply as team…" aria-label="Reply" />
        <SubmitButton size="sm">Reply</SubmitButton>
      </ActionForm>
    </div>
  );
}
