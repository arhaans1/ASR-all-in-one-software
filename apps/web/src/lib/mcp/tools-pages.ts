import "server-only";
import { purgeAccountPages } from "@/lib/public-cache";
import {
  dateRangeQuery,
  pagePopups,
  popupHref,
  getPageVersion,
  comparePageVersions,
  listPageVersions,
  restorePageVersion,
  addPopupForm,
  duplicateFunnel,
  funnelSales,
  funnelStats,
  optInRate,
  addFunnelStep,
  duplicateFunnelStep,
  aiPageSchema,
  canManage,
  createHtmlPage,
  createPage,
  FUNNEL_KINDS,
  FUNNEL_PAGE_TYPE_KEYS,
  FUNNEL_PAGE_TYPES,
  funnelStepPageType,
  FUNNEL_TEMPLATES,
  funnelSettingsPatchSchema,
  getAccountBrandKit,
  getBrandKit,
  saveBrandKit,
  setSubAccountLogo,
  getFunnel,
  getForm,
  getPage,
  pagePreviewPath,
  pagePreviewToken,
  PREVIEW_LINK_DEFAULT_HOURS,
  PREVIEW_LINK_MAX_HOURS,
  cleanPopupImage,
  copyFunnelToAccount,
  copySectionToPage,
  instantiateFunnelTemplate,
  listDomains,
  listFunnelsOverview,
  folderNames,
  FUNNEL_LIST_SORTS,
  listPages,
  MAX_PAGE_HTML,
  moveFunnelStep,
  removeFunnelStep,
  renameFunnelStep,
  setFunnelStepPath,
  setFunnelStepUrl,
  replaceFunnelStepPage,
  publishFunnelStepPage,
  publishFunnel,
  funnelGatewayWarning,
  publishPage,
  updateFunnelSettings,
  setFunnelDomain,
  renameFunnel,
  primarySiteDomain,
  resetFunnelAutomations,
  AutomationChangesNeedConfirm,
  setFunnelChecklistItem,
  unpublishFunnel,
  syncPageFunnels,
  saveHtmlPage,
  savePageContent,
  setPageSeo,
  setPageFonts,
  siteDomains,
  getFunnelLook,
  setFunnelLook,
  storedThemeSchema,
  sectionSchema,
  SECTION_LABELS,
  unpublishPage,
  UserFacingError,
  withIds,
  listGlobalNodes,
  listGlobalSections,
  createGlobalSection,
  renameGlobalSection,
  deleteGlobalSection,
  funnelStepReferences,
  buttonEventsSchema,
  SECTION_TONES,
  type PageContent,
  type StoredSection,
} from "@asr/core";
import { emailLogoPreview } from "@asr/core/email-footer";
import { argDates, rangeArgs } from "./date-args";
import { requireModuleAccess } from "./access";
import { treeOutline } from "./tools-page-tree";
import { z } from "zod";
import { subArg, type McpCtx, type ToolFn } from "./context";
import type { UserTx } from "@asr/db";

/** The AI page shape, plus the optional heading / body fonts (docs/FUNNELS.md "Page fonts"). */
const pageBody = aiPageSchema.omit({ title: true }).extend({ theme: storedThemeSchema });

/** Pages & funnels: build pages from typed sections, then publish. */
export function pageTools(tool: ToolFn, ctx: McpCtx) {
  const urls = (sub: string) => ({ editor: (id: string) => `${ctx.origin}/s/${sub}/pages/${id}`, live: (slug: string) => `${ctx.origin}/p/${sub}/${slug}` });
  /** The page's addresses on the account's connected site domains that are live (never a portal domain's; the domain's home page at /). */
  const domainUrls = async (tx: Parameters<Parameters<McpCtx["as"]>[0]>[0], sub: string, pageId: string, slug: string) =>
    siteDomains(await listDomains(tx, sub)).filter((d) => d.status === "active").map((d) => `https://${d.hostname}/${d.homePageId === pageId ? "" : slug}`);

  tool(
    "get_brand_kit",
    "The business's name, brand kit (colours with the main one first, page font, tagline, tone of voice, its own privacy policy and terms links (privacyUrl, termsUrl: shown in the student portal), logo and optional dark-mode logo for emails, and emailLogo: the logo pictures emails show in light mode, Gmail's dark mode and mail apps that follow dark mode) and known facts (custom values). Call before writing pages or messages, and write in its tone of voice.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      const kit = await ctx.as((tx) => getBrandKit(tx, a.scope.subAccountId));
      return {
        businessName: kit.businessName,
        brandColor: kit.primaryColor,
        colors: kit.colors ?? [],
        font: kit.font ?? "sans",
        tagline: kit.tagline ?? null,
        voice: kit.voice ?? null,
        logoUrl: kit.logoUrl ?? null,
        logoUrlDark: kit.logoUrlDark ?? null,
        emailLogo: emailLogoPreview(kit.logoUrl, kit.logoUrlDark ?? null, ctx.origin),
        privacyUrl: kit.privacyUrl ?? null,
        termsUrl: kit.termsUrl ?? null,
        facts: kit.facts,
      };
    },
    { readOnly: true },
  );

  tool(
    "update_brand_kit",
    "Change the client account's brand kit (Settings → Brand kit). Only the fields given change. colors: up to 8 '#rrggbb', the main colour first (replaces the list). privacy_url / terms_url: the business's own https links, shown at the bottom of its student portal and sign-in page (null removes). business_name: the public name on the student portal's sign-in page and tab, also used by the AI writers (null: the account's name). Needs permission to change the account's settings.",
    {
      ...subArg,
      colors: z.array(z.string()).max(8).optional(),
      font: z.enum(["sans", "serif"]).optional(),
      tagline: z.string().max(200).nullable().optional(),
      voice: z.string().max(1000).nullable().optional(),
      privacy_url: z.string().max(500).nullable().optional(),
      terms_url: z.string().max(500).nullable().optional(),
      business_name: z.string().max(120).nullable().optional(),
    },
    async ({ sub_account_id, colors, font, tagline, voice, privacy_url, terms_url, business_name }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        const cur = await getAccountBrandKit(tx, a.scope.subAccountId);
        await saveBrandKit(tx, a.scope, {
          colors: colors ?? cur.colors,
          font: font ?? cur.font,
          tagline: tagline === undefined ? cur.tagline : tagline,
          voice: voice === undefined ? cur.voice : voice,
          ...(privacy_url !== undefined ? { privacyUrl: privacy_url } : {}),
          ...(terms_url !== undefined ? { termsUrl: terms_url } : {}),
          ...(business_name !== undefined ? { businessName: business_name } : {}),
        });
        const kit = await getAccountBrandKit(tx, a.scope.subAccountId);
        return { colors: kit.colors, font: kit.font, tagline: kit.tagline, voice: kit.voice, privacyUrl: kit.privacyUrl, termsUrl: kit.termsUrl, businessName: kit.businessName, settingsUrl: `${ctx.origin}/s/${a.scope.subAccountId}/profile` };
      });
    },
  );

  tool(
    "set_email_logo",
    "Set or remove the client account's logo on its emails (variant light, the default; the account's Settings page) or its optional dark-mode logo (variant dark: a version with light text that mail apps in dark mode show on the dark background; without one, emails show the normal logo on a white panel). url: an https image link (upload_media gives one), or null to remove. Needs permission to change the account's settings.",
    { ...subArg, variant: z.enum(["light", "dark"]).default("light"), url: z.url({ protocol: /^https$/ }).max(1000).nullable() },
    async ({ sub_account_id, variant, url }) => {
      const a = await ctx.account(sub_account_id);
      return ctx.as(async (tx) => {
        await setSubAccountLogo(tx, a.scope, url, variant);
        const kit = await getAccountBrandKit(tx, a.scope.subAccountId);
        return { logoUrl: kit.logoUrl, logoUrlDark: kit.logoUrlDark, emailLogo: emailLogoPreview(kit.logoUrl, kit.logoUrlDark, ctx.origin), settingsUrl: `${ctx.origin}/s/${a.scope.subAccountId}/profile` };
      });
    },
  );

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
      kind: p.isHtml ? "html" : "sections",
      status: p.publishedAt ? (p.hasUnpublishedChanges ? "live, with unpublished edits" : "live") : "draft",
      editorUrl: u.editor(p.id),
      liveUrl: p.publishedAt ? u.live(p.slug) : null,
    }));
  }, { readOnly: true });

  tool("get_page", "A page's full content: theme, SEO and sections (each with an id; hideUntilVideoUnlocks: true on one shown only once the page's locked video unlocks). popup (the main pop-up, opened by \"#popup\") and popups (every pop-up with its href) are also at the top level.", { ...subArg, page_id: z.uuid() }, async ({ sub_account_id, page_id }) => {
    const a = await ctx.account(sub_account_id);
    const page = await ctx.as((tx) => getPage(tx, a.scope.subAccountId, page_id));
    if (!page) throw new UserFacingError("No page with that id.");
    if (page.content.html !== undefined) return { id: page.id, title: page.title, slug: page.slug, kind: "html", html: page.content.html, editorUrl: urls(a.scope.subAccountId).editor(page.id) };
    // contentIssues: parts of the stored content that couldn't be read and are left out (the next save drops them).
    // popup / popups also at the top level: the main pop-up ("#popup", the old single one) and every pop-up with its href.
    const popups = pagePopups(page.content).map((p) => ({ ...p, href: popupHref(p.id) }));
    return { id: page.id, title: page.title, slug: page.slug, kind: "sections", popup: page.content.popup ?? null, popups, content: page.content, ...(page.contentIssues.length ? { contentIssues: page.contentIssues } : {}), editorUrl: urls(a.scope.subAccountId).editor(page.id) };
  }, { readOnly: true });

  tool("create_page", "Create a draft page from sections. Returns its id and a link for the user to review and publish.", { ...subArg, title: z.string().min(1).max(120).describe("Internal page name"), page: pageBody }, async ({ sub_account_id, title, page }) => {
    const a = await ctx.account(sub_account_id);
    const content: PageContent = { theme: page.theme, seo: page.seo, sections: withIds(page.sections) };
    const created = await ctx.as((tx) => createPage(tx, a.scope, { title, content }));
    return { id: created.id, slug: created.slug, editorUrl: urls(a.scope.subAccountId).editor(created.id), sectionIds: content.sections.map((s) => s.id) };
  });

  tool(
    "set_page_popup",
    'Set a section page\'s pop-up form: buttons linking to "#popup" open it (a dialog on computers, a sheet on phones). The header above the form follows the GHL sales page layout: heading (the program\'s title), the bundle or collage image, the kicker line ("Take your next step" by default), then "Get <heading> for ₹<price>" (or your offer line), then the form in its own theme. Fields you leave out keep their value; null clears one (empty ones fall back to the form\'s popup_header). form_id null removes the pop-up; new_form true creates the usual opt-in form (name, email, phone) for it instead, like "Add a pop-up form" in the editor. auto_open makes it open by itself (after auto_delay_seconds, after scrolling auto_scroll_percent of the page, or on exit intent on computers), auto_repeat how often (once per visit by default); never again for someone who sent the form.',
    {
      ...subArg,
      page_id: z.uuid(),
      form_id: z.uuid().nullable().optional().describe("The form to open (create_form); null removes the pop-up"),
      new_form: z.boolean().optional().describe("true: create the usual opt-in form (name, email, phone) as the pop-up, instead of form_id"),
      heading: z.string().max(200).nullable().optional().describe("The program's title"),
      subheading: z.string().max(500).nullable().optional().describe("Optional small text under the offer line; usually left empty"),
      image_url: z.string().max(1000).nullable().optional().describe("https link to the mega bundle or collage (transparent PNG); it shrinks so the pop-up fits a phone screen"),
      kicker: z.string().max(120).nullable().optional().describe('Line above the offer; "Take your next step" when empty'),
      price: z.string().max(40).nullable().optional().describe('e.g. "1999" (shown as ₹1,999)'),
      offer: z.string().max(160).nullable().optional().describe('Instead of "Get <heading> for ₹<price>"'),
      auto_open: z.enum(["off", "delay", "scroll", "exit"]).optional().describe("Open by itself: off (only from buttons), delay, scroll or exit (exit intent, computers only)"),
      auto_delay_seconds: z.number().int().min(1).max(300).optional().describe("For delay: seconds on the page (default 10)"),
      auto_scroll_percent: z.number().int().min(10).max(100).optional().describe("For scroll: how far down the page, in % (default 50)"),
      auto_repeat: z.enum(["visit", "week", "always"]).optional().describe("How often it opens by itself: once per visit (default), once a week, or every page view"),
    },
    async ({ sub_account_id, page_id, form_id, new_form, heading, subheading, image_url, kicker, price, offer, auto_open, auto_delay_seconds, auto_scroll_percent, auto_repeat }) => {
      const a = await ctx.account(sub_account_id);
      if (image_url && !cleanPopupImage(image_url)) throw new UserFacingError("image_url must be an https:// link to an image.");
      const popup = await ctx.as(async (tx) => {
        let current = await getPage(tx, a.scope.subAccountId, page_id);
        if (!current) throw new UserFacingError("No page with that id.");
        if (current.content.html !== undefined) throw new UserFacingError('This is an HTML page: give its buttons data-asr-popup="<form id>" with data-asr-popup-title, -image, -kicker and -price instead.');
        let created: string | null = null;
        if (new_form) {
          if (form_id) throw new UserFacingError("Give form_id or new_form, not both.");
          created = await addPopupForm(tx, a.scope, page_id);
          current = (await getPage(tx, a.scope.subAccountId, page_id)) ?? current;
        }
        const formId = created ?? (form_id === undefined ? (current.content.popup?.formId ?? null) : form_id);
        if (formId && !created && !(await getForm(tx, a.scope.subAccountId, formId))) throw new UserFacingError("No form with that id in this account.");
        const keep = <T,>(given: T | null | undefined, old: T | null | undefined) => (given === undefined ? (old ?? null) : given || null);
        const was = current.content.popup;
        const next = formId
          ? {
              formId,
              heading: keep(heading, was?.heading),
              subheading: keep(subheading, was?.subheading),
              image: keep(image_url, was?.image),
              kicker: keep(kicker, was?.kicker),
              price: keep(price, was?.price),
              offer: keep(offer, was?.offer),
              ...((auto_open ?? was?.autoOpen) ? { autoOpen: auto_open ?? was?.autoOpen } : {}),
              ...((auto_delay_seconds ?? was?.autoDelay) ? { autoDelay: auto_delay_seconds ?? was?.autoDelay } : {}),
              ...((auto_scroll_percent ?? was?.autoScroll) ? { autoScroll: auto_scroll_percent ?? was?.autoScroll } : {}),
              ...((auto_repeat ?? was?.autoRepeat) ? { autoRepeat: auto_repeat ?? was?.autoRepeat } : {}),
            }
          : null;
        // The page's own tracking code is left alone (savePageContent keeps it when it isn't sent).
        const { headCode: _head, bodyCode: _body, ...content } = current.content;
        await savePageContent(tx, a.scope.subAccountId, page_id, { ...content, popup: next });
        return next;
      });
      return { ok: true, popup, editorUrl: urls(a.scope.subAccountId).editor(page_id) };
    },
  );

  tool(
    "list_global_sections",
    "The account's global sections (docs/FUNNELS.md \"Global sections\"): parts saved once and used on several pages, such as a header menu or footer, with how many pages use each. Ready-made sections (with `section`) go in with update_section's global_section_id; the page builder's own parts (sections, rows, columns, elements; with `outline`, made with make_node_global) with insert_node's global_id. On pages their copies carry a globalId.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      const [blocks, parts] = await ctx.as(async (tx) => [await listGlobalSections(tx, a.scope.subAccountId), await listGlobalNodes(tx, a.scope.subAccountId)] as const);
      return [
        ...blocks.map((g) => ({ id: g.id, name: g.name, type: g.type, pageCount: g.pageCount, section: g.section })),
        ...parts.map((g) => ({ id: g.id, name: g.name, type: g.type, label: g.label, pageCount: g.pageCount, outline: treeOutline([g.node]) })),
      ];
    },
  );

  tool("update_page", "Replace a page's whole draft (theme, SEO and all sections). Prefer update_section for small changes. Sections given here are the page's own: links to global sections are dropped (use update_section to keep them).", { ...subArg, page_id: z.uuid(), page: pageBody }, async ({ sub_account_id, page_id, page }) => {
    const a = await ctx.account(sub_account_id);
    await ctx.as(async (tx) => {
      const current = await getPage(tx, a.scope.subAccountId, page_id);
      if (current?.content.html !== undefined) throw new UserFacingError("This is an HTML page: use update_website_page.");
      // The share image and "hide from search engines" (set_page_seo) are kept.
      // Fonts left out of the theme are kept (set_page_fonts or "" clears them).
      const fonts = { headingFont: current?.content.theme.headingFont, bodyFont: current?.content.theme.bodyFont };
      const theme = { ...Object.fromEntries(Object.entries(fonts).filter(([, v]) => v)), ...page.theme };
      for (const k of ["headingFont", "bodyFont"] as const) if (!theme[k]) delete theme[k];
      await savePageContent(tx, a.scope.subAccountId, page_id, { theme, seo: { ...current?.content.seo, ...page.seo }, sections: withIds(page.sections), popup: current?.content.popup ?? null });
    });
    return { ok: true, editorUrl: urls(a.scope.subAccountId).editor(page_id) };
  });

  tool(
    "set_page_seo",
    "Change a page's search and share details (any page, including website pages): title and description for Google, a share image (https link, 1200x630 works best, shown on WhatsApp / Facebook / LinkedIn), and noindex (hide from search engines and the domain's sitemap). Omitted fields are kept. Publish the page to make it live.",
    {
      ...subArg,
      page_id: z.uuid(),
      title: z.string().max(200).optional(),
      description: z.string().max(500).optional(),
      image_url: z.string().max(1000).nullable().optional().describe("Share image; null or empty removes it"),
      noindex: z.boolean().optional(),
    },
    async ({ sub_account_id, page_id, title, description, image_url, noindex }) => {
      const a = await ctx.account(sub_account_id);
      const seo = await ctx.as((tx) => setPageSeo(tx, a.scope.subAccountId, page_id, { title, description, image: image_url, noindex }));
      return { ok: true, seo, editorUrl: urls(a.scope.subAccountId).editor(page_id) };
    },
  );

  tool(
    "set_page_fonts",
    'Set a section page\'s fonts (GHL\'s typography): heading_font for headings, body_font for text, buttons and forms that match the page. Any Google font name (e.g. Poppins, DM Sans, Playfair Display, Montserrat), loaded on the page automatically; null or "" goes back to the page\'s Modern / Classic font. Omitted fields are kept. Publish the page to make it live. Not for website (HTML) pages.',
    {
      ...subArg,
      page_id: z.uuid(),
      heading_font: z.string().max(40).nullable().optional(),
      body_font: z.string().max(40).nullable().optional(),
    },
    async ({ sub_account_id, page_id, heading_font, body_font }) => {
      const a = await ctx.account(sub_account_id);
      const theme = await ctx.as((tx) => setPageFonts(tx, a.scope.subAccountId, page_id, { headingFont: heading_font, bodyFont: body_font }));
      return { ok: true, headingFont: theme.headingFont ?? null, bodyFont: theme.bodyFont ?? null, editorUrl: urls(a.scope.subAccountId).editor(page_id) };
    },
  );

  tool(
    "update_section",
    "Replace one section of a page's draft, insert a new one, or change only a section's settings. Use get_page to find section ids. A section with a globalId is a global section (list_global_sections): replacing it changes it on every page that uses it (their drafts now, live pages when this page is published). To insert a global section, pass global_section_id instead of section. Settings (with or without a new section): tone = the section's own background (soft = light brand tint, brand, dark, light = white; null = the page's), hide_on = leave it out on phones (\"mobile\") or on computers (\"desktop\") (null = show on both), events = Meta events its buttons fire on click, keyed by the button's path (e.g. { \"button\": \"Lead\" } or { \"primaryButton\": { \"name\": \"AddToCart\", \"value\": 1999, \"currency\": \"INR\" } }; null removes them). Settings left out are kept when a section is replaced. The video and vsl_watch (locked video) sections take a border and glow: border: true, glow: true, borderColor (\"brand\" or left out follows the page's brand colour; or \"#f97316\"), borderWidth (1 to 12 px, default 2). The vsl_watch section's unlockButtonHtml is your own Book button inside the player (HTML and CSS, {href} for the booking link; empty uses the default button). hide_until_video_unlocks = keep this section off the live page until the page's locked video (vsl_watch) unlocks for the visitor, then show it in place without a reload (false = always shown; get_page shows it as hideUntilVideoUnlocks).",
    {
      ...subArg,
      page_id: z.uuid(),
      section_id: z.string().optional().describe("Section to replace or change; omit to insert"),
      position: z.number().int().min(0).optional().describe("Where to insert (0 = top); default is the end"),
      section: sectionSchema.optional().describe("The section (required to insert, unless global_section_id is given; leave out to change only its settings)"),
      global_section_id: z.uuid().optional().describe("Insert this global section (from list_global_sections) instead of a new section"),
      tone: z.enum(SECTION_TONES).nullable().optional(),
      hide_on: z.enum(["mobile", "desktop"]).nullable().optional(),
      events: z.record(z.string(), z.unknown()).nullable().optional(),
      hide_until_video_unlocks: z.boolean().optional().describe("true: hidden until the page's locked video unlocks for the visitor (the server leaves it out until then)"),
    },
    async ({ sub_account_id, page_id, section_id, position, section: given, global_section_id, tone, hide_on, events, hide_until_video_unlocks }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const settingsGiven = tone !== undefined || hide_on !== undefined || events !== undefined || hide_until_video_unlocks !== undefined;
      /** Applies the settings that were passed: a value sets it, null clears it, left out keeps it. */
      const withSettings = (s: StoredSection): StoredSection => {
        const out: StoredSection = { ...s };
        if (tone !== undefined) {
          if (tone) out.tone = tone;
          else delete out.tone;
        }
        if (hide_on !== undefined) {
          if (hide_on) out.hideOn = hide_on;
          else delete out.hideOn;
        }
        if (events !== undefined) {
          const clean = events ? buttonEventsSchema.parse(events) : undefined;
          if (events && !clean) throw new UserFacingError("None of those button events is valid: use { \"<button path>\": \"EventName\" } or { name, value, currency }.");
          if (clean) out.events = clean;
          else delete out.events;
        }
        if (hide_until_video_unlocks !== undefined) {
          if (hide_until_video_unlocks && out.type === "vsl_watch") throw new UserFacingError("The locked video itself can't be hidden until it unlocks.");
          if (hide_until_video_unlocks) out.hideUntilVideoUnlocks = true;
          else delete out.hideUntilVideoUnlocks;
        }
        return out;
      };
      return ctx.as(async (tx) => {
        const page = await getPage(tx, sub, page_id);
        if (!page) throw new UserFacingError("No page with that id.");
        if (page.content.html !== undefined) throw new UserFacingError("This is an HTML page: use update_website_page.");
        const sections = [...page.content.sections];
        let id = section_id;
        if (global_section_id) {
          if (section_id) throw new UserFacingError("global_section_id inserts a section: leave section_id out.");
          const g = (await listGlobalSections(tx, sub)).find((x) => x.id === global_section_id);
          if (!g) throw new UserFacingError("No global section with that id (see list_global_sections).");
          const [added] = withIds([g.section]);
          id = added!.id;
          sections.splice(position ?? sections.length, 0, withSettings({ ...added!, globalId: g.id }));
        } else if (section_id) {
          const i = sections.findIndex((s) => s.id === section_id);
          if (i < 0) throw new UserFacingError("No section with that id on this page.");
          const old = sections[i]!;
          if (!given && !settingsGiven) throw new UserFacingError("Give the new section, or the settings to change (tone, hide_on, events, hide_until_video_unlocks).");
          // A replaced section keeps its global link, background, device setting and button events unless they're passed.
          const kept = { ...(old.globalId ? { globalId: old.globalId } : {}), ...(old.hideOn ? { hideOn: old.hideOn } : {}), ...(old.tone ? { tone: old.tone } : {}), ...(old.events ? { events: old.events } : {}), ...(old.hideUntilVideoUnlocks ? { hideUntilVideoUnlocks: true } : {}) };
          sections[i] = withSettings(given ? ({ ...given, id: section_id, ...kept } as StoredSection) : old);
        } else if (!given) {
          throw new UserFacingError("Give the section, or a global_section_id to insert.");
        } else {
          const [added] = withIds([given]);
          id = added!.id;
          sections.splice(position ?? sections.length, 0, withSettings(added!));
        }
        await savePageContent(tx, sub, page_id, { ...page.content, sections });
        return { ok: true, sectionId: id, editorUrl: urls(sub).editor(page_id) };
      });
    },
  );

  tool(
    "make_section_global",
    "Make one of a page's saved sections a global section under a name (like Make global in the page editor), so it can be added to other pages (update_section global_section_id) and changed in one place. The page's section is linked to it from now on.",
    { ...subArg, page_id: z.uuid(), section_id: z.string().min(1).max(64), name: z.string().trim().min(1).max(80) },
    async ({ sub_account_id, page_id, section_id, name }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      const id = await ctx.as((tx) => createGlobalSection(tx, a.scope, page_id, section_id, name));
      return { ok: true, globalSectionId: id };
    },
  );

  tool(
    "rename_global_section",
    "Rename a global section (list_global_sections).",
    { ...subArg, global_section_id: z.uuid(), name: z.string().trim().min(1).max(80) },
    async ({ sub_account_id, global_section_id, name }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      await ctx.as((tx) => renameGlobalSection(tx, a.scope.subAccountId, global_section_id, name));
      return { ok: true };
    },
  );

  tool(
    "delete_global_section",
    "Delete a global section. Every page using it keeps its copy (draft and live) as its own section; later changes no longer spread. Only when the user asks.",
    { ...subArg, global_section_id: z.uuid() },
    async ({ sub_account_id, global_section_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      const pagesKept = await ctx.as((tx) => deleteGlobalSection(tx, a.scope.subAccountId, global_section_id));
      return { ok: true, pagesKeepingTheirCopy: pagesKept };
    },
    { destructive: true },
  );

  tool(
    "copy_section",
    "Copy one section of a page into another page of the same account (both section pages, not HTML ones). The copy gets a new id and goes into the target page's draft, at the end or at position (0 = top); publish the target to make it live. Use get_page to find section ids.",
    {
      ...subArg,
      from_page_id: z.uuid(),
      section_id: z.string().min(1).max(64),
      to_page_id: z.uuid().describe("The page to copy into; the same page makes a copy on it"),
      position: z.number().int().min(0).optional().describe("Where to insert (0 = top); default is the end"),
    },
    async ({ sub_account_id, from_page_id, section_id, to_page_id, position }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      requireModuleAccess(a, "funnels");
      const copied = await ctx.as((tx) => copySectionToPage(tx, sub, { fromPageId: from_page_id, sectionId: section_id, toPageId: to_page_id, position }));
      return { ok: true, ...copied, editorUrl: urls(sub).editor(to_page_id) };
    },
  );

  const htmlArg = z.string().min(1).max(MAX_PAGE_HTML).describe(
    "A complete HTML document (<!doctype html> … </html>) with inline <style>; scripts are allowed but never see the app's sign-in. " +
    'Videos: embed the player so it plays on the page, <iframe src="https://player.vimeo.com/video/ID" (or https://www.youtube-nocookie.com/embed/ID?playsinline=1) allow="autoplay; fullscreen; encrypted-media; picture-in-picture" allowfullscreen>, never a link to youtube.com or vimeo.com and no sandbox attribute. ' +
      'Forms: <form method="post" action="{{form_action}}"> with inputs named name (or first_name/last_name), email and phone; any other fields are saved as a note. ' +
      'Optional hidden inputs: _redirect (a page path such as /thank-you, or an https link, to go to after sending) and _hp (an empty, hidden honeypot). ' +
      'Each lead becomes or updates a contact and gets a deal at "New Lead" in the "Website Leads" pipeline. Link to other pages of the site by their web address alone, e.g. href="about". Use https image URLs. ' +
      'To send leads into one of the account\'s forms instead (its fields, tags, "Form submitted" automations and Meta event): <form data-asr-form="<form id>"> with inputs named email, phone, name and each question\'s label in snake_case, no action; buttons with data-asr-popup="<form id>" open that form in a pop-up, with a header from data-asr-popup-title (program title), data-asr-popup-image (https bundle image), data-asr-popup-kicker (default "Take your next step"), data-asr-popup-price ("1999" → "Get <title> for ₹1,999") and data-asr-popup-offer. The forms script is added automatically (docs/CUSTOM-PAGES.md). data-asr-form="auto" (with data-asr-form-name) creates the form from the inputs on save and puts its id in the page; with a form id, inputs the form lacks are added as fields. The reply\'s forms lists each form, its fields and any warnings (get_custom_page_guide has the details).',
  );

  tool(
    "create_website_page",
    "Create a draft website page from a whole HTML document (for custom websites; make one page per web address, e.g. home, about, contact). Returns its id and links; publish_page makes it live.",
    { ...subArg, title: z.string().min(1).max(120).describe("Internal page name"), slug: z.string().max(64).optional().describe("Web address, lowercase with dashes, e.g. about; default from the title"), html: htmlArg },
    async ({ sub_account_id, title, slug, html }) => {
      const a = await ctx.account(sub_account_id);
      const created = await ctx.as((tx) => createHtmlPage(tx, a.scope, { title, slug, html }));
      const u = urls(a.scope.subAccountId);
      return { id: created.id, slug: created.slug, editorUrl: u.editor(created.id), liveUrlOncePublished: u.live(created.slug), ...(created.forms.length ? { forms: created.forms } : {}) };
    },
  );

  tool("update_website_page", "Replace a website page's draft HTML (get_page returns the current HTML). Publish again to make the change live.", { ...subArg, page_id: z.uuid(), html: htmlArg }, async ({ sub_account_id, page_id, html }) => {
    const a = await ctx.account(sub_account_id);
    const saved = await ctx.as((tx) => saveHtmlPage(tx, a.scope.subAccountId, page_id, html));
    return { ok: true, editorUrl: urls(a.scope.subAccountId).editor(page_id), ...(saved.forms.length ? { forms: saved.forms } : {}) };
  });

  tool(
    "list_page_versions",
    "A page's earlier versions, newest first (like More → Version history in the editor): the draft before edits (at most one every 10 minutes), each published copy and the draft before a restore. The newest 50 are kept. Each has an id, kind (save | publish | restore), when it was saved, who and a short summary.",
    { ...subArg, page_id: z.uuid() },
    async ({ sub_account_id, page_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      return ctx.as(async (tx) => {
        if (!(await getPage(tx, a.scope.subAccountId, page_id))) throw new UserFacingError("No page with that id.");
        return (await listPageVersions(tx, a.scope.subAccountId, page_id)).map((v) => ({ id: v.id, kind: v.kind, savedAt: (v.kind === "publish" ? v.createdAt : v.savedAt).toISOString(), by: v.by, summary: v.summary }));
      });
    },
    { readOnly: true },
  );

  tool("get_page_version", "One earlier version of a page with its full content (sections or HTML), to compare with get_page before restoring.", { ...subArg, version_id: z.uuid() }, async ({ sub_account_id, version_id }) => {
    const a = await ctx.account(sub_account_id);
    requireModuleAccess(a, "funnels");
    const v = await ctx.as((tx) => getPageVersion(tx, a.scope.subAccountId, version_id));
    if (!v) throw new UserFacingError("No version with that id.");
    return { id: v.id, pageId: v.pageId, kind: v.kind, title: v.title, savedAt: v.savedAt.toISOString(), content: v.content };
  }, { readOnly: true });

  tool(
    "compare_page_versions",
    'What changed between two versions of a page, like "What changed" in Version history: parts added, removed, moved (from and to) and changed (which settings, per device, and the words before and after), and the page\'s own settings (title, look, SEO, custom CSS, pop-ups). from and to: version ids from list_page_versions, "draft" (the page now) or "live" (its published copy); default to "draft". Website (HTML) pages are compared as a whole.',
    {
      ...subArg,
      page_id: z.uuid(),
      from: z.union([z.uuid(), z.enum(["draft", "live"])]).describe('A version id, "draft" or "live" (the older side)'),
      to: z.union([z.uuid(), z.enum(["draft", "live"])]).optional().describe('A version id, "draft" (default) or "live"'),
    },
    async ({ sub_account_id, page_id, from, to }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      const r = await ctx.as((tx) => comparePageVersions(tx, a.scope.subAccountId, page_id, from, to ?? "draft"));
      const side = (s: typeof r.from) => ({ ref: s.ref, kind: s.kind, title: s.title, at: s.at?.toISOString() ?? null });
      return { from: side(r.from), to: side(r.to), ...r.diff, historyUrl: `${ctx.origin}/s/${a.scope.subAccountId}/pages/${page_id}/history?from=${r.from.ref}&to=${r.to.ref}` };
    },
    { readOnly: true },
  );

  tool(
    "restore_page_version",
    "Copy an earlier version back into the page's draft (the current draft is kept in the history, so this can be undone). The live page changes only when it's published (publish_page, only when the user asks). The page's tracking code isn't changed.",
    { ...subArg, page_id: z.uuid(), version_id: z.uuid() },
    async ({ sub_account_id, page_id, version_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      const r = await ctx.as((tx) => restorePageVersion(tx, a.scope.subAccountId, page_id, version_id));
      return { ok: true, restored: r.restored, next: "The draft now has this version. publish_page puts it live (ask the user first)." };
    },
  );

  tool("unpublish_page", "Take a live page offline (its draft is kept). Only when the user asks.", { ...subArg, page_id: z.uuid() }, async ({ sub_account_id, page_id }) => {
    const a = await ctx.account(sub_account_id);
    const result = await ctx.as(async (tx) => {
      const page = await getPage(tx, a.scope.subAccountId, page_id);
      if (!page) throw new UserFacingError("No page with that id.");
      await unpublishPage(tx, a.scope.subAccountId, page_id);
      if (canManage(a.level)) await syncPageFunnels(tx, a.scope.subAccountId, page_id);
      return { ok: true };
    });
    purgeAccountPages(a.scope.subAccountId);
    return result;
  });

  tool("publish_page", "Make the page's current draft live. Only when the user asks.", { ...subArg, page_id: z.uuid() }, async ({ sub_account_id, page_id }) => {
    const a = await ctx.account(sub_account_id);
    const result = await ctx.as(async (tx) => {
      const page = await getPage(tx, a.scope.subAccountId, page_id);
      if (!page) throw new UserFacingError("No page with that id.");
      await publishPage(tx, a.scope.subAccountId, page_id);
      // A funnel step's page: the funnel's forms now send people to it.
      if (canManage(a.level)) await syncPageFunnels(tx, a.scope.subAccountId, page_id);
      return { ok: true, liveUrl: urls(a.scope.subAccountId).live(page.slug), domainUrls: await domainUrls(tx, a.scope.subAccountId, page_id, page.slug) };
    });
    purgeAccountPages(a.scope.subAccountId);
    return result;
  });

  const funnelUrl = (sub: string, id: string) => `${ctx.origin}/s/${sub}/funnels/${id}`;

  tool("list_funnel_types", "Funnel types and whether their template is ready. Use with create_funnel_from_template.", {}, async () =>
    Object.entries(FUNNEL_KINDS).map(([type, t]) => ({ type, label: t.label, description: t.description, ready: type in FUNNEL_TEMPLATES })),
  { readOnly: true });

  tool(
    "create_funnel_from_template",
    "Create a funnel from a template (admins): its pages, form, automations, pipeline, linked webinar, custom values and setup checklist, all as drafts. Nothing sends until it's published (publish_funnel, or in the app). Every page starts in the account's brand (the brand kit's main colour and font), and its forms, pop-ups and booking calendar follow the page, so the funnel matches from the first step to the thank-you page; set_funnel_look changes the whole funnel at once (e.g. to match the client's own landing page). People who book on a funnel's booking page go on to its next step (the thank-you page) instead of a \"You're booked!\" message, with nothing to set. Type lead_gen: an opt-in page with a name / email / phone form → a thank-you / download page for the lead magnet (settings.resourceLink), a pipeline, and a \"Lead form submitted\" automation that tags, adds the deal and emails the lead magnet (settings.sendResourceEmail, default true). Type paid_long_form_call: a long-form sales letter → application with qualifying questions (people who aren't a fit go to a Not a fit page) → a checkout so they pay before the call (the funnel's own product, settings.price, ₹499 by default) → the booking page (settings.calendarId) → thank-you page. Type blank (Start from scratch): no steps at all; add them with add_funnel_step (page_type, start). Returns the funnel's link.",
    {
      ...subArg,
      type: z.enum(Object.keys(FUNNEL_KINDS) as [string, ...string[]]).describe("Funnel type (see list_funnel_types)"),
      name: z.string().min(1).max(80).describe("Funnel name, e.g. March masterclass"),
      settings: funnelSettingsPatchSchema.optional().describe("Optional: eventStart (ISO date-time), timezone (default Asia/Kolkata), room (in_app | zoom | meet), joinLink, whatsappGroupLink, hostName, offerLink, price, resourceLink and sendResourceEmail (lead_gen / lead_magnet), whatsappChannel (qr | api | none)"),
      domain_id: z.uuid().nullable().optional().describe("The connected site domain the funnel's links use (list_domains: purpose site, status active; a portal domain is refused). Left out or null: automatic"),
    },
    async ({ sub_account_id, type, name, settings, domain_id }) => {
      const a = await ctx.account(sub_account_id);
      const created = await ctx.as((tx) => instantiateFunnelTemplate(tx, a.scope, { type, name, settings: settings ?? {}, domainId: domain_id }));
      const f = await ctx.as((tx) => getFunnel(tx, a.scope.subAccountId, created.id));
      return {
        id: created.id,
        name: created.name,
        status: "draft",
        url: funnelUrl(a.scope.subAccountId, created.id),
        steps: f?.steps.map((s) => ({ name: s.name, kind: s.kind, pageId: s.pageId })),
        checklist: f?.checklist.map((c) => ({ item: c.label, done: c.done })),
        next:
          type === "blank"
            ? "Add the steps in order with add_funnel_step (page_type: optin, sales, order, upsell, thank_you, booking, webinar_registration, watch or custom; start: layout for a starter layout), edit the pages, then publish_funnel."
            : "Finish the checklist: settings with update_funnel (date, links, product, calendar), copy marked [EDIT] in its automations (update_workflow) and pages, then publish_funnel. Or the user can do it at the funnel link.",
      };
    },
  );

  tool(
    "duplicate_funnel",
    "Copy a funnel in the same client account (admins), like Duplicate in the app: a draft named \"<name> (copy)\" with its own pages (drafts, at addresses based on the new name), forms (paused), automations (drafts), pipeline (same stages) and linked webinar, every id and link swapped to the copies. Settings and tracking come along; contacts, deals, submissions and stats stay with the original. Returns the copy's id and link.",
    { ...subArg, funnel_id: z.uuid() },
    async ({ sub_account_id, funnel_id }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can create and change funnels.");
      const sub = a.scope.subAccountId;
      return ctx.as(async (tx) => {
        const copy = await duplicateFunnel(tx, a.scope, funnel_id);
        const f = (await getFunnel(tx, sub, copy.id))!;
        return {
          id: copy.id,
          name: copy.name,
          status: f.status,
          url: funnelUrl(sub, copy.id),
          steps: f.steps.map((s) => ({ id: s.id, name: s.name, kind: s.kind, pageId: s.pageId, slug: s.slug })),
          next: "Edit what should differ (update_funnel for the date and links, update_page, update_workflow), then publish_funnel.",
        };
      });
    },
  );

  tool(
    "copy_funnel_to_account",
    "Copy a funnel into another client account of the same agency (admins of both), like Copy to account in the app: a draft with its own pages (same addresses where free), forms (paused), automations (drafts), pipeline and linked webinar, every id and link swapped to the copies. The offer product, booking calendar and Meta dataset belong to the first account, so they're cleared (and checkout / upsell steps lose their product): `gaps` lists what to set again with update_funnel / update_funnel_step in the other account.",
    { ...subArg, funnel_id: z.uuid(), target_sub_account_id: z.uuid().describe("The client account to copy it to (from list_workspaces)") },
    async ({ sub_account_id, funnel_id, target_sub_account_id }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can create and change funnels.");
      const t = await ctx.account(target_sub_account_id);
      if (!canManage(t.level)) throw new UserFacingError("You need to be an admin of the client account you copy to.");
      return ctx.as(async (tx) => {
        const copy = await copyFunnelToAccount(tx, a.scope, funnel_id, target_sub_account_id);
        const f = (await getFunnel(tx, target_sub_account_id, copy.id))!;
        return {
          id: copy.id,
          name: copy.name,
          subAccountId: target_sub_account_id,
          status: f.status,
          gaps: copy.gaps,
          url: funnelUrl(target_sub_account_id, copy.id),
          steps: f.steps.map((s) => ({ id: s.id, name: s.name, kind: s.kind, pageId: s.pageId, slug: s.slug })),
          next: "In the other account: set what gaps lists, check the automations' messages and sender, then publish_funnel.",
        };
      });
    },
  );

  tool(
    "list_funnels",
    "Funnels with their type, status, folder, steps and numbers over the last 30 days (visitors, opt-ins, opt-in rate, sales, revenue in rupees). type narrows it (e.g. paid_vsl_call); status live or draft; folder_id a folder from list_folders (\"none\" = in no folder); search matches the name, a step page's name or address (slug), or the domain; sort updated, name, visitors, sales or created.",
    {
      ...subArg,
      type: z.enum(Object.keys(FUNNEL_KINDS) as [string, ...string[]]).optional(),
      status: z.enum(["live", "draft"]).optional(),
      folder_id: z.string().optional(),
      search: z.string().max(200).optional(),
      sort: z.enum(FUNNEL_LIST_SORTS).default("updated"),
    },
    async ({ sub_account_id, type, status, folder_id, search, sort }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const [list, folders] = await ctx.as((tx) => Promise.all([listFunnelsOverview(tx, sub, { type, status, folderId: folder_id, search, sort }), folderNames(tx, sub, "funnel").catch(() => new Map<string, string>())]));
      return list.map((f) => ({
        id: f.id,
        name: f.name,
        type: f.type,
        status: f.status,
        folder: f.folderId ? { id: f.folderId, name: folders.get(f.folderId) ?? null } : null,
        steps: f.steps,
        firstPage: f.firstSlug ? `/${f.firstSlug}` : null,
        domain: f.domain,
        domain_id: f.domainId,
        visitors30d: f.visitors,
        optIns30d: f.optIns,
        optInRate30d: f.visitors ? Math.round((f.optIns / f.visitors) * 1000) / 1000 : null,
        sales30d: f.sales,
        revenue30d: Object.fromEntries(Object.entries(f.revenue).map(([c, v]) => [c, Math.round(v) / 100])),
        updatedAt: f.updatedAt.toISOString(),
        url: funnelUrl(sub, f.id),
      }));
    },
    { readOnly: true },
  );

  tool(
    "get_funnel_stats",
    "A funnel's numbers per step over 7, 30 or 90 days (or `range`, or `from` and `to`; the account's time zone): page views, unique visitors, opt-ins made on the page (forms, webinar sign-ups, bookings; each visitor once), the opt-in rate, and sales by the page's visitors afterwards with revenue after refunds (rupees, per currency). Checkout steps count paid orders of the funnel's product. Steps that aren't pages have no views (null).",
    { ...subArg, funnel_id: z.uuid(), days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), ...rangeArgs },
    async ({ sub_account_id, funnel_id, days, range, from, to }) => {
      const a = await ctx.account(sub_account_id);
      const dates = argDates(a, { range, from, to, days });
      requireModuleAccess(a, "funnels");
      const s = await ctx.as((tx) => funnelStats(tx, a.scope.subAccountId, funnel_id, dates));
      if (!s.steps.length && !(await ctx.as((tx) => getFunnel(tx, a.scope.subAccountId, funnel_id)))) throw new UserFacingError("No funnel with that id.");
      return {
        days: s.days,
        url: `${funnelUrl(a.scope.subAccountId, funnel_id)}?tab=stats&${dateRangeQuery(dates)}`,
        steps: s.steps.map((x) => ({
          ...x,
          optInRate: x.uniques ? Math.round(optInRate(x) * 1000) / 1000 : null,
          revenue: Object.fromEntries(Object.entries(x.revenue).map(([c, v]) => [c, Math.round(v) / 100])),
        })),
      };
    },
    { readOnly: true },
  );

  tool(
    "list_funnel_sales",
    "A funnel's orders over 7, 30 or 90 days (or `range`, or `from` and `to`), newest first (the funnel's Sales tab): orders for its products, orders by people who opened its pages before paying, and the upsells / downsells after them. Each has the buyer, product, amount and refund (rupees), the step it counts for, and the source, campaign and ad the buyer came from. totals covers every order in the range (net = after refunds, per currency); more is true when there are more orders than limit. Needs the Payments module.",
    { ...subArg, funnel_id: z.uuid(), days: z.union([z.literal(7), z.literal(30), z.literal(90)]).default(30), ...rangeArgs, limit: z.number().int().min(1).max(500).default(100) },
    async ({ sub_account_id, funnel_id, days, range, from, to, limit }) => {
      const a = await ctx.account(sub_account_id);
      const dates = argDates(a, { range, from, to, days });
      requireModuleAccess(a, "funnels");
      requireModuleAccess(a, "payments");
      if (!(await ctx.as((tx) => getFunnel(tx, a.scope.subAccountId, funnel_id)))) throw new UserFacingError("No funnel with that id.");
      const s = await ctx.as((tx) => funnelSales(tx, a.scope.subAccountId, funnel_id, dates, limit));
      const rupees = (v: number) => Math.round(v) / 100;
      return {
        days: s.days,
        url: `${funnelUrl(a.scope.subAccountId, funnel_id)}?tab=sales&${dateRangeQuery(dates)}`,
        totals: { ...s.totals, net: Object.fromEntries(Object.entries(s.totals.net).map(([c, v]) => [c, rupees(v)])) },
        more: s.more,
        orders: s.orders.map((o) => ({ ...o, amount: rupees(o.amount), refunded: rupees(o.refunded) })),
      };
    },
    { readOnly: true },
  );

  tool("get_funnel", "A funnel's steps, settings, what it created and its setup checklist. domain_id is the site domain picked for its links (null = automatic) and liveDomain the one they use now (null = the app's address). paymentWarning is set when its checkout can't take payments yet (no payment gateway connected, or not the product's).", { ...subArg, funnel_id: z.uuid() }, async ({ sub_account_id, funnel_id }) => {
    const a = await ctx.account(sub_account_id);
    const [f, paymentWarning, liveDomain] = await ctx.as(async (tx) => {
      const f = await getFunnel(tx, a.scope.subAccountId, funnel_id);
      const domains = f ? await listDomains(tx, a.scope.subAccountId).catch(() => []) : [];
      return [
        f,
        f ? await funnelGatewayWarning(tx, a.scope.subAccountId, f.assets.productId || f.settings.offerProductId).catch(() => null) : null,
        f ? (primarySiteDomain(domains, f.steps.map((s) => s.pageId), f.domainId)?.hostname ?? null) : null,
      ] as const;
    });
    if (!f) throw new UserFacingError("No funnel with that id.");
    return {
      paymentWarning,
      id: f.id,
      name: f.name,
      type: f.type,
      status: f.status,
      domain_id: f.domainId,
      liveDomain,
      settings: f.settings,
      mergeFields: f.merge,
      steps: f.steps.map((s) => ({ id: s.id, key: s.key, name: s.name, kind: s.kind, pageId: s.pageId, slug: s.slug, url: s.url, liveUrl: s.slug ? urls(a.scope.subAccountId).live(s.slug) : null })),
      forms: f.forms,
      automations: f.workflows,
      pipeline: f.pipeline,
      webinar: f.webinar,
      checklist: f.checklist.map((c) => ({ key: c.key, item: c.label, detail: c.detail, done: c.done })),
      url: funnelUrl(a.scope.subAccountId, f.id),
    };
  }, { readOnly: true });

  tool(
    "get_preview_link",
    "A signed link that opens a page's saved draft without signing in or paying (docs/FUNNELS.md \"Preview links\"): drafts, and funnel steps locked for visitors, e.g. a Paid VSL watch page (its video plays here and the Book button unlocks after the funnel's book_after_minutes, nothing is saved). Give page_id, or funnel_id with step (the step's key such as watch / booking, its name or its id). Works for section pages and website (HTML) pages. The link expires after expires_hours (default 24, at most 168). A checkout step returns its checkout link (already public). Anyone with the link can see the draft until it expires: share it only with people who should.",
    {
      ...subArg,
      page_id: z.uuid().optional(),
      funnel_id: z.uuid().optional(),
      step: z.string().min(1).max(120).optional().describe("With funnel_id: the step's key (landing, sales, watch, booking, confirmation, …), name or id"),
      expires_hours: z.number().int().min(1).max(PREVIEW_LINK_MAX_HOURS).optional().describe(`Hours the link works (default ${PREVIEW_LINK_DEFAULT_HOURS})`),
    },
    async ({ sub_account_id, page_id, funnel_id, step, expires_hours }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      const sub = a.scope.subAccountId;
      let pageId = page_id ?? null;
      if (!pageId) {
        if (!funnel_id || !step) throw new UserFacingError("Give page_id, or funnel_id with step.");
        const f = await ctx.as((tx) => getFunnel(tx, sub, funnel_id));
        if (!f) throw new UserFacingError("No funnel with that id.");
        const want = step.trim().toLowerCase();
        const s = f.steps.find((x) => x.id === want || x.key.toLowerCase() === want) ?? f.steps.find((x) => x.name.trim().toLowerCase() === want);
        if (!s) throw new UserFacingError(`No step "${step}" in this funnel. Its steps: ${f.steps.map((x) => x.key).join(", ")}.`);
        if (!s.pageId) {
          const productId = f.assets.productId || f.settings.offerProductId;
          if (s.kind === "checkout" && productId) return { kind: "checkout", step: s.key, url: `${(await ctx.audience(sub)).links}/pay/${productId}`, note: "The checkout is public: no preview link is needed." };
          throw new UserFacingError("That step has no page to preview.");
        }
        pageId = s.pageId;
      }
      // Read as the person (RLS): only pages they can see get a link.
      const page = await ctx.as((tx) => getPage(tx, sub, pageId!));
      if (!page) throw new UserFacingError("No page with that id.");
      const { token, expiresAt } = pagePreviewToken(page.id, expires_hours ?? PREVIEW_LINK_DEFAULT_HOURS);
      return {
        kind: page.content.html !== undefined ? "html" : "sections",
        page: { id: page.id, title: page.title, published: page.publishedAt !== null },
        url: `${ctx.origin}${pagePreviewPath(sub, page.id, token)}`,
        expiresAt: expiresAt.toISOString(),
      };
    },
    { readOnly: true },
  );

  tool(
    "update_funnel",
    "Change a funnel (admins): its name, the site domain its links use (domain_id; null = automatic) and its settings. Only what's passed changes; everything left out keeps its saved value. Settings: e.g. eventStart, timezone, room, joinLink, whatsappGroupLink, hostName, offerLink, price, offerProductId (the product its checkout sells), calendarId (its booking calendar), whatsappChannel. The linked webinar, custom values and form redirects follow. The funnel's automations are only re-pointed: a new calendar or product changes just their triggers and “before the call” waits, a new WhatsApp channel just the channel on their WhatsApp steps; copy, waits, deal names, tags, extra steps and automations added by hand stay. When that would add, remove or change steps in a way that needs an OK (e.g. QR → API WhatsApp, WhatsApp turned off), nothing is saved and needsConfirmation lists them: show the user and call again with confirm_automation_changes: true only once they agree. automations.notUpdated lists automations left as they are (check them by hand). The room and the lead gen delivery email can't change while the funnel is live. To build the automations again from the template, use reset_funnel_automations. Tracking is set with set_tracking. Also ticks setup checklist items by key (get_funnel → checklist[].key).",
    {
      ...subArg,
      funnel_id: z.uuid(),
      name: z.string().trim().min(1).max(80).optional().describe("New funnel name"),
      domain_id: z.uuid().nullable().optional().describe("The connected site domain the funnel's links use (list_domains: purpose site, status active; a portal domain is refused). null: automatic"),
      settings: funnelSettingsPatchSchema.omit({ metaDatasetId: true, headCode: true, bodyCode: true, autoEvents: true }).optional().describe("Only the settings to change"),
      checklist: z.array(z.object({ key: z.string().min(1).max(80), done: z.boolean() })).max(50).optional().describe("Manual checklist items to tick or untick"),
      confirm_automation_changes: z.boolean().optional().describe("Only after the user agreed to the automation changes a previous call listed in needsConfirmation"),
    },
    async ({ sub_account_id, funnel_id, name, domain_id, settings, checklist, confirm_automation_changes }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can change funnels.");
      const sub = a.scope.subAccountId;
      try {
        const result = await ctx.as(async (tx) => {
          const f = await getFunnel(tx, sub, funnel_id);
          if (!f) throw new UserFacingError("No funnel with that id.");
          if (name !== undefined) await renameFunnel(tx, sub, funnel_id, name);
          if (domain_id !== undefined) await setFunnelDomain(tx, sub, funnel_id, domain_id);
          const saved = settings && Object.keys(settings).length ? await updateFunnelSettings(tx, a.scope, funnel_id, settings, { confirmAutomationChanges: !!confirm_automation_changes }) : null;
          for (const c of checklist ?? []) await setFunnelChecklistItem(tx, sub, funnel_id, c.key, c.done);
          const next = (await getFunnel(tx, sub, funnel_id))!;
          return { id: next.id, name: next.name, status: next.status, domain_id: next.domainId, settings: next.settings, checklist: next.checklist.map((c) => ({ key: c.key, item: c.label, done: c.done })), url: funnelUrl(sub, funnel_id), ...(saved ? { automations: saved.automations } : {}) };
        });
        // Published pages link to the next step on the funnel's domain.
        if (domain_id !== undefined) purgeAccountPages(sub);
        return result;
      } catch (error) {
        if (!(error instanceof AutomationChangesNeedConfirm)) throw error;
        return { saved: false, needsConfirmation: true, automationChanges: error.changes, note: `${error.message} Nothing was saved. Show these to the user; call again with confirm_automation_changes: true only if they agree.` };
      }
    },
  );

  tool(
    "reset_funnel_automations",
    "Build a funnel's automations again from its template (admins), like \"Reset automations to template\" in the app: every edit to them (copy, waits, deal names, tags, extra steps) is replaced. Automations added by hand aren't touched; each automation's old version stays in its History. Only when the user asks for it explicitly; confirm must be true.",
    { ...subArg, funnel_id: z.uuid(), confirm: z.literal(true) },
    async ({ sub_account_id, funnel_id }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can change funnels.");
      const { reset } = await ctx.as((tx) => resetFunnelAutomations(tx, a.scope, funnel_id));
      return { reset, url: funnelUrl(a.scope.subAccountId, funnel_id) };
    },
  );

  tool(
    "publish_funnel",
    "Switch a whole funnel on (admins): publishes its pages, turns on its forms and automations and opens its webinar, like Publish in the app. Refused while its pages or automation messages still have placeholder text ([EDIT] or the templates' [bracket placeholders]; the error lists each page and automation) unless allow_placeholders (ask the user first: pages would show it to visitors; messages with it are skipped, never sent), or while a webinar funnel has no future date. Returns warning (tell the user) when the funnel's checkout uses a payment gateway that isn't connected (payments fail until it is), or when a Zoom / Meet webinar has no join link yet (it goes live; add settings.joinLink with update_funnel before the webinar starts, people see a waiting message until then). published: false takes it offline (pages unpublished, forms and automations paused).",
    { ...subArg, funnel_id: z.uuid(), published: z.boolean().default(true), allow_placeholders: z.boolean().optional() },
    async ({ sub_account_id, funnel_id, published, allow_placeholders }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can change funnels.");
      const sub = a.scope.subAccountId;
      const result = await ctx.as(async (tx) => {
        const warning = published ? (await publishFunnel(tx, sub, funnel_id, { allowPlaceholders: !!allow_placeholders }))?.warning : null;
        if (!published) await unpublishFunnel(tx, sub, funnel_id);
        const f = (await getFunnel(tx, sub, funnel_id))!;
        return {
          id: f.id,
          status: f.status,
          steps: f.steps.map((s) => ({ name: s.name, kind: s.kind, liveUrl: s.slug ? urls(sub).live(s.slug) : null })),
          url: funnelUrl(sub, funnel_id),
          ...(warning ? { warning } : {}),
        };
      });
      purgeAccountPages(sub);
      return result;
    },
  );

  /** Theme token arguments (docs/FUNNELS.md "Funnel theme"): snake_case in MCP, null clears one. */
  const tokenArgs = {
    background: z.string().nullable().optional().describe("Page background, #rrggbb"),
    surface: z.string().nullable().optional().describe("Cards, the booking box and the pop-up form's box, #rrggbb"),
    text_color: z.string().nullable().optional().describe("Body text, #rrggbb"),
    heading_color: z.string().nullable().optional().describe("Headings, #rrggbb"),
    muted_color: z.string().nullable().optional().describe("Secondary text, #rrggbb"),
    border_color: z.string().nullable().optional().describe("Lines and input borders, #rrggbb"),
    accent_2: z.string().nullable().optional().describe("Gradient partner of primary_color: buttons become a gradient from primary_color to this, #rrggbb"),
    button_text: z.string().nullable().optional().describe("Text on buttons, #rrggbb"),
    radius: z.number().int().min(0).max(40).nullable().optional().describe("Corner radius of cards and boxes in px"),
    button_radius: z.number().int().min(0).max(40).nullable().optional().describe("Corner radius of buttons and inputs in px (40 = pill)"),
  };
  type TokenArgs = { [K in keyof typeof tokenArgs]?: string | number | null };
  const TOKEN_KEYS: Record<keyof typeof tokenArgs, string> = { background: "background", surface: "surface", text_color: "text", heading_color: "heading", muted_color: "muted", border_color: "border", accent_2: "accent2", button_text: "buttonText", radius: "radius", button_radius: "buttonRadius" };
  const tokenPatch = (args: TokenArgs): Record<string, unknown> | undefined => {
    const out: Record<string, unknown> = {};
    for (const [k, key] of Object.entries(TOKEN_KEYS)) if (args[k as keyof TokenArgs] !== undefined) out[key] = args[k as keyof TokenArgs];
    return Object.keys(out).length ? out : undefined;
  };
  const lookReply = async (tx: UserTx, sub: string, funnelId: string) => {
    const look = await getFunnelLook(tx, sub, funnelId);
    return { look: look.theme, sectionPages: look.sectionPages, htmlPages: look.htmlPages, forms: look.forms, url: funnelUrl(sub, funnelId) };
  };

  tool(
    "set_funnel_look",
    'Set the look of every section page in a funnel at once (admins): brand colour (#rrggbb), style (light or dark), font (sans = Modern, serif = Classic), Google fonts for headings and text (heading_font, body_font; null or "" back to the default), and theme tokens to match a design such as the client\'s own HTML landing page: background, surface (cards, booking box, pop-up box), text_color, heading_color, muted_color, border_color, accent_2 (buttons become a gradient from primary_color to it), button_text, radius and button_radius (px). A token set to null is cleared; clear_tokens removes them all. The watch, booking and thank-you pages, the booking calendar on them and the funnel\'s forms (their pop-ups too, on HTML pages as well) take the look; apply_to_forms: false leaves the forms alone. Omitted fields are kept. Changes the drafts; publish_funnel makes them live. Website (HTML) pages keep their own design. Call with no fields to read the current look (or use get_funnel_look).',
    {
      ...subArg,
      funnel_id: z.uuid(),
      primary_color: z.string().optional(),
      style: z.enum(["light", "dark"]).optional(),
      font: z.enum(["sans", "serif"]).optional(),
      heading_font: z.string().max(40).nullable().optional(),
      body_font: z.string().max(40).nullable().optional(),
      ...tokenArgs,
      clear_tokens: z.boolean().optional().describe("Remove every theme token from the funnel's pages"),
      apply_to_forms: z.boolean().optional().describe("Also give the funnel's forms this look (default true)"),
    },
    async ({ sub_account_id, funnel_id, primary_color, style, font, heading_font, body_font, clear_tokens, apply_to_forms, ...rest }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can change funnels.");
      const sub = a.scope.subAccountId;
      const tokens = clear_tokens ? null : tokenPatch(rest);
      return ctx.as(async (tx) => {
        const changing = [primary_color, style, font, heading_font, body_font, tokens].some((v) => v !== undefined);
        const result = changing ? await setFunnelLook(tx, sub, funnel_id, { primaryColor: primary_color, style, font, headingFont: heading_font, bodyFont: body_font, tokens, forms: apply_to_forms }) : null;
        return { ...(result ? { updatedPages: result.updated, skippedHtmlPages: result.skipped, updatedForms: result.forms } : {}), ...(await lookReply(tx, sub, funnel_id)) };
      });
    },
  );

  tool(
    "get_funnel_look",
    "A funnel's look: brand colour, light / dark, fonts and theme tokens (background, surface, text, heading, muted, border, accent2, buttonText, radius, buttonRadius), from its first section page, with how many section pages, HTML pages and forms share it. set_funnel_look changes it.",
    { ...subArg, funnel_id: z.uuid() },
    async ({ sub_account_id, funnel_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      return ctx.as((tx) => lookReply(tx, sub, funnel_id));
    },
  );

  tool(
    "update_funnel_step",
    "Change one funnel step (admins): rename it, change a page step's web address (the old address keeps working with a 308 redirect, and the funnel's forms follow), set a link or checkout step's link (https:// or a {{funnel.*}} field such as {{funnel.offer_link}}), move it (position 1 = first), or put another page of the account on a page step with page_id (e.g. a website (HTML) page from create_website_page as the landing step: the step keeps its role, and with keep_address (default) the page takes over the step's web address, the old page moving to <address>-old; domains whose home page was the old page open the new one). The reply lists the funnel forms the old page showed; on an HTML page, buttons with data-asr-popup=\"<form id>\" open that form as a pop-up in the funnel's look (set_funnel_look) and send people to the next step. Forms always send people to the next step after their page. Step ids come from get_funnel.",
    {
      ...subArg,
      funnel_id: z.uuid(),
      step_id: z.uuid().describe("The step's id (get_funnel → steps[].id)"),
      name: z.string().min(1).max(80).optional().describe("New step name"),
      path: z.string().min(1).max(64).optional().describe("Page steps: the new web address, e.g. thank-you (lowercase letters, numbers and dashes)"),
      url: z.string().min(1).max(2000).optional().describe("Link and checkout steps: https://… or {{funnel.offer_link}}"),
      position: z.number().int().min(1).optional().describe("Move the step to this position (1 = first)"),
      page_id: z.uuid().optional().describe("Page steps: show this page of the account instead (list_pages); it can't be another funnel's step"),
      keep_address: z.boolean().optional().describe("With page_id: the new page takes over the step's web address (default true). Domains whose home page was the old page always open the new one"),
    },
    async ({ sub_account_id, funnel_id, step_id, name, path, url, position, page_id, keep_address }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can change funnels.");
      if (name === undefined && path === undefined && url === undefined && position === undefined && page_id === undefined) throw new UserFacingError("Pass at least one of name, path, url, position or page_id.");
      const sub = a.scope.subAccountId;
      let previousPath: string | undefined;
      let replaced: Awaited<ReturnType<typeof replaceFunnelStepPage>> | undefined;
      await ctx.as(async (tx) => {
        if (page_id !== undefined) replaced = await replaceFunnelStepPage(tx, sub, funnel_id, step_id, page_id, { keepAddress: keep_address });
        if (name !== undefined) await renameFunnelStep(tx, sub, funnel_id, step_id, name);
        if (path !== undefined) previousPath = (await setFunnelStepPath(tx, sub, funnel_id, step_id, path)).previous;
        if (url !== undefined) await setFunnelStepUrl(tx, sub, funnel_id, step_id, url);
        if (position !== undefined) await moveFunnelStep(tx, sub, funnel_id, step_id, position - 1);
      });
      // A new address or page is live at once, and the old address redirects (docs/FUNNELS.md "Speed").
      if (path !== undefined || page_id !== undefined) purgeAccountPages(sub);
      const f = await ctx.as((tx) => getFunnel(tx, sub, funnel_id));
      return {
        steps: f?.steps.map((s, i) => ({ position: i + 1, id: s.id, name: s.name, kind: s.kind, slug: s.slug, url: s.url, liveUrl: s.slug ? urls(sub).live(s.slug) : null })),
        ...(previousPath ? { redirect: `${urls(sub).live(previousPath)} now sends visitors to the new address (308).` } : {}),
        ...(replaced
          ? {
              replaced: {
                pageId: replaced.pageId,
                slug: replaced.slug,
                previousPageId: replaced.previousPageId,
                previousSlug: replaced.previousSlug,
                forms: replaced.forms.map((f) => ({ ...f, ...(f.shownOnNewPage ? {} : { hint: `Add data-asr-popup="${f.formId}" to the new page's buttons to open this form as a pop-up.` }) })),
              },
            }
          : {}),
        url: funnelUrl(sub, funnel_id),
      };
    },
  );

  /** A funnel's steps in order, with each page's live addresses (app link and connected domains). */
  const stepList = (sub: string, funnelId: string) =>
    ctx.as(async (tx) => {
      const f = await getFunnel(tx, sub, funnelId);
      if (!f) throw new UserFacingError("No funnel with that id.");
      const live = await listDomains(tx, sub).then((ds) => siteDomains(ds).filter((d) => d.status === "active"));
      // The domain picked for the funnel first.
      live.sort((x, y) => Number(y.id === f.domainId) - Number(x.id === f.domainId));
      return {
        funnel: { id: f.id, name: f.name, status: f.status },
        steps: f.steps.map((s, i) => ({
          position: i + 1,
          id: s.id,
          name: s.name,
          kind: s.kind,
          pageType: s.kind === "page" ? funnelStepPageType(s.key) : null,
          pageId: s.pageId,
          slug: s.slug,
          url: s.url,
          liveUrl: s.slug ? urls(sub).live(s.slug) : null,
          domainUrls: s.slug ? live.map((d) => `https://${d.hostname}/${d.homePageId && d.homePageId === s.pageId ? "" : s.slug}`) : [],
        })),
        url: funnelUrl(sub, f.id),
      };
    });

  tool("list_funnel_steps", "A funnel's steps in order (position 1 = first) with ids, page ids, web addresses and live links (also on the account's connected domains).", { ...subArg, funnel_id: z.uuid() }, async ({ sub_account_id, funnel_id }) => {
    const a = await ctx.account(sub_account_id);
    return stepList(a.scope.subAccountId, funnel_id);
  }, { readOnly: true });

  tool(
    "add_funnel_step",
    "Add a step to a funnel (admins), at a position (default: the end). Pass page_id to attach an existing page (a built page from create_page or an HTML page from create_website_page; it keeps its web address and can be in one funnel only), or name (+ page_type) for a new draft page, or name + url for an outside link (https:// or {{funnel.offer_link}}). A new page starts as a heading only (start: blank), from the page type's starter layout (start: layout: e.g. an opt-in page gets a hero, bullets and a form section), or as a copy of one of the account's pages (start: copy + copy_page_id). publish: true makes the page live. A new page (blank or layout) starts in the funnel's own look (its first section page's colour, style, fonts and theme tokens; else the account's brand), so added steps match. The funnel's forms send people to the step after their page. Typical flow for a funnel started from scratch: create_funnel_from_template (type blank) → add_funnel_step (opt-in, layout) → add_funnel_step (thank-you) → edit the pages → publish_funnel.",
    {
      ...subArg,
      funnel_id: z.uuid(),
      page_id: z.uuid().optional().describe("An existing page to attach (list_pages / create_website_page)"),
      name: z.string().min(1).max(80).optional().describe("Step name (default for page_id: the page's title; for a new page: the page type's name)"),
      page_type: z.enum(FUNNEL_PAGE_TYPE_KEYS).optional().describe(`New or attached pages: what the page is for. ${FUNNEL_PAGE_TYPE_KEYS.map((k) => `${k} (${FUNNEL_PAGE_TYPES[k].label})`).join(", ")}. Default custom.`),
      start: z.enum(["blank", "layout", "copy"]).optional().describe("New pages: blank (a heading only, the default), layout (the page type's starter layout) or copy (a copy of copy_page_id's draft)"),
      copy_page_id: z.uuid().optional().describe("With start: copy, the account page to copy (list_pages)"),
      url: z.string().min(1).max(2000).optional().describe("Link steps only: https://… or {{funnel.offer_link}}"),
      position: z.number().int().min(1).optional().describe("1 = first; default: after the last step"),
      publish: z.boolean().default(false).describe("Make the step's page live now"),
    },
    async ({ sub_account_id, funnel_id, page_id, name, page_type, start, copy_page_id, url, position, publish }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can change funnels.");
      if (page_id && url) throw new UserFacingError("Pass page_id or url, not both.");
      if (url && (page_type || start || copy_page_id)) throw new UserFacingError("page_type, start and copy_page_id are for page steps, not links.");
      if (start === "copy" && !copy_page_id) throw new UserFacingError("Pass copy_page_id with start: copy.");
      if (copy_page_id && start !== "copy") throw new UserFacingError("Pass start: copy with copy_page_id.");
      const pageName = name ?? (page_type && !url ? FUNNEL_PAGE_TYPES[page_type].label : undefined);
      if (!page_id && !pageName) throw new UserFacingError("Pass page_id (attach a page), a name or page_type for a new page, or a name + url for a link step.");
      const sub = a.scope.subAccountId;
      await ctx.as(async (tx) => {
        const f = await getFunnel(tx, sub, funnel_id);
        if (!f) throw new UserFacingError("No funnel with that id.");
        // addFunnelStep inserts after a step: position p goes after step p-1.
        const afterStepId = position === undefined || position > f.steps.length ? (f.steps.at(-1)?.id ?? null) : position === 1 ? null : f.steps[position - 2]!.id;
        const input = page_id
          ? { kind: "existing_page" as const, pageId: page_id, name, pageType: page_type, afterStepId }
          : url
            ? { kind: "link" as const, name: pageName!, url, afterStepId }
            : { kind: "page" as const, name: pageName!, pageType: page_type, start, copyPageId: copy_page_id ?? null, afterStepId };
        const added = await addFunnelStep(tx, a.scope, funnel_id, input);
        // At position 1 there's no step to go after: move it to the front.
        if (position === 1 && f.steps.length) await moveFunnelStep(tx, sub, funnel_id, added.id, 0);
        if (publish && added.pageId) await publishFunnelStepPage(tx, sub, funnel_id, added.id);
      });
      if (publish) purgeAccountPages(sub);
      return stepList(sub, funnel_id);
    },
  );

  tool(
    "duplicate_funnel_step",
    "Duplicate a funnel step (admins): a page step gets a new draft page with the same content and its own web address, placed right after the original as \"<name> (copy)\"; link and checkout steps are copied as they are. Step ids come from list_funnel_steps.",
    { ...subArg, funnel_id: z.uuid(), step_id: z.uuid().describe("The step to copy (list_funnel_steps → steps[].id)") },
    async ({ sub_account_id, funnel_id, step_id }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can change funnels.");
      await ctx.as((tx) => duplicateFunnelStep(tx, a.scope, funnel_id, step_id));
      return stepList(a.scope.subAccountId, funnel_id);
    },
  );

  tool(
    "remove_funnel_step",
    "Remove a step from a funnel (admins). The step's page itself stays (in Pages, still at its address). If forms or automations still point at the step's page, nothing is removed and they are returned as references: ask the user, then call again with force: true. Template funnels keep at least one step; a funnel started from scratch (type blank) can be emptied. Only when the user asks.",
    { ...subArg, funnel_id: z.uuid(), step_id: z.uuid().describe("The step to remove (list_funnel_steps → steps[].id)"), force: z.boolean().default(false) },
    async ({ sub_account_id, funnel_id, step_id, force }) => {
      const a = await ctx.account(sub_account_id);
      if (!canManage(a.level)) throw new UserFacingError("Only admins can change funnels.");
      const sub = a.scope.subAccountId;
      const res = await ctx.as(async (tx) => {
        const r = await funnelStepReferences(tx, sub, funnel_id, step_id);
        if (r.length && !force) return { refs: r, out: null };
        return { refs: null, out: await removeFunnelStep(tx, sub, funnel_id, step_id, { force: true }) };
      });
      if (res.refs) return { removed: false, references: res.refs, message: "Still in use by these forms or automations. Call again with force: true to remove the step anyway (the page stays)." };
      return { removed: true, pageKept: res.out?.pageKept ?? null, steps: await stepList(sub, funnel_id) };
    },
    { destructive: true },
  );
}
