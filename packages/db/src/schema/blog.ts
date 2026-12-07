import { sql } from "drizzle-orm";
import { check, foreignKey, index, pgTable, text, timestamp, unique, uuid } from "drizzle-orm/pg-core";
import { profiles, subAccounts } from "./tenancy";

/**
 * Blog posts of a client account (docs/BLOG.md), written in Markdown in the app or by an AI app through MCP, and
 * shown on the account's own domain at /blog and /blog/<slug> (and /b/<account>/… on the app's address). A post is
 * live when it's published and its publish time has come (a later time schedules it). Visitors read them only
 * through app.blog_index / app.blog_post_public; the team through row-level security ("Pages & websites").
 */
export const blogPosts = pgTable(
  "blog_posts",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    agencyId: uuid("agency_id").notNull(),
    subAccountId: uuid("sub_account_id").notNull(),
    title: text("title").notNull(),
    slug: text("slug").notNull(),
    /** Short summary for the blog's list, search results and social cards. */
    excerpt: text("excerpt").notNull().default(""),
    /** Markdown (some HTML allowed); cleaned when shown. */
    body: text("body").notNull().default(""),
    coverImageUrl: text("cover_image_url"),
    authorName: text("author_name").notNull().default(""),
    categories: text("categories").array().notNull().default(sql`'{}'::text[]`),
    seoTitle: text("seo_title").notNull().default(""),
    seoDescription: text("seo_description").notNull().default(""),
    /** "draft" | "published"; a published post with publishedAt in the future is scheduled. */
    status: text("status").notNull().default("draft"),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({ name: "blog_posts_sub_account_fk", columns: [t.subAccountId, t.agencyId], foreignColumns: [subAccounts.id, subAccounts.agencyId] }).onDelete("cascade"),
    unique("blog_posts_slug_key").on(t.subAccountId, t.slug),
    index("blog_posts_live_idx").on(t.subAccountId, t.status, t.publishedAt),
    check("blog_posts_title_check", sql`length(btrim(${t.title})) between 1 and 200`),
    check("blog_posts_slug_check", sql`${t.slug} ~ '^[a-z0-9]([a-z0-9-]{0,98}[a-z0-9])?$'`),
    check("blog_posts_excerpt_check", sql`length(${t.excerpt}) <= 500`),
    check("blog_posts_body_check", sql`length(${t.body}) <= 200000`),
    check("blog_posts_cover_check", sql`${t.coverImageUrl} is null or (${t.coverImageUrl} ~ '^https://' and length(${t.coverImageUrl}) <= 2000)`),
    check("blog_posts_author_check", sql`length(${t.authorName}) <= 120`),
    check("blog_posts_categories_check", sql`cardinality(${t.categories}) <= 10 and pg_column_size(${t.categories}) <= 1024`),
    check("blog_posts_seo_check", sql`length(${t.seoTitle}) <= 200 and length(${t.seoDescription}) <= 500`),
    check("blog_posts_status_check", sql`${t.status} in ('draft', 'published')`),
    check("blog_posts_published_check", sql`${t.status} = 'draft' or ${t.publishedAt} is not null`),
  ],
);
