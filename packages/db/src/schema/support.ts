import { sql } from "drizzle-orm";
import { boolean, check, customType, index, integer, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { profiles } from "./tenancy";

const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

/**
 * Help center articles (docs/SUPPORT.md): platform records, not tenant data. Everyone signed in reads published
 * agency / account articles; admin articles, drafts and every write are for platform support staff
 * (app.is_support_staff()). Built-in articles come from packages/core/kb (seed_hash: the built-in text last synced).
 */
export const kbArticles = pgTable(
  "kb_articles",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    slug: text("slug").notNull().unique(),
    title: text("title").notNull(),
    summary: text("summary").notNull().default(""),
    audience: text("audience").notNull(),
    area: text("area").notNull().default("general"),
    position: integer("position").notNull().default(1000),
    bodyMd: text("body_md").notNull().default(""),
    bodyHtml: text("body_html").notNull().default(""),
    published: boolean("published").notNull().default(true),
    seedHash: text("seed_hash"),
    search: tsvector("search").generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', coalesce(summary, '')), 'B') || setweight(to_tsvector('english', coalesce(body_md, '')), 'C')`,
    ),
    createdBy: uuid("created_by").references(() => profiles.id, { onDelete: "set null" }),
    updatedBy: uuid("updated_by").references(() => profiles.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("kb_articles_search_idx").using("gin", t.search),
    index("kb_articles_audience_idx").on(t.audience, t.position),
    check("kb_articles_audience_check", sql`${t.audience} in ('agency', 'account', 'admin')`),
    check("kb_articles_slug_check", sql`${t.slug} ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(${t.slug}) <= 80`),
    check("kb_articles_area_check", sql`${t.area} ~ '^[a-z_]{1,40}$'`),
    check("kb_articles_title_check", sql`length(${t.title}) between 1 and 200`),
  ],
);
