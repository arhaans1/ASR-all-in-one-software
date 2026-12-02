import "server-only";
import {
  aiPageSchema,
  createPage,
  FUNNEL_KINDS,
  FUNNEL_TEMPLATES,
  funnelSettingsSchema,
  getBrandKit,
  getFunnel,
  getPage,
  instantiateFunnelTemplate,
  listFunnels,
  listPages,
  publishPage,
  savePageContent,
  sectionSchema,
  SECTION_LABELS,
  UserFacingError,
  withIds,
  type PageContent,
} from "@asr/core";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";

const pageBody = aiPageSchema.omit({ title: true });

/** Pages & funnels: build pages from typed sections, then publish. */
export function pageTools(tool: ToolFn, ctx: McpCtx) {
  const urls = (sub: string) => ({ editor: (id: string) => `${ctx.origin}/s/${sub}/pages/${id}`, live: (slug: string) => `${ctx.origin}/p/${sub}/${slug}` });

  tool("get_brand_kit", "The business's name, brand colour and known facts (custom values). Call before writing pages or messages.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    const kit = await ctx.as((tx) => getBrandKit(tx, a.scope.subAccountId));
    return { businessName: kit.businessName, brandColor: kit.primaryColor, facts: kit.facts };
  }, { readOnly: true });

  tool("list_section_types", "The JSON format of each page section type (pages are typed sections, not HTML).", {}, async () => ({
    sectionTypes: Object.entries(SECTION_LABELS).map(([type, label]) => ({ type, label })),
    sectionSchema: z.toJSONSchema(sectionSchema),
    pageSchema: z.toJSONSchema(pageBody),
    notes: "Links may be https:// URLs, #anchors (#contact goes to the last section), tel: or mailto:. Image URLs must be https or null. Use only facts from the brand kit or the user; mark missing facts as [placeholders].",
  }), { readOnly: true });

  tool("list_pages", "Pages with their status and links.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    const u = urls(a.scope.subAccountId);
    return (await ctx.as((tx) => listPages(tx, a.scope.subAccountId))).map((p) => ({
      id: p.id,
      title: p.title,
      status: p.publishedAt ? (p.hasUnpublishedChanges ? "live, with unpublished edits" : "live") : "draft",
      editorUrl: u.editor(p.id),
      liveUrl: p.publishedAt ? u.live(p.slug) : null,
    }));
  }, { readOnly: true });

  tool("get_page", "A page's full content: theme, SEO and sections (each with an id).", { ...subArg, page_id: z.uuid() }, async ({ sub_account_id, page_id }) => {
    const a = await ctx.account(sub_account_id);
    const page = await ctx.as((tx) => getPage(tx, a.scope.subAccountId, page_id));
    if (!page) throw new UserFacingError("No page with that id.");
    return { id: page.id, title: page.title, slug: page.slug, content: page.content, editorUrl: urls(a.scope.subAccountId).editor(page.id) };
  }, { readOnly: true });

  tool("create_page", "Create a draft page from sections. Returns its id and a link for the user to review and publish.", { ...subArg, title: z.string().min(1).max(120).describe("Internal page name"), page: pageBody }, async ({ sub_account_id, title, page }) => {
    const a = await ctx.account(sub_account_id);
    const content: PageContent = { theme: page.theme, seo: page.seo, sections: withIds(page.sections) };
    const created = await ctx.as((tx) => createPage(tx, a.scope, { title, content }));
    return { id: created.id, slug: created.slug, editorUrl: urls(a.scope.subAccountId).editor(created.id), sectionIds: content.sections.map((s) => s.id) };
  });

  tool("update_page", "Replace a page's whole draft (theme, SEO and all sections). Prefer update_section for small changes.", { ...subArg, page_id: z.uuid(), page: pageBody }, async ({ sub_account_id, page_id, page }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as(async (tx) => {
      const current = await getPage(tx, a.scope.subAccountId, page_id);
      await savePageContent(tx, a.scope.subAccountId, page_id, { theme: page.theme, seo: page.seo, sections: withIds(page.sections), popup: current?.content.popup ?? null });
    });
    return { ok: true, editorUrl: urls(a.scope.subAccountId).editor(page_id) };
  });

  tool(
    "update_section",
    "Replace one section of a page's draft, or insert a new one. Use get_page to find section ids.",
    { ...subArg, page_id: z.uuid(), section_id: z.string().optional().describe("Section to replace; omit to insert"), position: z.number().int().min(0).optional().describe("Where to insert (0 = top); default is the end"), section: sectionSchema },
    async ({ sub_account_id, page_id, section_id, position, section }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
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
        return { ok: true, sectionId: id, editorUrl: urls(sub).editor(page_id) };
      });
    },
  );

  tool("publish_page", "Make the page's current draft live. Only when the user asks.", { ...subArg, page_id: z.uuid() }, async ({ sub_account_id, page_id }) => {
    const a = await ctx.account(sub_account_id);
    return ctx.as(async (tx) => {
      const page = await getPage(tx, a.scope.subAccountId, page_id);
      if (!page) throw new UserFacingError("No page with that id.");
      await publishPage(tx, a.scope.subAccountId, page_id);
      return { ok: true, liveUrl: urls(a.scope.subAccountId).live(page.slug) };
    });
  });

  const funnelUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/funnels/${id}`;

  tool("list_funnel_types", "Funnel types and whether their template is ready. Use with create_funnel_from_template.", {}, async () =>
    Object.entries(FUNNEL_KINDS).map(([type, t]) => ({ type, label: t.label, description: t.description, ready: type in FUNNEL_TEMPLATES })),
  { readOnly: true });

  tool(
    "create_funnel_from_template",
    "Create a funnel from a template (admins): its pages, popup form, automations, pipeline, linked webinar, custom values and setup checklist, all as drafts. Nothing sends until the user publishes it in the app. Returns the funnel's link.",
    {
      ...subArg,
      type: z.enum(Object.keys(FUNNEL_KINDS) as [string, ...string[]]).describe("Funnel type (see list_funnel_types)"),
      name: z.string().min(1).max(80).describe("Funnel name, e.g. March masterclass"),
      settings: funnelSettingsSchema.partial().optional().describe("Optional: eventStart (ISO date-time), timezone (default Asia/Kolkata), room (in_app | zoom | meet), joinLink, whatsappGroupLink, hostName, offerLink, price, whatsappChannel (qr | api | none)"),
    },
    async ({ sub_account_id, type, name, settings }) => {
      const a = await ctx.account(sub_account_id);
      const created = await ctx.as((tx) => instantiateFunnelTemplate(tx, a.scope, { type, name, settings: settings ?? {} }));
      const f = await ctx.as((tx) => getFunnel(tx, a.scope.subAccountId, created.id));
      return {
        id: created.id,
        name: created.name,
        status: "draft",
        url: funnelUrl(a.scope.subAccountId, created.id),
        steps: f?.steps.map((s) => ({ name: s.name, kind: s.kind, pageId: s.pageId })),
        checklist: f?.checklist.map((c) => ({ item: c.label, done: c.done })),
        next: "Ask the user to open the funnel link, finish the checklist (date, links, copy marked [EDIT]) and publish it there.",
      };
    },
  );

  tool("list_funnels", "Funnels with their type, event time and status.", { ...subArg }, async ({ sub_account_id }) => {
    const a = await ctx.account(sub_account_id);
    return (await ctx.as((tx) => listFunnels(tx, a.scope.subAccountId))).map((f) => ({ id: f.id, name: f.name, type: f.type, status: f.status, url: funnelUrl(a.scope.subAccountId, f.id) }));
  }, { readOnly: true });

  tool("get_funnel", "A funnel's steps, settings, what it created and its setup checklist.", { ...subArg, funnel_id: z.uuid() }, async ({ sub_account_id, funnel_id }) => {
    const a = await ctx.account(sub_account_id);
    const f = await ctx.as((tx) => getFunnel(tx, a.scope.subAccountId, funnel_id));
    if (!f) throw new UserFacingError("No funnel with that id.");
    return {
      id: f.id,
      name: f.name,
      type: f.type,
      status: f.status,
      settings: f.settings,
      mergeFields: f.merge,
      steps: f.steps.map((s) => ({ key: s.key, name: s.name, kind: s.kind, pageId: s.pageId, slug: s.slug })),
      forms: f.forms,
      automations: f.workflows,
      pipeline: f.pipeline,
      webinar: f.webinar,
      checklist: f.checklist.map((c) => ({ key: c.key, item: c.label, detail: c.detail, done: c.done })),
      url: funnelUrl(a.scope.subAccountId, f.id),
    };
  }, { readOnly: true });
}
