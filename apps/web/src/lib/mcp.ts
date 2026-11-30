import "server-only";
import {
  aiPageSchema,
  createPage,
  getBrandKit,
  getPage,
  listCalendars,
  listForms,
  listPages,
  publishPage,
  savePageContent,
  sectionSchema,
  SECTION_LABELS,
  UserFacingError,
  withIds,
  type ApiTokenIdentity,
  type PageContent,
} from "@asr/core";
import { getDatabase, withUser, type UserTx } from "@asr/db";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

const pageBody = aiPageSchema.omit({ title: true });

function ok(data: unknown) {
  return { content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }] };
}
function fail(message: string) {
  return { content: [{ type: "text" as const, text: message }], isError: true };
}

/**
 * The MCP server for one access key: every tool works only in that key's client account and
 * runs as the key's owner, so row-level security applies exactly as in the app.
 */
export function buildMcpServer(identity: ApiTokenIdentity, origin: string) {
  const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(getDatabase(), { sub: identity.userId, role: "authenticated" }, fn);
  const sub = identity.subAccountId;
  const editorUrl = (id: string) => `${origin}/s/${sub}/pages/${id}`;
  const liveUrl = (slug: string) => `${origin}/p/${sub}/${slug}`;

  const server = new McpServer(
    { name: "asr-pages", version: "1.0.0" },
    {
      instructions:
        "Builds web pages for one business. Start with get_brand_kit (business facts and brand colour) and list_section_types (the page format). " +
        "Pages are a list of typed sections, not HTML. Use only facts from the brand kit or the user; mark missing facts as [placeholders]. " +
        "Create drafts with create_page, refine with update_section, and publish only when the user asks.",
    },
  );

  const tool = <S extends z.ZodRawShape>(
    name: string,
    description: string,
    input: S,
    run: (args: z.infer<z.ZodObject<S>>) => Promise<unknown>,
    readOnly = false,
  ) =>
    server.registerTool(name, { description, inputSchema: input, annotations: { readOnlyHint: readOnly } }, (async (args: z.infer<z.ZodObject<S>>) => {
      try {
        return ok(await run(args));
      } catch (error) {
        if (error instanceof UserFacingError) return fail(error.message);
        if (error instanceof z.ZodError) return fail(`Invalid input: ${error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
        console.error("mcp tool error", name, error);
        return fail("Something went wrong on our side. Try again.");
      }
    }) as never);

  tool("get_brand_kit", "The business's name, brand colour and known facts (from its custom values). Call this first.", {}, async () => {
    const kit = await as((tx) => getBrandKit(tx, sub));
    return { businessName: kit.businessName, brandColor: kit.primaryColor, facts: kit.facts };
  }, true);

  tool("list_section_types", "The JSON format of each section type a page can contain.", {}, async () => ({
    sectionTypes: Object.entries(SECTION_LABELS).map(([type, label]) => ({ type, label })),
    sectionSchema: z.toJSONSchema(sectionSchema),
    pageSchema: z.toJSONSchema(pageBody),
    notes: "Links may be https:// URLs, #anchors (#contact goes to the last section), tel: or mailto:. Image URLs must be https or null.",
  }), true);

  tool("list_pages", "This business's pages with their status and links.", {}, async () =>
    (await as((tx) => listPages(tx, sub))).map((p) => ({
      id: p.id,
      title: p.title,
      status: p.publishedAt ? (p.hasUnpublishedChanges ? "live, with unpublished edits" : "live") : "draft",
      editorUrl: editorUrl(p.id),
      liveUrl: p.publishedAt ? liveUrl(p.slug) : null,
    })), true);

  tool("list_forms", "This business's lead forms. Put one on a page with a section of type \"form\" and its id as formId.", {}, async () =>
    (await as((tx) => listForms(tx, sub))).map((f) => ({ id: f.id, name: f.name, status: f.status, submissions: f.submissions })), true);

  tool("list_calendars", "This business's booking calendars. Put one on a page with a section of type \"booking\" and its id as calendarId.", {}, async () =>
    (await as((tx) => listCalendars(tx, sub)).catch(() => [])).map((c) => ({ id: c.id, name: c.name, durationMinutes: c.durationMinutes, status: c.status })), true);

  tool("get_page", "A page's full content: theme, SEO and sections (each with an id).", { page_id: z.uuid() }, async ({ page_id }) => {
    const page = await as((tx) => getPage(tx, sub, page_id));
    if (!page) throw new UserFacingError("No page with that id.");
    return { id: page.id, title: page.title, slug: page.slug, content: page.content, editorUrl: editorUrl(page.id) };
  }, true);

  tool(
    "create_page",
    "Create a draft page from sections. Returns its id and a link for the user to review and publish.",
    { title: z.string().min(1).max(120).describe("Internal page name"), page: pageBody },
    async ({ title, page }) => {
      const content: PageContent = { theme: page.theme, seo: page.seo, sections: withIds(page.sections) };
      const created = await as((tx) => createPage(tx, { agencyId: identity.agencyId, subAccountId: sub, userId: identity.userId }, { title, content }));
      return { id: created.id, slug: created.slug, editorUrl: editorUrl(created.id), sectionIds: content.sections.map((s) => s.id) };
    },
  );

  tool(
    "update_page",
    "Replace a page's whole draft (theme, SEO and all sections). Prefer update_section for small changes.",
    { page_id: z.uuid(), page: pageBody },
    async ({ page_id, page }) => {
      await as((tx) => savePageContent(tx, sub, page_id, { theme: page.theme, seo: page.seo, sections: withIds(page.sections) }));
      return { ok: true, editorUrl: editorUrl(page_id) };
    },
  );

  tool(
    "update_section",
    "Replace one section of a page's draft, or insert a new one. Use get_page to find section ids.",
    {
      page_id: z.uuid(),
      section_id: z.string().optional().describe("Section to replace; omit to insert a new section"),
      position: z.number().int().min(0).optional().describe("Where to insert a new section (0 = top); default is the end"),
      section: sectionSchema,
    },
    async ({ page_id, section_id, position, section }) => {
      return as(async (tx) => {
        const page = await getPage(tx, sub, page_id);
        if (!page) throw new UserFacingError("No page with that id.");
        const sections = [...page.content.sections];
        let id = section_id;
        if (section_id) {
          const i = sections.findIndex((s) => s.id === section_id);
          if (i < 0) throw new UserFacingError("No section with that id on this page.");
          sections[i] = { ...section, id: section_id };
        } else {
          const [added] = withIds([section]);
          id = added!.id;
          sections.splice(position ?? sections.length, 0, added!);
        }
        await savePageContent(tx, sub, page_id, { ...page.content, sections });
        return { ok: true, sectionId: id, editorUrl: editorUrl(page_id) };
      });
    },
  );

  tool("publish_page", "Make the page's current draft live. Only do this when the user asks.", { page_id: z.uuid() }, async ({ page_id }) => {
    return as(async (tx) => {
      const page = await getPage(tx, sub, page_id);
      if (!page) throw new UserFacingError("No page with that id.");
      await publishPage(tx, sub, page_id);
      return { ok: true, liveUrl: liveUrl(page.slug) };
    });
  });

  return server;
}
