import { publicBlogPost, readingMinutes, renderBlogMarkdown } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { blogBase, blogDate } from "@/lib/blog";
import { BlogChrome, PostCard } from "../blog-chrome";

type Params = Promise<{ subAccountId: string; slug: string }>;

export const dynamic = "force-dynamic";

const load = cache((subAccountId: string, slug: string) => withAnon(getDatabase(), (tx) => publicBlogPost(tx, subAccountId, slug)));

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { subAccountId, slug } = await params;
  const data = await load(subAccountId, slug);
  if (!data) return {};
  const { post } = data;
  const { absolute, own } = await blogBase(subAccountId);
  const title = post.seoTitle || post.title;
  const description = post.seoDescription || post.excerpt || undefined;
  return {
    title: { absolute: post.seoTitle || `${post.title} · ${data.business}` },
    description,
    alternates: { canonical: own ? `${absolute}/${post.slug}` : undefined, types: { "application/rss+xml": `${absolute}/rss.xml` } },
    robots: own ? undefined : { index: false },
    openGraph: {
      type: "article",
      title,
      description,
      publishedTime: post.publishedAt,
      modifiedTime: post.updatedAt,
      authors: post.authorName ? [post.authorName] : undefined,
      images: post.coverImageUrl ? [post.coverImageUrl] : undefined,
    },
    twitter: { card: post.coverImageUrl ? "summary_large_image" : "summary", title, description },
  };
}

export default async function BlogPostPage({ params }: { params: Params }) {
  const { subAccountId, slug } = await params;
  const data = await load(subAccountId, slug);
  if (!data) notFound();
  const { post, more, business, timezone } = data;
  const { base, own, absolute } = await blogBase(subAccountId);
  const html = renderBlogMarkdown(post.body);
  // Structured data for search engines (escaped so the post's text can't close the script).
  const ld = JSON.stringify({
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: post.title,
    description: post.seoDescription || post.excerpt || undefined,
    image: post.coverImageUrl || undefined,
    datePublished: post.publishedAt,
    dateModified: post.updatedAt,
    author: post.authorName ? { "@type": "Person", name: post.authorName } : { "@type": "Organization", name: business },
    publisher: { "@type": "Organization", name: business },
    mainEntityOfPage: `${absolute}/${post.slug}`,
  }).replace(/</g, "\\u003c");
  return (
    <BlogChrome business={business} base={base} own={own}>
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: ld }} />
      <article className="mx-auto max-w-3xl">
        <p className="text-sm text-muted">
          <Link href={base} className="hover:underline">
            ← All posts
          </Link>
        </p>
        <h1 className="mt-4 text-3xl font-bold leading-tight tracking-tight sm:text-4xl">{post.title}</h1>
        <p className="mt-3 text-sm text-muted">
          {[post.authorName, blogDate(post.publishedAt, timezone), `${readingMinutes(post.body)} min read`].filter(Boolean).join(" · ")}
        </p>
        {post.categories.length ? (
          <div className="mt-3 flex flex-wrap gap-2">
            {post.categories.map((c) => (
              <Link key={c} href={`${base}?category=${encodeURIComponent(c)}`} className="rounded-full bg-surface px-2.5 py-0.5 text-xs text-muted ring-1 ring-line hover:text-ink">
                {c}
              </Link>
            ))}
          </div>
        ) : null}
        {post.coverImageUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={post.coverImageUrl} alt="" className="mt-8 aspect-[1.91/1] w-full rounded-2xl object-cover" />
        ) : null}
        <div className="blog-body mt-8" dangerouslySetInnerHTML={{ __html: html }} />
      </article>
      {more.length ? (
        <section aria-labelledby="more-posts" className="mt-16 border-t border-line pt-10">
          <h2 id="more-posts" className="text-xl font-semibold tracking-tight">
            More posts
          </h2>
          <div className="mt-6 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {more.map((p) => (
              <PostCard key={p.slug} href={`${base}/${p.slug}`} title={p.title} excerpt={p.excerpt} cover={p.coverImageUrl} date={blogDate(p.publishedAt, timezone)} />
            ))}
          </div>
        </section>
      ) : null}
    </BlogChrome>
  );
}
