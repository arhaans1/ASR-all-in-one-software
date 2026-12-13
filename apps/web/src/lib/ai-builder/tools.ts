import "server-only";
import {
  applyHtmlEdits,
  getPage,
  getSubAccountAccess,
  htmlOutline,
  isMemberBlocked,
  MEMBER_BLOCKED_MESSAGE,
  readPageDrafts,
  saveHtmlPage,
  searchHtml,
  UserFacingError,
  getFunnel,
  newBuildEffects,
  type AiChatTool,
  type ToolOutcome,
} from "@asr/core";
import { getDatabase, withService, withUser, type UserClaims, type UserTx } from "@asr/db";
import { z } from "zod";
import type { McpCtx, ToolFn } from "../mcp/context";
import { calendarTools } from "../mcp/tools-calendars";
import { crmTools } from "../mcp/tools-crm";
import { customPageTools } from "../mcp/tools-custom-pages";
import { engageTools } from "../mcp/tools-engage";
import { libraryTools } from "../mcp/tools-library";
import { mediaTools } from "../mcp/tools-media";
import { moreTools } from "../mcp/tools-more";
import { pageTools } from "../mcp/tools-pages";
import { pageManageTools } from "../mcp/tools-pages-manage";
import { pageTreeTools } from "../mcp/tools-page-tree";
import { embedTools } from "../mcp/tools-embeds";
import { productTools } from "../mcp/tools-products";
import { trackingTools } from "../mcp/tools-tracking";

/**
 * The tools of Build with AI (docs/AI-BUILDER.md): the same MCP tools external AI apps use (so a build in the app and
 * one from Claude Code or ChatGPT make the same records the same way), bound to the signed-in person's verified claims
 * (row-level security applies, "log in as" included) and to the build's one client account, plus two tools of its own
 * for targeted HTML edits.
 */

/** The MCP tools a build may use. Deleting, sending messages and account settings stay out. */
const ALLOWED = [
  "get_brand_kit",
  "list_pages",
  "get_page",
  "create_website_page",
  "update_website_page",
  "update_page_details",
  "set_page_seo",
  "set_page_popup",
  "get_preview_link",
  "list_section_types",
  "create_page",
  "update_page",
  "update_section",
  "list_funnels",
  "get_funnel",
  "list_funnel_types",
  "create_funnel_from_template",
  "update_funnel",
  "list_funnel_steps",
  "add_funnel_step",
  "update_funnel_step",
  "duplicate_funnel_step",
  "remove_funnel_step",
  "set_funnel_look",
  "get_funnel_look",
  "publish_funnel",
  "publish_page",
  "list_forms",
  "get_form",
  "create_form",
  "update_form",
  "add_form_to_funnel",
  "list_custom_fields",
  "create_custom_field",
  "list_calendars",
  "get_calendar",
  "create_calendar",
  "update_calendar",
  "set_calendar_booking_questions",
  "list_products",
  "create_product",
  "update_product",
  "get_tracking",
  "set_tracking",
  "list_meta_datasets",
  "pick_library_media",
  "upload_media",
  "get_custom_page_guide",
  "get_calendar_slots",
  "get_booking_form_snippet",
  // The page builder's tree (blocks builds on accounts that have it).
  "list_element_types",
  "get_page_tree",
  "insert_node",
  "update_node",
  "move_node",
  "duplicate_node",
  "remove_node",
  // Forms, pop-ups, calendars and order forms placed on section pages in one go (blocks builds).
  "create_form_from_spec",
  "embed_form",
  "list_page_popups",
  "set_page_popups",
  "create_calendar_quick",
  "embed_calendar",
  "embed_order_form",
] as const;

/** Page tree tools: only in blocks builds on accounts with the page builder. */
const TREE_TOOLS = new Set(["list_element_types", "get_page_tree", "insert_node", "update_node", "move_node", "duplicate_node", "remove_node"]);

/** Tools that place things on section pages: blocks builds only (custom HTML pages wire forms in their own code). */
const SECTION_EMBEDS = new Set(["embed_form", "list_page_popups", "set_page_popups", "embed_calendar", "embed_order_form"]);

/** Tools that go live: they need the person's go-ahead in the chat first (person_confirmed). */
const PUBLISHING = new Set(["publish_funnel", "publish_page"]);

/** Tools that change one page's draft (page_id): the page's draft before is kept for the version history. */
const PAGE_WRITES = new Set(["update_website_page", "edit_page_html", "update_page", "update_section", "set_page_seo", "set_page_popup", "update_page_details", "insert_node", "update_node", "move_node", "duplicate_node", "remove_node", "embed_form", "set_page_popups", "embed_calendar", "embed_order_form", "create_form_from_spec"]);

type Registered = { name: string; description: string; shape: z.ZodRawShape; run: (args: never) => Promise<unknown>; strict: boolean };

/** One build's tool context: the person's verified claims, fixed to the build's client account. */
export function builderCtx(claims: UserClaims, origin: string, subAccountId: string): McpCtx {
  const db = getDatabase();
  const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(db, claims, fn);
  return {
    userId: claims.sub,
    origin,
    fixedSubAccountId: subAccountId,
    as,
    service: <T>(fn: (tx: UserTx) => Promise<T>) => withService(db, fn),
    async account(id) {
      if (id && id !== subAccountId) throw new UserFacingError("This build works in its own client account only.");
      const access = await as((tx) => getSubAccountAccess(tx, claims.sub, subAccountId));
      if (!access) throw new UserFacingError("You don't have access to that client account.");
      return { ...access, scope: { agencyId: access.agency.id, subAccountId, userId: claims.sub } };
    },
  };
}

function collect(ctx: McpCtx): Map<string, Registered> {
  const all = new Map<string, Registered>();
  const tool: ToolFn = (name, description, input, run, opts = {}) => {
    all.set(name, { name, description, shape: input, run: run as (args: never) => Promise<unknown>, strict: !!opts.strict });
  };
  for (const group of [pageTools, pageManageTools, engageTools, calendarTools, productTools, moreTools, trackingTools, crmTools, mediaTools, libraryTools, customPageTools, pageTreeTools, embedTools]) group(tool, ctx);
  const allowed = new Map<string, Registered>();
  for (const name of ALLOWED) {
    const t = all.get(name);
    if (t) allowed.set(name, t);
  }
  return allowed;
}

/** The JSON Schema of a tool's arguments, without sub_account_id (the build's account is filled in). */
function parameters(shape: z.ZodRawShape): Record<string, unknown> {
  const { sub_account_id: _sub, ...rest } = shape as Record<string, z.ZodType>;
  const schema = z.toJSONSchema(z.object(rest), { io: "input", unrepresentable: "any" }) as Record<string, unknown>;
  delete schema.$schema;
  return schema;
}

const confirmArg = {
  person_confirmed: z
    .literal(true)
    .describe("true only after the person confirmed in this chat, in a message after you told them exactly what will go live"),
};

/** The builder's own tools: reading and patching a custom HTML page without sending it whole. */
function ownTools(ctx: McpCtx, sub: string): Registered[] {
  const htmlPage = async (tx: UserTx, pageId: string) => {
    const page = await getPage(tx, sub, pageId);
    if (!page) throw new UserFacingError("No page with that id.");
    if (page.content.html === undefined) throw new UserFacingError("That page is made of sections, not HTML: use get_page and update_section.");
    return { page, html: page.content.html as string };
  };
  const getPageHtml = {
    page_id: z.uuid(),
    search: z.string().min(1).max(500).optional().describe("Text to find (case-insensitive): returns each place it occurs with the HTML around it, instead of the whole page"),
    around: z.number().int().min(50).max(3000).optional().describe("With search: characters of HTML to show around each match (default 400)"),
  };
  const editPageHtml = {
    page_id: z.uuid(),
    edits: z
      .array(
        z.object({
          find: z.string().min(1).max(20_000).describe("Exact current HTML to replace (copied from get_page_html, whitespace included); must occur exactly once unless all is true"),
          replace: z.string().max(200_000).describe("The new HTML in its place (empty removes it)"),
          all: z.boolean().optional().describe("Replace every occurrence"),
        }),
      )
      .min(1)
      .max(40)
      .describe("Applied in order; if any find doesn't match, nothing is saved"),
  };
  return [
    {
      name: "get_page_html",
      description:
        "A custom HTML page's current draft. Without search: its outline (sections and headings) and the whole HTML (pages over 60,000 characters return the outline only; then search). With search: each place the text occurs with the HTML around it, to copy exact text for edit_page_html.",
      shape: getPageHtml,
      strict: true,
      run: (async (args: z.infer<z.ZodObject<typeof getPageHtml>>) =>
        ctx.as(async (tx) => {
          const { page, html } = await htmlPage(tx, args.page_id);
          const base = { id: page.id, title: page.title, slug: page.slug, length: html.length };
          if (args.search) {
            const matches = searchHtml(html, args.search, { around: args.around });
            return { ...base, matches, ...(matches.length ? {} : { note: "Not found. Search for a shorter piece of visible text." }) };
          }
          const outline = htmlOutline(html);
          return html.length > 60_000 ? { ...base, outline, note: "Long page: search for the part to change." } : { ...base, outline, html };
        })) as never,
    },
    {
      name: "edit_page_html",
      description:
        "Change part of a custom HTML page's draft with exact find / replace edits, leaving the rest as it is. Use this for every change to an existing HTML page instead of rewriting it.",
      shape: editPageHtml,
      strict: true,
      run: (async (args: z.infer<z.ZodObject<typeof editPageHtml>>) =>
        ctx.as(async (tx) => {
          const { page, html } = await htmlPage(tx, args.page_id);
          const next = applyHtmlEdits(html, args.edits);
          const saved = await saveHtmlPage(tx, sub, page.id, next.html);
          return { ok: true, page_id: page.id, replaced: next.replaced, length: next.html.length, ...(saved?.forms.length ? { forms: saved.forms } : {}) };
        })) as never,
    },
  ];
}

function errorMessage(error: unknown): string {
  if (error instanceof UserFacingError) return error.message;
  if (error instanceof z.ZodError) return `Invalid input: ${error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`;
  const code = (error as { cause?: { code?: string } }).cause?.code;
  if (code === "42501") return "Your role doesn't allow that here.";
  if (isMemberBlocked(error)) return MEMBER_BLOCKED_MESSAGE;
  console.error("ai build tool error", error);
  return "Something went wrong on our side with that tool. Try again or another way.";
}

const MAX_TOOL_JSON = 80_000;

/** One build's tools: their definitions for the model and a runner that records what each call changed. */
export function buildTools(opts: { claims: UserClaims; origin: string; subAccountId: string; mode: "html" | "blocks"; pageTree?: boolean; canPublish: () => boolean }) {
  const ctx = builderCtx(opts.claims, opts.origin, opts.subAccountId);
  const sub = opts.subAccountId;
  const registered = collect(ctx);
  if (opts.mode !== "blocks" || !opts.pageTree) for (const name of TREE_TOOLS) registered.delete(name);
  if (opts.mode !== "blocks") for (const name of SECTION_EMBEDS) registered.delete(name);
  for (const t of ownTools(ctx, sub)) registered.set(t.name, t);
  for (const name of PUBLISHING) {
    const t = registered.get(name);
    if (t) registered.set(name, { ...t, shape: { ...t.shape, ...confirmArg } });
  }

  const tools: AiChatTool[] = [...registered.values()].map((t) => ({ name: t.name, description: t.description, parameters: parameters(t.shape) }));
  const effects = newBuildEffects();

  const remember = async (pageIds: string[]) => {
    const fresh = pageIds.filter((id) => !effects.before.has(id));
    if (!fresh.length) return;
    const drafts = await ctx.as((tx) => readPageDrafts(tx, sub, fresh));
    for (const id of fresh) effects.before.set(id, drafts.get(id)?.content ?? null);
  };
  const created = (pageId: string, name: string) => {
    if (!effects.before.has(pageId)) effects.before.set(pageId, null);
    effects.touchedPageIds.add(pageId);
    effects.assets.push({ kind: "page", id: pageId, name });
  };
  const funnelPages = async (funnelId: string) => {
    const f = await ctx.as((tx) => getFunnel(tx, sub, funnelId));
    return new Map((f?.steps ?? []).filter((s) => s.pageId).map((s) => [s.pageId!, s.name]));
  };

  async function execute(call: { name: string; args: Record<string, unknown> }): Promise<ToolOutcome> {
    const t = registered.get(call.name);
    if (!t) return { content: `There is no tool named ${call.name}.`, isError: true };
    try {
      const schema = t.strict ? z.strictObject(t.shape) : z.object(t.shape);
      // The build's own account, whatever the model sends.
      const { sub_account_id: _ignored, ...given } = call.args;
      const args = schema.parse("sub_account_id" in t.shape ? { ...given, sub_account_id: sub } : given) as Record<string, unknown>;
      if (PUBLISHING.has(call.name)) {
        if (!opts.canPublish()) throw new UserFacingError("Publishing needs the person's go-ahead in a new message. Tell them what will go live and ask them to confirm.");
        delete args.person_confirmed;
      }
      const pageId = typeof args.page_id === "string" ? args.page_id : null;
      if (pageId && PAGE_WRITES.has(call.name)) await remember([pageId]);
      const funnelBefore = (call.name === "add_funnel_step" || call.name === "duplicate_funnel_step") && typeof args.funnel_id === "string" ? await funnelPages(args.funnel_id) : null;

      const result = (await t.run(args as never)) as Record<string, unknown> | null;
      const meta: Record<string, unknown> = {};
      const r = result ?? {};

      if (pageId && PAGE_WRITES.has(call.name)) {
        effects.touchedPageIds.add(pageId);
        meta.pageId = pageId;
      }
      // Forms made from the page's HTML (data-asr-form="auto") belong to this version too.
      for (const f of (Array.isArray(r.forms) ? r.forms : []) as { formId?: string | null; name?: string; created?: boolean }[]) {
        if (f.created && f.formId) {
          effects.assets.push({ kind: "form", id: f.formId, name: String(f.name ?? "Form") });
          meta.formId ??= f.formId;
        }
      }
      switch (call.name) {
        case "create_website_page":
        case "create_page":
          created(String(r.id), String(args.title));
          meta.pageId = r.id;
          break;
        case "create_form":
          effects.assets.push({ kind: "form", id: String(r.id), name: String(args.name) });
          meta.formId = r.id;
          break;
        case "create_calendar":
          if (r.created) effects.assets.push({ kind: "calendar", id: String(r.id), name: String(args.name) });
          meta.calendarId = r.id;
          break;
        case "create_product":
          if (r.created) effects.assets.push({ kind: "product", id: String(r.id), name: String(args.name) });
          meta.productId = r.id;
          break;
        case "create_funnel_from_template": {
          effects.assets.push({ kind: "funnel", id: String(r.id), name: String(args.name) });
          effects.funnelId = String(r.id);
          meta.funnelId = r.id;
          const steps = (r.steps as { name: string; pageId: string | null }[] | undefined) ?? [];
          for (const s of steps) if (s.pageId) created(s.pageId, s.name);
          if (steps[0]?.pageId) meta.pageId = steps[0].pageId;
          break;
        }
        case "add_funnel_step":
        case "duplicate_funnel_step": {
          const funnelId = String(args.funnel_id);
          effects.funnelId ??= funnelId;
          meta.funnelId = funnelId;
          const now = await funnelPages(funnelId);
          for (const [id, name] of now) {
            if (funnelBefore?.has(id) || id === pageId) continue;
            created(id, name);
            meta.pageId = id;
          }
          if (pageId) meta.pageId = pageId;
          break;
        }
        case "publish_funnel":
        case "publish_page":
          effects.published = true;
          break;
      }
      if (typeof args.funnel_id === "string") {
        effects.funnelId ??= args.funnel_id;
        meta.funnelId ??= args.funnel_id;
      }

      let content = JSON.stringify(result ?? { ok: true });
      if (content.length > MAX_TOOL_JSON) content = `${content.slice(0, MAX_TOOL_JSON)}… [cut: the reply was too long]`;
      return { content, summary: summarize(call.name, args, r), meta };
    } catch (error) {
      return { content: errorMessage(error), isError: true, summary: errorMessage(error) };
    }
  }

  return { tools, execute, effects, ctx };
}

/** A short line for the tool card in the chat. */
function summarize(name: string, args: Record<string, unknown>, r: Record<string, unknown>): string {
  const q = (v: unknown) => (typeof v === "string" && v ? ` "${v.slice(0, 60)}"` : "");
  switch (name) {
    case "create_website_page":
    case "create_page":
      return `Created page${q(args.title)}`;
    case "update_website_page":
      return "Rewrote the page";
    case "edit_page_html":
      return `Edited the page (${String(r.replaced ?? (args.edits as unknown[]).length)} change${(args.edits as unknown[]).length === 1 ? "" : "s"})`;
    case "update_section":
      return "Updated a section";
    case "update_page":
      return "Updated the page";
    case "create_form":
      return `Created form${q(args.name)}`;
    case "update_form":
      return "Updated the form";
    case "create_calendar":
      return `${r.created ? "Created" : "Updated"} calendar${q(args.name)}`;
    case "create_product":
      return `${r.created ? "Created" : "Updated"} product${q(args.name)}`;
    case "create_funnel_from_template":
      return `Created funnel${q(args.name)}`;
    case "add_funnel_step":
      return `Added a funnel step${q(args.name)}`;
    case "publish_funnel":
      return "Published the funnel";
    case "publish_page":
      return "Published the page";
    case "get_page_html":
      return args.search ? `Looked for${q(args.search)}` : "Read the page";
    default:
      return name.replace(/_/g, " ");
  }
}
