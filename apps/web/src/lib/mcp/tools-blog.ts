import "server-only";
import { blogPostState, createBlogPost, deleteBlogPost, getBlogPost, listBlogPosts, listDomains, publishBlogPost, unpublishBlogPost, updateBlogPost, UserFacingError, type BlogPostInput } from "@asr/core";
import type { UserTx } from "@asr/db";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

const postShape = {
  slug: z.string().max(100).optional().describe("Web address after /blog/, lowercase with dashes; default from the title"),
  excerpt: z.string().max(500).optional().describe("Short summary for the blog's list, search results and social cards"),
  body: z.string().max(200_000).optional().describe("The post in Markdown (headings ##, lists, links, images ![alt](https://…), tables). Raw HTML is cleaned; only YouTube / Vimeo iframes stay"),
  cover_image_url: z.string().max(2000).nullable().optional().describe("https:// image (upload_media returns one); null removes it"),
  author_name: z.string().max(120).optional(),
  categories: z.array(z.string().max(60)).max(10).optional().describe("Up to 10 category names, e.g. [\"Marketing\", \"Tips\"]"),
  seo_title: z.string().max(200).optional().describe("Search engine title (defaults to the title)"),
  seo_description: z.string().max(500).optional().describe("Search engine description (defaults to the summary)"),
};
type PostArgs = { title?: string } & { [K in keyof typeof postShape]?: z.infer<(typeof postShape)[K]> };

function input(a: PostArgs): Partial<BlogPostInput> {
  return {
    ...(a.title !== undefined ? { title: a.title } : {}),
    ...(a.slug !== undefined ? { slug: a.slug } : {}),
    ...(a.excerpt !== undefined ? { excerpt: a.excerpt } : {}),
    ...(a.body !== undefined ? { body: a.body } : {}),
    ...(a.cover_image_url !== undefined ? { coverImageUrl: a.cover_image_url ?? "" } : {}),
    ...(a.author_name !== undefined ? { authorName: a.author_name } : {}),
    ...(a.categories !== undefined ? { categories: a.categories } : {}),
    ...(a.seo_title !== undefined ? { seoTitle: a.seo_title } : {}),
    ...(a.seo_description !== undefined ? { seoDescription: a.seo_description } : {}),
  };
}

const publishArg = {
  publish: z.enum(["now", "draft"]).optional().describe("now: make it live (only when the user asks); draft: take a live or scheduled post back to a draft. Omit to leave it as it is"),
  publish_at: z.iso.datetime({ offset: true }).optional().describe("Schedule (or backdate) instead of now: an ISO time with offset, e.g. 2026-12-20T09:00:00+05:30. Implies publishing"),
};

/**
 * The blog as tools (docs/BLOG.md): Pages & websites. Run as the person (row-level security): writing needs
 * funnels.edit, publishing funnels.publish, deleting funnels.delete; the audit trigger logs changes.
 */
export function blogTools(tool: ToolFn, ctx: McpCtx) {
  async function account(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "funnels");
    return a;
  }

  async function urls(tx: UserTx, sub: string) {
    const domain = (await listDomains(tx, sub)).find((d) => d.status === "active");
    return { blog: domain ? `https://${domain.hostname}/blog` : `${ctx.origin}/b/${sub}`, editor: (id: string) => `${ctx.origin}/s/${sub}/pages/blog/${id}` };
  }

  async function out(tx: UserTx, sub: string, id: string) {
    const p = await getBlogPost(tx, sub, id);
    if (!p) throw new UserFacingError("No blog post with that id in this client account.");
    const u = await urls(tx, sub);
    return {
      id: p.id,
      title: p.title,
      slug: p.slug,
      state: blogPostState(p),
      publishedAt: p.publishedAt,
      excerpt: p.excerpt,
      body: p.body,
      coverImageUrl: p.coverImageUrl,
      authorName: p.authorName,
      categories: p.categories,
      seoTitle: p.seoTitle,
      seoDescription: p.seoDescription,
      editorUrl: u.editor(p.id),
      url: `${u.blog}/${p.slug}`,
    };
  }

  async function applyPublish(tx: UserTx, sub: string, id: string, a: { publish?: "now" | "draft"; publish_at?: string }) {
    if (a.publish === "draft") return unpublishBlogPost(tx, sub, id);
    if (a.publish_at) return publishBlogPost(tx, sub, id, new Date(a.publish_at));
    if (a.publish === "now") return publishBlogPost(tx, sub, id, null);
  }

  tool(
    "list_blog_posts",
    "A client account's blog posts (newest first) with their state (draft, scheduled or live), date, categories and links. The blog shows at /blog on the account's own domain.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const u = await urls(tx, sub);
        const posts = (await listBlogPosts(tx, sub)).map((p) => ({ id: p.id, title: p.title, slug: p.slug, state: blogPostState(p), publishedAt: p.publishedAt, categories: p.categories, url: `${u.blog}/${p.slug}`, editorUrl: u.editor(p.id) }));
        return { posts, blogUrl: u.blog };
      });
    },
    { readOnly: true },
  );

  tool("get_blog_post", "One blog post with its Markdown body and settings.", { ...subArg, post_id: z.uuid() }, async ({ sub_account_id, post_id }) => {
    const a = await account(sub_account_id);
    return ctx.as((tx) => out(tx, a.scope.subAccountId, post_id));
  }, { readOnly: true });

  tool(
    "create_blog_post",
    "Write a blog post for a client account, in Markdown. It's saved as a draft unless publish is now or publish_at is given (only when the user asks to publish). Returns the post with its editor link and its address once live.",
    { ...subArg, title: z.string().trim().min(1).max(200), ...postShape, ...publishArg },
    async ({ sub_account_id, publish, publish_at, ...args }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const created = await createBlogPost(tx, a.scope, { ...input(args), title: args.title });
        await applyPublish(tx, sub, created!.id, { publish, publish_at });
        return out(tx, sub, created!.id);
      });
    },
  );

  tool(
    "update_blog_post",
    "Change a blog post: title, address, summary, Markdown body, cover, author, categories or search texts (only what's passed changes; a live post's changes go live), and publish it now, schedule it (publish_at) or take it back to a draft.",
    { ...subArg, post_id: z.uuid(), title: z.string().trim().min(1).max(200).optional(), ...postShape, ...publishArg },
    async ({ sub_account_id, post_id, publish, publish_at, ...args }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const changes = input(args);
        if (Object.keys(changes).length) await updateBlogPost(tx, sub, post_id, changes);
        await applyPublish(tx, sub, post_id, { publish, publish_at });
        return out(tx, sub, post_id);
      });
    },
  );

  tool(
    "delete_blog_post",
    "Delete a blog post for good (update_blog_post with publish draft takes it offline instead). Only when the user asks.",
    { ...subArg, post_id: z.uuid() },
    async ({ sub_account_id, post_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => deleteBlogPost(tx, a.scope.subAccountId, post_id));
      return { deleted: true, id: post_id };
    },
    { destructive: true },
  );
}
