import { publicBlogIndex } from "@asr/core";
import { getDatabase, withAnon } from "@asr/db";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { blogBase, blogDate } from "@/lib/blog";
import { BlogChrome, PostCard } from "./blog-chrome";

type Params = Promise<{ subAccountId: string }>;
type Search = Promise<Record<string, string | string[] | undefined>>;

export const dynamic = "force-dynamic"; // scheduled posts appear when their time comes

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
const load = cache((subAccountId: string, category: string, page: number) =>
  withAnon(getDatabase(), (tx) => publicBlogIndex(tx, subAccountId, { category, page })),
);
const read = async (search: Search) => {
  const s = await search;
  return { category: (one(s.category) ?? "").slice(0, 60), page: Math.max(1, Math.min(1000, Number.parseInt(one(s.page) ?? "1", 10) || 1)) };
};

export async function generateMetadata({ params, searchParams }: { params: Params; searchParams: Search }): Promise<Metadata> {
  const { subAccountId } = await params;
  const { category, page } = await read(searchParams);
  const blog = await load(subAccountId, category, page);
  if (!blog) return {};
  const { absolute, own } = await blogBase(subAccountId);
  return {
    title: { absolute: `${category ? `${category} · ` : ""}Blog · ${blog.business}` },
    description: `Articles from ${blog.business}.`,
    alternates: { canonical: own ? absolute : undefined, types: { "application/rss+xml": `${absolute}/rss.xml` } },
    robots: own ? undefined : { index: false },
  };
}

export default async function BlogIndex({ params, searchParams }: { params: Params; searchParams: Search }) {
  const { subAccountId } = await params;
  const { category, page } = await read(searchParams);
  const blog = await load(subAccountId, category, page);
  if (!blog) notFound();
  const { base, own } = await blogBase(subAccountId);
  const pages = Math.max(1, Math.ceil(blog.total / blog.pageSize));
  const href = (c: string, p = 1) => {
    const q = new URLSearchParams();
    if (c) q.set("category", c);
    if (p > 1) q.set("page", String(p));
    return q.size ? `${base}?${q}` : base;
  };
  return (
    <BlogChrome business={blog.business} base={base} own={own}>
      <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">{category ? category : "Blog"}</h1>
      {blog.categories.length > 0 ? (
        <nav aria-label="Categories" className="mt-5 flex flex-wrap gap-2">
          {["", ...blog.categories].map((c) => {
            const on = c.toLowerCase() === category.toLowerCase();
            return (
              <Link key={c || "all"} href={href(c)} aria-current={on ? "page" : undefined} className={`rounded-full px-3 py-1 text-sm ring-1 ${on ? "bg-ink text-canvas ring-ink" : "bg-surface text-ink ring-line hover:bg-surface-muted"}`}>
                {c || "All"}
              </Link>
            );
          })}
        </nav>
      ) : null}
      {blog.posts.length === 0 ? (
        <p className="mt-10 text-muted">No posts here yet.</p>
      ) : (
        <div className="mt-8 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {blog.posts.map((p) => (
            <PostCard key={p.slug} href={`${base}/${p.slug}`} title={p.title} excerpt={p.excerpt} cover={p.coverImageUrl} date={blogDate(p.publishedAt, blog.timezone)} categories={p.categories} />
          ))}
        </div>
      )}
      {pages > 1 ? (
        <nav aria-label="Pages" className="mt-10 flex items-center justify-between text-sm">
          {page > 1 ? <Link href={href(category, page - 1)} className="font-medium text-brand hover:underline">← Newer posts</Link> : <span />}
          <span className="text-muted">
            Page {page} of {pages}
          </span>
          {page < pages ? <Link href={href(category, page + 1)} className="font-medium text-brand hover:underline">Older posts →</Link> : <span />}
        </nav>
      ) : null}
    </BlogChrome>
  );
}
