import "server-only";
import {
  builtInKbArticles,
  createKbArticle,
  deleteKbArticle,
  docHtmlToMarkdown,
  getKbArticle,
  isSupportStaff,
  KB_AUDIENCES,
  rankKbArticles,
  searchKbArticles,
  syncKbArticles,
  updateKbArticle,
  UserFacingError,
  type KbAudience,
} from "@asr/core";
import { z } from "zod";
import type { McpCtx, ToolFn } from "./context";

const audienceArg = z.enum(["account", "agency", "admin"]);
const slugArg = z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(80).describe("The article's address, e.g. contacts (from search_help_articles)");

/**
 * The help center as tools (docs/SUPPORT.md): anyone signed in searches and reads the help articles (the same ones the
 * app shows); platform support staff also write them. Row-level security decides what each person sees and changes.
 */
export function helpTools(tool: ToolFn, ctx: McpCtx) {
  async function staff() {
    if (!(await ctx.as((tx) => isSupportStaff(tx)))) throw new UserFacingError("Only ASR support staff can change help articles.");
  }

  tool(
    "search_help_articles",
    "Search the app's help center: detailed how-to articles for every feature (client accounts, agencies; super admin ones for support staff). Without a query, lists every article. Use get_help_article to read one.",
    { query: z.string().max(200).optional().describe("Words to search for, e.g. import contacts from csv"), audience: audienceArg.optional().describe("Only articles for client accounts (account), agencies or the super admin panel"), limit: z.number().int().min(1).max(200).optional() },
    async ({ query, audience, limit }) => {
      const audiences = audience ? [audience] : [...KB_AUDIENCES];
      const results = await ctx.as((tx) => searchKbArticles(tx, query ?? "", { audiences, limit: limit ?? (query ? 10 : 200) }));
      if (query?.trim() && !results.length) {
        // Nothing has every word: rank by meaning instead (synonyms, titles, headings), like the help chat.
        const ranked = await ctx.as((tx) => rankKbArticles(tx, query, { audiences, limit: limit ?? 10 }));
        return { articles: ranked.map((r) => ({ slug: r.slug, title: r.title, summary: r.summary, audience: r.audience, area: r.area, published: true, snippet: r.summary })) };
      }
      return {
        articles: results.map((r) => ({ slug: r.slug, title: r.title, summary: r.summary, audience: r.audience, area: r.area, published: r.published, snippet: r.snippet.replace(/\[\[|\]\]/g, "") })),
      };
    },
    { readOnly: true },
  );

  tool(
    "get_help_article",
    "Read one help article as Markdown (links to other articles are /help/<slug>).",
    { slug: slugArg },
    async ({ slug }) => {
      const a = await ctx.as((tx) => getKbArticle(tx, slug));
      if (!a) throw new UserFacingError("No help article with that address.");
      return { id: a.id, slug: a.slug, title: a.title, summary: a.summary, audience: a.audience, area: a.area, position: a.position, published: a.published, editedByStaff: a.edited, updatedAt: a.updatedAt.toISOString(), content: a.bodyMd || docHtmlToMarkdown(a.bodyHtml) };
    },
    { readOnly: true },
  );

  const fields = {
    title: z.string().min(1).max(200).optional(),
    summary: z.string().max(500).optional().describe("One or two sentences shown in lists and search"),
    audience: audienceArg.optional().describe("Who it's for: account (client accounts), agency, admin (support staff only)"),
    area: z.string().regex(/^[a-z_]{1,40}$/).optional().describe("Topic key, e.g. contacts, automations, billing"),
    position: z.number().int().min(0).max(100000).optional().describe("Order in the help center (lower first)"),
    content: z.string().max(200000).optional().describe("The article in Markdown"),
    published: z.boolean().optional(),
  };

  tool(
    "create_help_article",
    "Support staff only: a new help article in Markdown (a draft unless published: true).",
    { slug: slugArg, ...fields, title: z.string().min(1).max(200), content: z.string().max(200000) },
    async ({ slug, title, summary, audience, area, position, content, published }) => {
      await staff();
      const a = await ctx.as((tx) => createKbArticle(tx, { slug, title, summary: summary ?? "", audience: (audience ?? "account") as KbAudience, area: area ?? "general", position: position ?? 1000, bodyMd: content, published: published ?? false }));
      return { id: a.id, slug: a.slug, published: a.published, url: `${ctx.origin}/admin/help/a/${a.slug}` };
    },
  );

  tool(
    "update_help_article",
    "Support staff only: change a help article's title, summary, audience, area, order, Markdown content, address (new_slug) or published state.",
    { slug: slugArg, new_slug: slugArg.optional(), ...fields },
    async ({ slug, new_slug, title, summary, audience, area, position, content, published }) => {
      await staff();
      const current = await ctx.as((tx) => getKbArticle(tx, slug));
      if (!current) throw new UserFacingError("No help article with that address.");
      const a = await ctx.as((tx) => updateKbArticle(tx, current.id, { slug: new_slug, title, summary, audience, area, position, bodyMd: content, published }));
      return { id: a.id, slug: a.slug, published: a.published, url: `${ctx.origin}/admin/help/a/${a.slug}` };
    },
  );

  tool(
    "delete_help_article",
    "Support staff only: delete a help article for everyone (a built-in one comes back at the next sync_help_articles). Ask the user first.",
    { slug: slugArg },
    async ({ slug }) => {
      await staff();
      const current = await ctx.as((tx) => getKbArticle(tx, slug));
      if (!current) throw new UserFacingError("No help article with that address.");
      await ctx.as((tx) => deleteKbArticle(tx, current.id));
      return { deleted: true, slug };
    },
    { destructive: true },
  );

  tool(
    "sync_help_articles",
    "Support staff only: bring in the app's built-in help articles. New ones are added, ones nobody edited are updated, and ones staff edited are left alone (listed in edited).",
    {},
    async () => {
      await staff();
      return ctx.as((tx) => syncKbArticles(tx, builtInKbArticles()));
    },
  );
}
