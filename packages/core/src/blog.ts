import { blogPosts, type UserTx } from "@asr/db";
import { and, desc, eq, sql } from "drizzle-orm";
import { marked } from "marked";
import sanitizeHtml from "sanitize-html";
import { z } from "zod";
import { isPermissionDenied, isUniqueViolation, UserFacingError } from "./errors";

/**
 * Blog (docs/BLOG.md): posts of a client account in Markdown, live on the account's domain at /blog and
 * /blog/<slug> once published (a later publish time schedules them). The team works on them as themselves
 * (row-level security: "Pages & websites"; publishing needs funnels.publish); visitors read live posts only
 * through app.blog_index and app.blog_post_public (withAnon).
 */

export const BLOG_PAGE_SIZE = 12;
export const MAX_BLOG_BODY = 200_000;

export const blogSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9]([a-z0-9-]{0,98}[a-z0-9])?$/, "Use lowercase letters, numbers and dashes (up to 100)");

/** A web address from a title: "10 Tips for 2027!" → "10-tips-for-2027". */
export function blogSlug(title: string) {
  const s = title
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80)
    .replace(/-+$/g, "");
  return s || "post";
}

/** Categories as typed (comma separated or a list): trimmed, same name in another case once, up to 10. */
export function blogCategories(input: string | readonly string[] | null | undefined): string[] {
  const list = typeof input === "string" ? input.split(",") : (input ?? []);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of list) {
    const c = raw.replace(/\s+/g, " ").trim().slice(0, 60);
    if (!c || seen.has(c.toLowerCase())) continue;
    seen.add(c.toLowerCase());
    out.push(c);
  }
  if (out.length > 10) throw new UserFacingError("A post can have up to 10 categories.");
  return out;
}

const optionalUrl = z
  .string()
  .trim()
  .max(2000, "That image link is too long")
  .refine((v) => v === "" || /^https:\/\/[^\s]+$/i.test(v), "Use an image link starting with https://")
  .transform((v) => v || null);

export const blogPostInput = z.object({
  title: z.string().trim().min(1, "Give the post a title").max(200, "Keep the title under 200 characters"),
  slug: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), blogSlugSchema.optional()),
  excerpt: z.string().trim().max(500, "Keep the summary under 500 characters").default(""),
  body: z.string().max(MAX_BLOG_BODY, "The post is too long (200,000 characters at most)").default(""),
  coverImageUrl: optionalUrl.nullable().optional(),
  authorName: z.string().trim().max(120, "Keep the author's name under 120 characters").default(""),
  categories: z.union([z.string(), z.array(z.string())]).optional().transform((v) => blogCategories(v)),
  seoTitle: z.string().trim().max(200, "Keep the search title under 200 characters").default(""),
  seoDescription: z.string().trim().max(500, "Keep the search description under 500 characters").default(""),
});
export type BlogPostInput = z.input<typeof blogPostInput>;

export type BlogPost = typeof blogPosts.$inferSelect;
export type BlogPostState = "draft" | "scheduled" | "live";

/** Draft, scheduled (published with a later time) or live. */
export function blogPostState(p: Pick<BlogPost, "status" | "publishedAt">, now = new Date()): BlogPostState {
  if (p.status !== "published" || !p.publishedAt) return "draft";
  return new Date(p.publishedAt) > now ? "scheduled" : "live";
}

function friendly(error: unknown): never {
  if (isPermissionDenied(error)) throw new UserFacingError("You don't have permission to do that with blog posts.");
  if (isUniqueViolation(error)) throw new UserFacingError("Another post already uses that web address. Choose a different one.");
  throw error;
}

export async function listBlogPosts(tx: UserTx, subAccountId: string) {
  return tx
    .select({
      id: blogPosts.id,
      title: blogPosts.title,
      slug: blogPosts.slug,
      status: blogPosts.status,
      publishedAt: blogPosts.publishedAt,
      categories: blogPosts.categories,
      authorName: blogPosts.authorName,
      updatedAt: blogPosts.updatedAt,
    })
    .from(blogPosts)
    .where(eq(blogPosts.subAccountId, subAccountId))
    .orderBy(desc(sql`coalesce(${blogPosts.publishedAt}, ${blogPosts.createdAt})`), desc(blogPosts.createdAt))
    .limit(500);
}

export async function getBlogPost(tx: UserTx, subAccountId: string, postId: string): Promise<BlogPost | null> {
  if (!z.uuid().safeParse(postId).success) return null;
  const [p] = await tx.select().from(blogPosts).where(and(eq(blogPosts.subAccountId, subAccountId), eq(blogPosts.id, postId)));
  return p ?? null;
}

/** A free web address based on `base` ("tips", then "tips-2", "tips-3", …). */
async function freeSlug(tx: UserTx, subAccountId: string, base: string, exceptId?: string) {
  const rows = await tx
    .select({ id: blogPosts.id, slug: blogPosts.slug })
    .from(blogPosts)
    .where(and(eq(blogPosts.subAccountId, subAccountId), sql`${blogPosts.slug} ~ ${`^${base}(-[0-9]+)?$`}`));
  const taken = new Set(rows.filter((r) => r.id !== exceptId).map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let n = 2; n < 1000; n++) {
    const s = `${base.slice(0, 95)}-${n}`;
    if (!taken.has(s)) return s;
  }
  throw new UserFacingError("Choose a different web address for this post.");
}

/** A new draft. Without a web address one is made from the title (made unique). */
export async function createBlogPost(tx: UserTx, scope: { agencyId: string; subAccountId: string; userId: string }, input: BlogPostInput) {
  const v = blogPostInput.parse(input);
  const slug = v.slug ?? (await freeSlug(tx, scope.subAccountId, blogSlug(v.title)));
  try {
    const [row] = await tx
      .insert(blogPosts)
      .values({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        createdBy: scope.userId,
        title: v.title,
        slug,
        excerpt: v.excerpt,
        body: v.body,
        coverImageUrl: v.coverImageUrl ?? null,
        authorName: v.authorName,
        categories: v.categories,
        seoTitle: v.seoTitle,
        seoDescription: v.seoDescription,
      })
      .returning({ id: blogPosts.id, slug: blogPosts.slug });
    return row!;
  } catch (error) {
    friendly(error);
  }
}

/** Only the fields passed change. */
export async function updateBlogPost(tx: UserTx, subAccountId: string, postId: string, changes: Partial<BlogPostInput>) {
  const p = await getBlogPost(tx, subAccountId, postId);
  if (!p) throw new UserFacingError("No blog post with that id in this client account.");
  const given = Object.fromEntries(Object.entries(changes).filter(([, v]) => v !== undefined));
  const v = blogPostInput.parse({
    title: p.title,
    slug: p.slug,
    excerpt: p.excerpt,
    body: p.body,
    coverImageUrl: p.coverImageUrl ?? "",
    authorName: p.authorName,
    categories: p.categories,
    seoTitle: p.seoTitle,
    seoDescription: p.seoDescription,
    ...given,
  });
  try {
    await tx
      .update(blogPosts)
      .set({
        title: v.title,
        slug: v.slug ?? p.slug,
        excerpt: v.excerpt,
        body: v.body,
        coverImageUrl: v.coverImageUrl ?? null,
        authorName: v.authorName,
        categories: v.categories,
        seoTitle: v.seoTitle,
        seoDescription: v.seoDescription,
      })
      .where(and(eq(blogPosts.subAccountId, subAccountId), eq(blogPosts.id, postId)));
  } catch (error) {
    friendly(error);
  }
}

/**
 * Publishes now, or at `at` (a later time schedules it; an earlier one backdates it). Without `at`, a post that was
 * published before keeps its date, so taking it offline and back doesn't move it to the top.
 */
export async function publishBlogPost(tx: UserTx, subAccountId: string, postId: string, at?: Date | null) {
  const p = await getBlogPost(tx, subAccountId, postId);
  if (!p) throw new UserFacingError("No blog post with that id in this client account.");
  if (at && Number.isNaN(at.getTime())) throw new UserFacingError("Give a valid publish time.");
  if (!p.body.trim()) throw new UserFacingError("Write the post before publishing it.");
  const now = new Date();
  const when = at ?? (p.publishedAt && new Date(p.publishedAt) <= now ? p.publishedAt : now);
  try {
    await tx
      .update(blogPosts)
      .set({ status: "published", publishedAt: when })
      .where(and(eq(blogPosts.subAccountId, subAccountId), eq(blogPosts.id, postId)));
  } catch (error) {
    friendly(error);
  }
}

/** Back to a draft (taken off the blog, or no longer scheduled). The date is kept for publishing again. */
export async function unpublishBlogPost(tx: UserTx, subAccountId: string, postId: string) {
  const p = await getBlogPost(tx, subAccountId, postId);
  if (!p) throw new UserFacingError("No blog post with that id in this client account.");
  // A scheduled post that's unscheduled forgets its future time.
  const keep = p.publishedAt && new Date(p.publishedAt) <= new Date() ? p.publishedAt : null;
  try {
    await tx.update(blogPosts).set({ status: "draft", publishedAt: keep }).where(and(eq(blogPosts.subAccountId, subAccountId), eq(blogPosts.id, postId)));
  } catch (error) {
    friendly(error);
  }
}

export async function deleteBlogPost(tx: UserTx, subAccountId: string, postId: string) {
  try {
    const rows = await tx.delete(blogPosts).where(and(eq(blogPosts.subAccountId, subAccountId), eq(blogPosts.id, postId))).returning({ id: blogPosts.id });
    if (!rows.length) throw new UserFacingError("No blog post with that id in this client account, or you can't delete it.");
  } catch (error) {
    friendly(error);
  }
}

// ── For visitors ──────────────────────────────────────────────────────────────────────────────────────────────

export type PublicBlogCard = {
  slug: string;
  title: string;
  excerpt: string;
  coverImageUrl: string | null;
  authorName?: string;
  categories?: string[];
  publishedAt: string;
};
export type PublicBlogIndex = { business: string; timezone: string; categories: string[]; total: number; page: number; pageSize: number; posts: PublicBlogCard[] };
export type PublicBlogPost = {
  business: string;
  timezone: string;
  post: PublicBlogCard & { body: string; seoTitle: string; seoDescription: string; updatedAt: string; authorName: string; categories: string[] };
  more: PublicBlogCard[];
};

const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);

/** For visitors (withAnon): a page of live posts, or null (no such blog). */
export async function publicBlogIndex(tx: UserTx, subAccountId: string, opts: { category?: string | null; page?: number } = {}): Promise<PublicBlogIndex | null> {
  if (!isUuid(subAccountId)) return null;
  const page = Number.isFinite(opts.page) ? Math.min(Math.max(Math.trunc(opts.page!), 1), 1000) : 1;
  const category = (opts.category ?? "").slice(0, 60);
  const rows = await tx.execute<{ j: PublicBlogIndex | null }>(sql`select app.blog_index(${subAccountId}::uuid, ${category}, ${page}) as j`);
  return rows[0]?.j ?? null;
}

/** For visitors (withAnon): a live post, or null. */
export async function publicBlogPost(tx: UserTx, subAccountId: string, slug: string): Promise<PublicBlogPost | null> {
  if (!isUuid(subAccountId) || !blogSlugSchema.safeParse(slug).success) return null;
  const rows = await tx.execute<{ j: PublicBlogPost | null }>(sql`select app.blog_post_public(${subAccountId}::uuid, ${slug}) as j`);
  return rows[0]?.j ?? null;
}

// ── Rendering ─────────────────────────────────────────────────────────────────────────────────────────────────

const RENDER_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    "h1", "h2", "h3", "h4", "h5", "h6", "p", "br", "hr", "a", "img", "strong", "b", "em", "i", "u", "s", "del", "ins", "sub", "sup", "small", "mark",
    "blockquote", "pre", "code", "ul", "ol", "li", "dl", "dt", "dd", "table", "thead", "tbody", "tr", "th", "td", "caption", "figure", "figcaption", "span", "div", "iframe",
  ],
  allowedAttributes: {
    a: ["href", "title", "target", "rel"],
    img: ["src", "alt", "title", "width", "height", "loading"],
    th: ["align", "colspan", "rowspan"],
    td: ["align", "colspan", "rowspan"],
    ol: ["start"],
    code: ["class"],
    iframe: ["src", "title", "width", "height", "allow", "allowfullscreen", "frameborder", "loading", "referrerpolicy"],
  },
  allowedSchemes: ["http", "https", "mailto", "tel"],
  allowedSchemesByTag: { img: ["https"], iframe: ["https"] },
  allowProtocolRelative: false,
  allowedClasses: { code: [/^language-[a-z0-9+#-]{1,30}$/] },
  // Only YouTube and Vimeo players may be embedded.
  allowedIframeHostnames: ["www.youtube.com", "www.youtube-nocookie.com", "player.vimeo.com"],
  exclusiveFilter: (frame) => (frame.tag === "img" && !frame.attribs.src) || (frame.tag === "iframe" && !frame.attribs.src),
  transformTags: {
    a: (tagName, attribs) => {
      const external = /^https?:\/\//i.test(attribs.href ?? "");
      return { tagName, attribs: external ? { ...attribs, target: "_blank", rel: "noopener noreferrer" } : attribs };
    },
    img: (tagName, attribs) => ({ tagName, attribs: { ...attribs, loading: "lazy" } }),
    iframe: (tagName, attribs) => ({ tagName, attribs: { ...attribs, loading: "lazy", referrerpolicy: "strict-origin-when-cross-origin" } }),
  },
};

/** A post's Markdown as safe HTML: scripts, event handlers, forms and other sites' frames (but YouTube / Vimeo) removed. */
export function renderBlogMarkdown(markdown: string): string {
  const html = marked.parse(markdown.slice(0, MAX_BLOG_BODY), { async: false, gfm: true, breaks: false }) as string;
  return sanitizeHtml(html, RENDER_OPTIONS);
}

/** Minutes to read at 200 words a minute (at least 1). */
export function readingMinutes(markdown: string) {
  const words = markdown.replace(/[#>*_`~[\]()!-]/g, " ").split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

const xml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

/** RSS 2.0 of the blog's latest posts; `base` is the blog's address (https://example.com/blog). */
export function blogRss(index: PublicBlogIndex, base: string) {
  const items = index.posts
    .map((p) =>
      [
        "<item>",
        `<title>${xml(p.title)}</title>`,
        `<link>${xml(`${base}/${p.slug}`)}</link>`,
        `<guid isPermaLink="true">${xml(`${base}/${p.slug}`)}</guid>`,
        `<pubDate>${new Date(p.publishedAt).toUTCString()}</pubDate>`,
        p.excerpt ? `<description>${xml(p.excerpt)}</description>` : "",
        ...(p.categories ?? []).map((c) => `<category>${xml(c)}</category>`),
        "</item>",
      ].join(""),
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
<title>${xml(`${index.business} blog`)}</title>
<link>${xml(base)}</link>
<description>${xml(`Latest posts from ${index.business}`)}</description>
<atom:link href="${xml(`${base}/rss.xml`)}" rel="self" type="application/rss+xml"/>
${items}
</channel>
</rss>
`;
}
