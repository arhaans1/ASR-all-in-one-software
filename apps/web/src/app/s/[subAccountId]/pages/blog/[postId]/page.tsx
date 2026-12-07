import { blogPostState, getBlogPost, listDomains } from "@asr/core";
import Link from "next/link";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { toLocalInput, zoneTime } from "@/lib/zone-time";
import { PostEditor } from "./post-editor";

export const metadata = { title: "Blog post" };

export default async function BlogPostPage({ params }: { params: Promise<{ subAccountId: string; postId: string }> }) {
  const { subAccountId, postId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  const { post, domains } = await asUser(async (tx) => ({ post: await getBlogPost(tx, subAccountId, postId), domains: await listDomains(tx, subAccountId) }));
  if (!post) notFound();
  const tz = ctx.subAccount.timezone;
  const state = blogPostState(post);
  const domain = domains.find((d) => d.status === "active");
  const liveUrl = domain ? `https://${domain.hostname}/blog/${post.slug}` : `${await requestOrigin()}/b/${subAccountId}/${post.slug}`;
  const can = (k: string) => ctx.permissions.includes(`funnels.${k}`);
  return (
    <>
      <PageHeader
        eyebrow={<Link href={`/s/${subAccountId}/pages/blog`} className="hover:underline">← Blog</Link>}
        title={post.title}
        description={
          state === "live"
            ? `Live since ${zoneTime(post.publishedAt!, tz)}. Saving changes updates the live post.`
            : state === "scheduled"
              ? `Scheduled for ${zoneTime(post.publishedAt!, tz)} (${tz}).`
              : "Draft: only your team can see it."
        }
      />
      <PostEditor
        subAccountId={subAccountId}
        post={{
          id: post.id,
          title: post.title,
          slug: post.slug,
          excerpt: post.excerpt,
          body: post.body,
          coverImageUrl: post.coverImageUrl ?? "",
          authorName: post.authorName,
          categories: post.categories.join(", "),
          seoTitle: post.seoTitle,
          seoDescription: post.seoDescription,
          publishAt: state === "scheduled" ? toLocalInput(post.publishedAt!.toISOString(), tz) : "",
        }}
        state={state}
        liveUrl={liveUrl}
        timeZone={tz}
        canEdit={can("edit")}
        canPublish={can("publish")}
        canDelete={can("delete")}
      />
    </>
  );
}
