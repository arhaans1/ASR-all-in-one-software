import { blogPostState, listBlogPosts, listDomains } from "@asr/core";
import { ExternalLink, Newspaper, Rss } from "lucide-react";
import Link from "next/link";
import { FormDialog } from "@/components/form-dialog";
import { Badge, EmptyState, Input, Label, PageHeader, table } from "@/components/ui";
import { requestOrigin } from "@/lib/actions";
import { asUser, requireModule } from "@/lib/session";
import { zoneTime } from "@/lib/zone-time";
import { createBlogPostAction } from "./actions";

export const metadata = { title: "Blog" };

const STATE = {
  draft: { label: "Draft", tone: "neutral" },
  scheduled: { label: "Scheduled", tone: "warning" },
  live: { label: "Live", tone: "success" },
} as const;

export default async function BlogPage({ params }: { params: Promise<{ subAccountId: string }> }) {
  const { subAccountId } = await params;
  const ctx = await requireModule(subAccountId, "funnels");
  const { posts, domains } = await asUser(async (tx) => ({ posts: await listBlogPosts(tx, subAccountId), domains: await listDomains(tx, subAccountId) }));
  const tz = ctx.subAccount.timezone;
  const origin = await requestOrigin();
  const appBlog = `${origin}/b/${subAccountId}`;
  const live = domains.filter((d) => d.status === "active").map((d) => `https://${d.hostname}/blog`);
  const canWrite = ctx.permissions.includes("funnels.edit");

  const newPost = canWrite ? (
    <FormDialog trigger="New post" title="New blog post" description="Start with a title. You can change everything later." action={createBlogPostAction.bind(null, subAccountId)} submitLabel="Create post">
      <Label htmlFor="post-title">Title</Label>
      <Input id="post-title" name="title" required maxLength={200} placeholder="5 ways to get more leads this month" />
    </FormDialog>
  ) : null;

  return (
    <>
      <PageHeader
        title="Blog"
        description="Articles for your website, written in Markdown here or by your AI app through MCP. Published posts show at /blog on your own domain."
        eyebrow={<Link href={`/s/${subAccountId}/pages`} className="hover:underline">← Pages</Link>}
        actions={newPost}
      />
      <div className="mb-6 rounded-xl border border-line bg-surface px-4 py-3 text-sm text-ink">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <span className="font-medium">Your blog:</span>
          {[...live, appBlog].map((url) => (
            <a key={url} href={url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-brand hover:underline">
              {url.replace(/^https?:\/\//, "")} <ExternalLink className="size-3.5" />
            </a>
          ))}
          <a href={`${live[0] ?? appBlog}/rss.xml`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-muted hover:text-ink">
            <Rss className="size-3.5" /> RSS feed
          </a>
        </div>
        {live.length === 0 ? (
          <p className="mt-1 text-xs text-muted">
            Connect a domain under <Link href={`/s/${subAccountId}/pages/domains`} className="underline">Domains</Link> and the blog shows at yourdomain.com/blog. It appears once a post is live.
          </p>
        ) : (
          <p className="mt-1 text-xs text-muted">It appears once a post is live. A page with the web address &ldquo;blog&rdquo; takes the place of the blog&rsquo;s first page.</p>
        )}
      </div>
      {posts.length === 0 ? (
        <EmptyState icon={Newspaper} title="No posts yet" action={newPost}>
          Write articles that bring visitors from Google and social media, or ask your connected AI app to draft them.
        </EmptyState>
      ) : (
        <div className={table.wrap}>
          <table className={table.table}>
            <thead className={table.head}>
              <tr>
                <th className={table.th}>Post</th>
                <th className={table.th}>Status</th>
                <th className={table.th}>Date</th>
                <th className={table.th}>Categories</th>
              </tr>
            </thead>
            <tbody>
              {posts.map((p) => {
                const state = STATE[blogPostState(p)];
                return (
                  <tr key={p.id} className={table.row}>
                    <td className={table.td}>
                      <Link href={`/s/${subAccountId}/pages/blog/${p.id}`} className="font-medium text-ink hover:underline">
                        {p.title}
                      </Link>
                      <div className="text-xs text-muted">/blog/{p.slug}</div>
                    </td>
                    <td className={table.td}>
                      <Badge tone={state.tone}>{state.label}</Badge>
                    </td>
                    <td className={`${table.td} text-muted`}>{p.publishedAt ? zoneTime(p.publishedAt, tz) : `Edited ${zoneTime(p.updatedAt, tz)}`}</td>
                    <td className={`${table.td} text-muted`}>{p.categories.join(", ") || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
