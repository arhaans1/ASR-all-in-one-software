import "server-only";
import {
  addPagesToWebsite,
  type ClientOrigins,
  clientPageUrl,
  copyWebsiteToAccount,
  deletePages,
  unpublishPages,
  canManage,
  createFolder,
  deletePage,
  funnelStats,
  funnelStepDetails,
  funnelStepPageType,
  getFunnel,
  listDomains,
  moveFunnelStepToFunnel,
  removeFunnelStep,
  saveFunnelStepSettings,
  createWebsite,
  createWebsitePage,
  savePageQuickSettings,
  websiteStats,
  deleteFolder,
  deleteFunnels,
  duplicateFunnelStep,
  renameFunnel,
  deleteWebsite,
  duplicateWebsite,
  FOLDER_KINDS,
  getWebsite,
  listFolders,
  listWebsites,
  moveToFolder,
  pageLiveUrl,
  primarySiteDomain,
  publishWebsite,
  removePageFromWebsite,
  renameFolder,
  setPageFolder,
  setPageInMenu,
  unpublishWebsite,
  updateWebsite,
  websitesBulk,
  UserFacingError,
} from "@asr/core";
import { z } from "zod";
import { purgeAccountPages } from "@/lib/public-cache";
import { argDates, rangeArgs } from "./date-args";
import { requireModuleAccess } from "./access";
import { iso, subArg, type McpCtx, type ToolFn } from "./context";

/**
 * Folders (funnels, websites and a website's pages) and websites as tools, like Funnels and Websites in the app
 * (docs/FUNNELS.md "Folders" and "Websites"; docs/MCP-TOOLS.md "Folders and websites"). Runs as the person (RLS):
 * anyone with Pages & funnels reads; people who can edit pages change folders and websites; moving funnels is admin-only.
 */
export function siteTools(tool: ToolFn, ctx: McpCtx) {
  async function account(subAccountId?: string) {
    const a = await ctx.account(subAccountId);
    requireModuleAccess(a, "funnels");
    return a;
  }
  const kind = z.enum(FOLDER_KINDS).describe("funnel: Funnels list folders; website: Websites list folders; page: folders of pages inside one website (needs website_id)");
  const websiteUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/websites/${id}`;

  tool(
    "list_folders",
    "Folders of the Funnels list (kind funnel), the Websites list (kind website) or of the pages inside a website (kind page, with website_id), in order, with how many items each holds.",
    { ...subArg, kind, website_id: z.uuid().optional() },
    async ({ sub_account_id, kind, website_id }) => {
      const a = await account(sub_account_id);
      return ctx.as((tx) => listFolders(tx, a.scope.subAccountId, kind, website_id));
    },
    { readOnly: true },
  );

  tool(
    "create_folder",
    "Add a folder to the Funnels list (kind funnel), the Websites list (kind website), or inside a website for its pages (kind page, with website_id). Names are unique per list. Returns its id.",
    { ...subArg, kind, name: z.string().min(1).max(60), website_id: z.uuid().optional() },
    async ({ sub_account_id, kind, name, website_id }) => {
      const a = await account(sub_account_id);
      const id = await ctx.as((tx) => createFolder(tx, a.scope, { kind, name, websiteId: website_id }));
      return { id, kind, name };
    },
  );

  tool(
    "rename_folder",
    "Rename a funnel, website or page folder.",
    { ...subArg, folder_id: z.uuid(), name: z.string().min(1).max(60) },
    async ({ sub_account_id, folder_id, name }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => renameFolder(tx, a.scope.subAccountId, folder_id, name));
      return { id: folder_id, name };
    },
  );

  tool(
    "delete_folder",
    "Delete a folder. What was in it (funnels, websites or pages) is kept and goes to no folder. Ask the user first.",
    { ...subArg, folder_id: z.uuid() },
    async ({ sub_account_id, folder_id }) => {
      const a = await account(sub_account_id);
      const r = await ctx.as((tx) => deleteFolder(tx, a.scope.subAccountId, folder_id));
      return { deleted: true, itemsKept: r.kept };
    },
    { destructive: true },
  );

  tool(
    "move_to_folder",
    "Move funnels (kind funnel; admins), websites (kind website) or a website's pages (kind page) into a folder of the same kind, or out of any folder (folder_id null).",
    { ...subArg, kind, ids: z.array(z.uuid()).min(1).max(500), folder_id: z.uuid().nullable() },
    async ({ sub_account_id, kind, ids, folder_id }) => {
      const a = await account(sub_account_id);
      const moved = await ctx.as((tx) => moveToFolder(tx, a.scope.subAccountId, kind, ids, folder_id));
      return { moved, folderId: folder_id };
    },
  );

  const websiteOut = (sub: string, w: NonNullable<Awaited<ReturnType<typeof getWebsite>>>, origins: ClientOrigins) => ({
    id: w.id,
    name: w.name,
    status: w.status,
    folderId: w.folderId,
    domain: w.domain ? { id: w.domainId, hostname: w.domain, status: w.domainStatus, url: `https://${w.domain}/` } : null,
    homePageId: w.homePageId,
    nav: w.nav,
    footer: w.footer,
    theme: w.theme,
    menuOrFooterChangedSincePublish: w.chromeChanged,
    publishedAt: iso(w.publishedAt),
    views30d: w.views,
    folders: w.folders,
    pages: w.pages.map((p) => ({
      id: p.id,
      title: p.title,
      slug: p.slug,
      folderId: p.folderId,
      status: p.status === "changed" ? "live, unpublished changes" : p.status,
      inMenu: p.inMenu,
      isHome: p.isHome,
      funnelId: p.funnelId,
      views30d: p.views,
      liveUrl: p.status === "draft" ? null : w.domain && w.domainStatus === "active" ? `https://${w.domain}/${p.isHome ? "" : p.slug}` : clientPageUrl(origins, sub, p.slug),
      editUrl: `${ctx.origin}/s/${sub}/pages/${p.id}`,
    })),
    url: websiteUrl(sub, w.id),
  });

  tool(
    "list_websites",
    "A client account's websites with their status, domain, page counts (live, with unpublished changes) and views over 30 days. search matches the site name, a page's name or address, or the domain; folder_id narrows to a folder (\"none\" = in no folder).",
    { ...subArg, search: z.string().max(200).optional(), folder_id: z.string().optional() },
    async ({ sub_account_id, search, folder_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const list = await ctx.as((tx) => listWebsites(tx, sub, { search, folderId: folder_id === undefined ? undefined : folder_id === "none" ? null : folder_id }));
      // Pages are listed by get_website; here only the count, to keep the list short.
      return list.map(({ pages: _pages, ...w }) => ({ ...w, updatedAt: iso(w.updatedAt), url: websiteUrl(sub, w.id) }));
    },
    { readOnly: true },
  );

  tool(
    "get_website",
    "A website: its pages (folder, status, in the menu or not, home page, views, live and editor links), page folders, menu (nav: items with sub-items and a button), footer, look and domain.",
    { ...subArg, website_id: z.uuid() },
    async ({ sub_account_id, website_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const w = await ctx.as((tx) => getWebsite(tx, sub, website_id));
      if (!w) throw new UserFacingError("No website with that id in this client account.");
      return websiteOut(sub, w, await ctx.audience(sub));
    },
    { readOnly: true },
  );

  tool(
    "create_website",
    "Create a website (draft): a set of pages sharing one menu and footer. Optionally connect a domain (from list_domains) and add existing pages (page_ids; the first becomes the home page) to it and its menu. Build pages with create_page or create_website_page, then add_page_to_website.",
    { ...subArg, name: z.string().min(1).max(80), domain_id: z.uuid().optional(), page_ids: z.array(z.uuid()).max(100).optional(), folder_id: z.uuid().optional() },
    async ({ sub_account_id, name, domain_id, page_ids, folder_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const w = await ctx.as(async (tx) => {
        const id = await createWebsite(tx, a.scope, { name, domainId: domain_id, folderId: folder_id });
        if (page_ids?.length) await addPagesToWebsite(tx, sub, id, page_ids, { inMenu: true });
        return getWebsite(tx, sub, id);
      });
      return websiteOut(sub, w!, await ctx.audience(sub));
    },
  );

  const link = { label: z.string().min(1).max(60), page_id: z.uuid().nullish(), href: z.string().max(2000).nullish() };
  const navItem = z.object({ id: z.string().max(40).optional(), ...link, new_tab: z.boolean().optional() });
  const toItem = (i: z.infer<typeof navItem>) => ({ id: i.id, label: i.label, pageId: i.page_id ?? null, href: i.href ?? null, newTab: i.new_tab });

  tool(
    "update_website",
    "Change a website's name, domain (domain_id, null to disconnect; its root then opens the site's home page), home page, menu, footer, look (theme) or folder. nav replaces the whole menu: items [{label, page_id or href, children:[…]}] (one level of sub-items) and an optional cta button. Menu, footer and look changes go live with publish_website.",
    {
      ...subArg,
      website_id: z.uuid(),
      name: z.string().min(1).max(80).optional(),
      domain_id: z.uuid().nullable().optional(),
      home_page_id: z.uuid().nullable().optional(),
      nav: z.object({ items: z.array(navItem.extend({ children: z.array(navItem).optional() })), cta: z.object(link).nullable().optional() }).optional(),
      footer: z.object({ text: z.string().max(500).nullish(), links: z.array(z.object(link)).optional(), show_menu: z.boolean().optional() }).optional(),
      theme: z.object({ primary_color: z.string().nullish(), style: z.enum(["light", "dark"]).nullish(), logo_url: z.string().nullish(), font: z.enum(["sans", "serif"]).nullish() }).optional(),
      folder_id: z.uuid().nullable().optional(),
    },
    async ({ sub_account_id, website_id, name, domain_id, home_page_id, nav, footer, theme, folder_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const w = await ctx.as(async (tx) => {
        await updateWebsite(tx, sub, website_id, {
          name,
          domainId: domain_id,
          homePageId: home_page_id,
          folderId: folder_id,
          nav: nav ? { items: nav.items.map((i) => ({ ...toItem(i), children: (i.children ?? []).map(toItem) })), cta: nav.cta ? { label: nav.cta.label, pageId: nav.cta.page_id ?? null, href: nav.cta.href ?? null } : null } : undefined,
          footer: footer ? { text: footer.text, links: (footer.links ?? []).map((l) => ({ label: l.label, pageId: l.page_id ?? null, href: l.href ?? null })), showMenu: footer.show_menu } : undefined,
          theme: theme ? { primaryColor: theme.primary_color, style: theme.style, logoUrl: theme.logo_url, font: theme.font } : undefined,
        });
        return getWebsite(tx, sub, website_id);
      });
      // The domain and home page are live at once (the domain's root opens the home page).
      if (domain_id !== undefined || home_page_id !== undefined) purgeAccountPages(sub);
      return websiteOut(sub, w!, await ctx.audience(sub));
    },
  );

  tool(
    "add_page_to_website",
    "Add existing pages to a website (moving them from another website if needed), optionally into one of its page folders and into its menu (in_menu; under the menu item menu_parent_id for a sub-item). The first page of a site becomes its home page.",
    { ...subArg, website_id: z.uuid(), page_ids: z.array(z.uuid()).min(1).max(100), folder_id: z.uuid().nullable().optional(), in_menu: z.boolean().default(true), menu_parent_id: z.string().max(40).optional() },
    async ({ sub_account_id, website_id, page_ids, folder_id, in_menu, menu_parent_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const w = await ctx.as(async (tx) => {
        await addPagesToWebsite(tx, sub, website_id, page_ids, { folderId: folder_id ?? null, inMenu: in_menu, menuParentId: menu_parent_id ?? null });
        return getWebsite(tx, sub, website_id);
      });
      purgeAccountPages(sub);
      return websiteOut(sub, w!, await ctx.audience(sub));
    },
  );

  tool(
    "remove_page_from_website",
    "Take a page out of its website and its menu. The page itself stays (find it under All pages).",
    { ...subArg, website_id: z.uuid(), page_id: z.uuid() },
    async ({ sub_account_id, website_id, page_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => removePageFromWebsite(tx, a.scope.subAccountId, website_id, page_id));
      purgeAccountPages(a.scope.subAccountId);
      return { removed: true };
    },
  );

  tool(
    "set_page_in_menu",
    "Show (in_menu true) or hide a page of a website in its menu. Shown pages go at the end, or under the menu item parent_item_id (a sub-item, e.g. \"1:1 Coaching\" under \"Programs\"). Goes live with publish_website.",
    { ...subArg, website_id: z.uuid(), page_id: z.uuid(), in_menu: z.boolean(), parent_item_id: z.string().max(40).optional(), label: z.string().min(1).max(60).optional() },
    async ({ sub_account_id, website_id, page_id, in_menu, parent_item_id, label }) => {
      const a = await account(sub_account_id);
      const nav = await ctx.as((tx) => setPageInMenu(tx, a.scope.subAccountId, website_id, page_id, in_menu, { parentItemId: parent_item_id ?? null, label }));
      return { nav };
    },
  );

  tool(
    "set_page_folder",
    "Put a website page into one of its website's page folders (folder_id null = the site's top level).",
    { ...subArg, page_id: z.uuid(), folder_id: z.uuid().nullable() },
    async ({ sub_account_id, page_id, folder_id }) => {
      const a = await account(sub_account_id);
      await ctx.as((tx) => setPageFolder(tx, a.scope.subAccountId, page_id, folder_id));
      return { pageId: page_id, folderId: folder_id };
    },
  );

  tool(
    "publish_website",
    "Publish a website: its menu, footer and look go live on every page of the site, and every page of the site with unpublished changes is published (pages false: only the menu and footer). unpublish true takes the menu and footer off instead. Ask the user first.",
    { ...subArg, website_id: z.uuid(), pages: z.boolean().default(true), unpublish: z.boolean().default(false) },
    async ({ sub_account_id, website_id, pages, unpublish }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      if (unpublish) {
        await ctx.as((tx) => unpublishWebsite(tx, sub, website_id));
        purgeAccountPages(sub);
        return { status: "draft" };
      }
      const r = await ctx.as((tx) => publishWebsite(tx, sub, website_id, { pages }));
      // Every page of the site shows the menu and footer.
      purgeAccountPages(sub);
      return { status: "published", pagesPublished: r.published, url: websiteUrl(sub, website_id) };
    },
  );

  tool(
    "delete_website",
    "Delete a website. Its page folders, menu and footer go; its pages are kept (in no website) unless `delete_pages` is true, which deletes them for good too (pages that are a funnel step are kept and listed in `kept`). Ask the user first.",
    { ...subArg, website_id: z.uuid(), delete_pages: z.boolean().optional().describe("Also delete the website's pages for good. Default false.") },
    async ({ sub_account_id, website_id, delete_pages }) => {
      const a = await account(sub_account_id);
      const r = await ctx.as((tx) => deleteWebsite(tx, a.scope.subAccountId, website_id, { pages: !!delete_pages }));
      purgeAccountPages(a.scope.subAccountId);
      return { deleted: true, pages_deleted: r.pagesDeleted, kept: r.kept };
    },
    { destructive: true },
  );

  tool(
    "publish_websites",
    "Publish several websites at once (the Websites list's bulk Publish): each one's menu, footer and look go live on every page, and their pages with unpublished changes are published. All or none. Ask the user first.",
    { ...subArg, website_ids: z.array(z.uuid()).min(1).max(100) },
    async ({ sub_account_id, website_ids }) => {
      const a = await account(sub_account_id);
      const r = await ctx.as((tx) => websitesBulk(tx, a.scope.subAccountId, website_ids, { kind: "publish" }));
      purgeAccountPages(a.scope.subAccountId);
      return { published: r.websites, pages_published: r.pages };
    },
  );

  tool(
    "delete_websites",
    "Delete several websites at once (the Websites list's bulk Delete): their page folders, menus and footers go; their pages are kept (in no website) unless `delete_pages` is true, which deletes them for good too (pages that are a funnel step are kept and listed in `kept`). All or none. Ask the user first.",
    { ...subArg, website_ids: z.array(z.uuid()).min(1).max(100), delete_pages: z.boolean().optional().describe("Also delete the websites' pages for good. Default false.") },
    async ({ sub_account_id, website_ids, delete_pages }) => {
      const a = await account(sub_account_id);
      const r = await ctx.as((tx) => websitesBulk(tx, a.scope.subAccountId, website_ids, { kind: "delete", pages: !!delete_pages }));
      purgeAccountPages(a.scope.subAccountId);
      return { deleted: r.websites, pages_deleted: r.pages, kept: r.kept };
    },
    { destructive: true },
  );

  tool(
    "duplicate_website",
    "Copy a website as a new draft: \"<name> (copy)\" (or `name`) with a draft copy of each of its pages (\"<address>-copy\"), its page folders, and its menu, footer and look pointing at the copies. No domain and not published; visits, funnel steps and A/B tests stay with the original. Up to 100 pages. Returns the new website's id.",
    { ...subArg, website_id: z.uuid(), name: z.string().max(80).optional() },
    async ({ sub_account_id, website_id, name }) => {
      const a = await account(sub_account_id);
      const copy = await ctx.as((tx) => duplicateWebsite(tx, a.scope, website_id, { name }));
      return { ...copy, url: websiteUrl(a.scope.subAccountId, copy.id) };
    },
  );

  tool(
    "delete_pages",
    "Delete several pages for good (up to 200), like ticking them on All pages and choosing Delete: their live addresses stop working. Pages that are a funnel step are skipped (listed in `skipped`); a page in a website leaves its menu first. Only when the user clearly asks.",
    { ...subArg, page_ids: z.array(z.uuid()).min(1).max(200) },
    async ({ sub_account_id, page_ids }) => {
      const a = await account(sub_account_id);
      return ctx.as((tx) => deletePages(tx, a.scope.subAccountId, page_ids));
    },
  );

  tool(
    "unpublish_pages",
    "Take several live pages offline (up to 200), like ticking them on All pages or a website's Pages tab and choosing Unpublish: visitors get \"not found\" until they're published again; drafts are kept. Steps of a live funnel are skipped (listed in `skipped`: unpublish the funnel instead). Pages already offline are left alone. Only when the user asks.",
    { ...subArg, page_ids: z.array(z.uuid()).min(1).max(200) },
    async ({ sub_account_id, page_ids }) => {
      const a = await account(sub_account_id);
      const r = await ctx.as((tx) => unpublishPages(tx, a.scope.subAccountId, page_ids));
      if (r.unpublished) purgeAccountPages(a.scope.subAccountId);
      return r;
    },
  );

  tool(
    "copy_website_to_account",
    "Copy a website into another client account of the same agency (admins of both, Pages, Funnels & Forms on there), like Copy to another client account in the app: a draft with copies of its pages (same addresses where free), page folders, menu, footer and look, and the forms its pages show; links to its own pages point at the copies. Booking calendars and products belong to the first account, so they're cleared; menu links to pages outside the site are left out; page code is left out without the custom code permission there. `gaps` lists what to set again in the other account.",
    { ...subArg, website_id: z.uuid(), target_sub_account_id: z.uuid().describe("The client account to copy it to (from list_workspaces)") },
    async ({ sub_account_id, website_id, target_sub_account_id }) => {
      const a = await account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can copy websites to another client account.");
      const t = await account(target_sub_account_id);
      if (!canManage(t.level)) throw new UserFacingError("You need to be an admin of the client account you copy to.");
      const copy = await ctx.as((tx) => copyWebsiteToAccount(tx, a.scope, website_id, target_sub_account_id));
      return { ...copy, subAccountId: target_sub_account_id, url: websiteUrl(target_sub_account_id, copy.id) };
    },
  );

  // ── Funnel step quick actions (the step cards and the step panel on a funnel's Steps tab) ──

  async function admin(subAccountId?: string) {
    const a = await account(subAccountId);
    if (!canManage(a.level)) throw new UserFacingError("Only admins can change funnels.");
    return a;
  }

  tool(
    "rename_funnel",
    "Rename a funnel (admins), as Rename on the Funnels list or the funnel's page. The name must be unique in the client account (ignoring case); a linked webinar without its own event title follows. Pages, forms and automations keep their names.",
    { ...subArg, funnel_id: z.uuid(), name: z.string().trim().min(1).max(80) },
    async ({ sub_account_id, funnel_id, name }) => {
      const a = await admin(sub_account_id);
      return { id: funnel_id, ...(await ctx.as((tx) => renameFunnel(tx, a.scope.subAccountId, funnel_id, name))) };
    },
  );

  tool(
    "delete_funnels",
    "Delete several funnels at once (admins), as the Funnels list's bulk Delete: the funnels and their step pages, live ones too (a page that is also a step of a funnel not deleted is kept). " +
      "keep_pages true deletes only the funnels; their pages stay in All pages. Forms, automations, pipelines and webinars stay. To also delete what a funnel's template made, use delete_funnel with delete_parts, one at a time. Ask the user first.",
    { ...subArg, funnel_ids: z.array(z.uuid()).min(1).max(500), keep_pages: z.boolean().default(false) },
    async ({ sub_account_id, funnel_ids, keep_pages }) => {
      const a = await admin(sub_account_id);
      const r = await ctx.as((tx) => deleteFunnels(tx, a.scope.subAccountId, funnel_ids, { keepPages: keep_pages }));
      purgeAccountPages(a.scope.subAccountId);
      return { deleted: r.funnels, pages_deleted: r.pagesDeleted, kept_pages: r.keptPages };
    },
    { destructive: true },
  );

  tool(
    "get_funnel_step",
    "One funnel step as the step panel shows it: name, type, status (draft, published, unpublished changes), its live address (on the connected domain when there is one), preview and edit links, 30-day views, unique visitors, opt-ins, sales and revenue, search and share details, whether it has its own head / body code, the forms on the page and the next step they send people to, and its A/B test. Step ids come from list_funnel_steps.",
    { ...subArg, funnel_id: z.uuid(), step_id: z.uuid() },
    async ({ sub_account_id, funnel_id, step_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const f = await getFunnel(tx, sub, funnel_id);
        if (!f) throw new UserFacingError("No funnel with that id.");
        const i = f.steps.findIndex((s) => s.id === step_id);
        if (i < 0) throw new UserFacingError("That step isn't in this funnel (list_funnel_steps).");
        const s = f.steps[i]!;
        const [details, stats, domains] = [await funnelStepDetails(tx, sub, funnel_id), await funnelStats(tx, sub, funnel_id, 30), await listDomains(tx, sub).catch(() => [])];
        const d = details.find((x) => x.stepId === step_id)!;
        const st = stats.steps.find((x) => x.stepId === step_id);
        const domain = primarySiteDomain(domains, f.steps.map((x) => x.pageId), f.domainId);
        const appUrl = s.slug ? `${ctx.origin}/p/${sub}/${s.slug}` : null;
        return {
          id: s.id,
          position: i + 1,
          name: s.name,
          kind: s.kind,
          pageType: s.kind === "page" ? funnelStepPageType(s.key) : null,
          pageId: s.pageId,
          slug: s.slug,
          status: s.kind !== "page" ? null : !s.publishedAt ? "draft" : d.changed ? "unpublished_changes" : "published",
          liveUrl: s.slug ? pageLiveUrl(domain, { origin: ctx.origin, subAccountId: sub, pageId: s.pageId, slug: s.slug }) : (s.url ?? null),
          appUrl,
          previewUrl: s.pageId ? `${ctx.origin}/preview/${sub}/${s.pageId}` : null,
          editUrl: s.pageId ? `${ctx.origin}/s/${sub}/pages/${s.pageId}` : null,
          stats30d: st ? { views: st.views, uniques: st.uniques, optIns: st.optIns, sales: st.sales, revenue: Object.fromEntries(Object.entries(st.revenue ?? {}).map(([c, v]) => [c, v / 100])) } : null,
          seo: d.pageId ? d.seo : null,
          hasHeadCode: !!d.headCode,
          hasBodyCode: !!d.bodyCode,
          forms: d.forms,
          nextStep: d.next,
          abTest: d.ab,
          updatedAt: iso(d.updatedAt),
        };
      });
    },
    { readOnly: true },
  );

  tool(
    "update_funnel_step_settings",
    "A funnel step's quick settings in one save (admins), like the step's settings drawer: name, web address (slug; the old address keeps working with a 308 redirect and the funnel's forms follow), search title and description, social share image (https://), hide from search engines, and the page's own head / body code (needs the custom code permission). Omitted fields keep their value. Search, share and code go live when the page is published (publish_page). Returns what changed.",
    {
      ...subArg,
      funnel_id: z.uuid(),
      step_id: z.uuid(),
      name: z.string().min(1).max(80).optional(),
      slug: z.string().min(1).max(64).optional().describe("New web address: lowercase letters, numbers and dashes"),
      seo_title: z.string().max(200).optional(),
      seo_description: z.string().max(500).optional(),
      share_image: z.string().max(2000).nullable().optional().describe("https:// image for link previews; null or \"\" clears it"),
      noindex: z.boolean().optional(),
      head_code: z.string().optional(),
      body_code: z.string().optional(),
    },
    async ({ sub_account_id, funnel_id, step_id, name, slug, seo_title, seo_description, share_image, noindex, head_code, body_code }) => {
      const a = await admin(sub_account_id);
      const r = await ctx.as((tx) =>
        saveFunnelStepSettings(tx, a.scope.subAccountId, funnel_id, step_id, { name, slug, seoTitle: seo_title, seoDescription: seo_description, seoImage: share_image, noindex, headCode: head_code, bodyCode: body_code }),
      );
      // The old address redirects now, not when the edge-cached copy runs out.
      if (r.changed.includes("address")) purgeAccountPages(a.scope.subAccountId);
      return { changed: r.changed, ...(r.previousSlug ? { previousSlug: r.previousSlug, note: `The old address /${r.previousSlug} now redirects (308) to /${slug}.` } : {}) };
    },
  );

  tool(
    "move_funnel_step_to_funnel",
    "Move a step to another funnel of the account (admins): it leaves this funnel and goes to the end of the other one (or position, 1 = first), with its page, address and stats. Both funnels' forms are re-pointed to their next steps. Template funnels keep at least one step.",
    { ...subArg, funnel_id: z.uuid().describe("The funnel the step is in now"), step_id: z.uuid(), to_funnel_id: z.uuid(), position: z.number().int().min(1).optional() },
    async ({ sub_account_id, funnel_id, step_id, to_funnel_id, position }) => {
      const a = await admin(sub_account_id);
      const r = await ctx.as((tx) => moveFunnelStepToFunnel(tx, a.scope.subAccountId, funnel_id, step_id, to_funnel_id, { position: position ? position - 1 : undefined }));
      return { stepId: r!.stepId, funnelId: r!.funnelId, funnelName: r!.funnelName, position: r!.position + 1 };
    },
  );

  tool(
    "copy_funnel_step_to_funnel",
    "Copy a step to another funnel of the account (admins), as the step menu's Copy to another funnel (GHL's Clone): the copy becomes the other funnel's last step with the same name; a page step gets a new draft page with the same content at its own address, a link or checkout step the same link. The original stays as it is. The other funnel's forms are re-pointed.",
    { ...subArg, funnel_id: z.uuid().describe("The funnel the step is in"), step_id: z.uuid(), to_funnel_id: z.uuid() },
    async ({ sub_account_id, funnel_id, step_id, to_funnel_id }) => {
      if (funnel_id === to_funnel_id) throw new UserFacingError("Pick another funnel, or use duplicate_funnel_step to copy it within this one.");
      const a = await admin(sub_account_id);
      const r = await ctx.as((tx) => duplicateFunnelStep(tx, a.scope, funnel_id, step_id, { toFunnelId: to_funnel_id }));
      return { stepId: r!.id, pageId: r!.pageId, funnelId: r!.funnelId, funnelName: r!.funnelName };
    },
  );

  tool(
    "delete_funnel_step",
    "Remove a step from a funnel AND delete its page (admins), like the step menu's \"Delete the page too\": the page's address stops working. To keep the page, use remove_funnel_step instead. If forms or automations still point at the page, nothing happens and they are listed: ask the user, then call again with force: true. Only when the user asks.",
    { ...subArg, funnel_id: z.uuid(), step_id: z.uuid(), force: z.boolean().default(false) },
    async ({ sub_account_id, funnel_id, step_id, force }) => {
      const a = await admin(sub_account_id);
      const sub = a.scope.subAccountId;
      const out = await ctx.as(async (tx) => {
        const r = await removeFunnelStep(tx, sub, funnel_id, step_id, { force });
        if (r?.pageKept) await deletePage(tx, sub, r.pageKept);
        return { removed: r?.removed ?? step_id, pageDeleted: !!r?.pageKept };
      });
      if (out.pageDeleted) purgeAccountPages(sub);
      return out;
    },
    { destructive: true },
  );

  // Website pages' quick actions (the Pages tab of a website, docs/FUNNELS.md "Websites").
  tool(
    "create_page_in_website",
    "Add a new blank page (brand kit colour and font, a draft) to a website, optionally in one of its page folders and in its menu (in_menu, default true; under the menu item menu_parent_id from get_website for a sub-item, e.g. \"1:1 Coaching\" under \"Programs\"). Fill it with the page tools, then publish_website or publish_page.",
    { ...subArg, website_id: z.uuid(), title: z.string().min(1).max(120), slug: z.string().max(64).optional().describe("Web address; made from the title when left out"), folder_id: z.uuid().nullable().optional(), in_menu: z.boolean().default(true), menu_parent_id: z.string().max(40).optional() },
    async ({ sub_account_id, website_id, title, slug, folder_id, in_menu, menu_parent_id }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const page = await ctx.as((tx) => createWebsitePage(tx, a.scope, website_id, { title, slug, folderId: folder_id ?? null, inMenu: in_menu, menuParentId: menu_parent_id ?? null }));
      return { id: page.id, slug: page.slug, editUrl: `${ctx.origin}/s/${sub}/pages/${page.id}`, websiteUrl: websiteUrl(sub, website_id) };
    },
  );

  tool(
    "update_page_settings",
    "A page's quick settings in one save, like the gear on a website's page rows: title, slug (the old address keeps working with a 308 redirect; a funnel step's address is changed with update_funnel_step_settings instead), seo_title, seo_description, seo_image (https, null removes), noindex, and the page's own head_code / body_code (needs the custom code permission). Only what you pass changes; search, share and code go live when the page is published.",
    {
      ...subArg,
      page_id: z.uuid(),
      title: z.string().min(1).max(120).optional(),
      slug: z.string().min(1).max(64).optional(),
      seo_title: z.string().max(200).optional(),
      seo_description: z.string().max(500).optional(),
      seo_image: z.string().max(2000).nullable().optional(),
      noindex: z.boolean().optional(),
      head_code: z.string().optional(),
      body_code: z.string().optional(),
    },
    async ({ sub_account_id, page_id, title, slug, seo_title, seo_description, seo_image, noindex, head_code, body_code }) => {
      const a = await account(sub_account_id);
      const sub = a.scope.subAccountId;
      const r = await ctx.as((tx) =>
        savePageQuickSettings(tx, sub, page_id, { title, slug, seoTitle: seo_title, seoDescription: seo_description, seoImage: seo_image, noindex, headCode: head_code, bodyCode: body_code }),
      );
      if (r.changed.includes("address") || r.changed.includes("name")) purgeAccountPages(sub);
      return { changed: r.changed, oldAddressRedirects: r.previousSlug ? `/${r.previousSlug}` : null };
    },
  );

  tool(
    "get_website_stats",
    "A website's views and unique visitors over the last days (or `range`, or `from` and `to`; default 30, the account's time zone): totals, per day and per page.",
    { ...subArg, website_id: z.uuid(), days: z.number().int().min(1).max(365).default(30), ...rangeArgs },
    async ({ sub_account_id, website_id, days, range, from, to }) => {
      const a = await account(sub_account_id);
      return ctx.as((tx) => websiteStats(tx, a.scope.subAccountId, website_id, argDates(a, { range, from, to, days })));
    },
    { readOnly: true },
  );

}
