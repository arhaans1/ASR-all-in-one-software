import "server-only";
import {
  clientOrigins,
  getSubAccountAccess,
  isMemberBlocked,
  MEMBER_BLOCKED_MESSAGE,
  readPageDrafts,
  upgradeBuildPagesToTree,
  UserFacingError,
  getFunnel,
  newBuildEffects,
  type AiChatTool,
  type ToolOutcome,
} from "@asr/core";
import { catalogItem, NODE_TYPE_LABELS, nodeLabel } from "@asr/core/page-tree/catalog";
import type { PageNode } from "@asr/core/page-tree/types";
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
import { siteTools } from "../mcp/tools-sites";
import { trackingTools } from "../mcp/tools-tracking";

/**
 * The tools of Build with AI (docs/AI-BUILDER.md): the same MCP tools external AI apps use (so a build in the app and
 * one from Claude Code or ChatGPT make the same records the same way), bound to the signed-in person's verified claims
 * (row-level security applies, "log in as" included) and to the build's one client account.
 */

/** The app MCP tools a build may use (nothing that deletes, sends messages or changes account settings). */
export const BUILDER_TOOLS = [
  "get_brand_kit",
  "list_pages",
  "get_page",
  "create_website_page",
  "update_website_page",
  "update_page_details",
  "set_page_seo",
  "set_page_popup",
  "set_page_look",
  "set_funnel_look",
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
  // Websites: a set of pages with one home page, menu, footer and domain (docs/FUNNELS.md "Websites").
  "list_websites",
  "get_website",
  "create_website",
  "update_website",
  "add_page_to_website",
  "create_page_in_website",
  "set_page_in_menu",
  "publish_website",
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
  // New pictures made with the account's own OpenAI / xAI key (docs/AI-BUILDER.md "Images"), a few per turn.
  "generate_image",
  "get_custom_page_guide",
  "get_calendar_slots",
  "get_booking_form_snippet",
  // Targeted edits of custom HTML pages (find / replace) instead of rewriting them.
  "get_page_html",
  "edit_page_html",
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

type BuilderTool = (typeof BUILDER_TOOLS)[number];

/**
 * Tool groups a build loads when it needs them. Every model call sends the definition of every tool on offer (about
 * 40k tokens for all of them, paid on every step from the account's own AI key), so a build that changes one headline
 * doesn't carry the form, calendar and product schemas. A group is on offer from the first step when the person's
 * message mentions it (words), the build used it before or its target is a website; otherwise the model loads it with
 * load_tools. Tools in no group are always on offer.
 */
export const TOOL_GROUPS = {
  forms: {
    about: "forms: make, change and place forms and pop-ups on pages, contact custom fields",
    words: /\b(forms?|opt-?ins?|sign ?ups?|leads?|regist\w*|subscrib\w*|pop-?ups?|enquir\w*|inquir\w*|newsletter|waitlist|custom fields?)\b/i,
    tools: [
      "list_forms",
      "get_form",
      "create_form",
      "update_form",
      "add_form_to_funnel",
      "list_custom_fields",
      "create_custom_field",
      "create_form_from_spec",
      "embed_form",
      "set_page_popup",
      "list_page_popups",
      "set_page_popups",
    ],
  },
  calendars: {
    about: "booking calendars: make, change and place them on pages, free slots, booking form code",
    words: /\b(book\w*|calendars?|appointments?|schedul\w*|consultations?|slots?|(discovery|strategy|sales|intro) calls?)\b/i,
    tools: [
      "list_calendars",
      "get_calendar",
      "create_calendar",
      "update_calendar",
      "set_calendar_booking_questions",
      "create_calendar_quick",
      "embed_calendar",
      "get_calendar_slots",
      "get_booking_form_snippet",
    ],
  },
  products: {
    about: "products, prices and order forms (checkout)",
    words: /(\b(products?|pric\w*|checkout|orders?|buy\w*|purchas\w*|pay\w*|sell\w*|sales page|upsells?|downsells?|coupons?|inr|rs\.?)\b|₹)/i,
    tools: ["list_products", "create_product", "update_product", "embed_order_form"],
  },
  tracking: {
    about: "the account's tracking: Meta pixel and datasets, code on every page",
    words: /\b(pixel|tracking|analytics|conversions? api|capi|datasets?|gtm|google tag)\b/i,
    tools: ["get_tracking", "set_tracking", "list_meta_datasets"],
  },
  websites: {
    about: "websites: a set of pages with a home page, menu, footer and domain",
    words: /\b(websites?|site|menus?|navigation|nav ?bar|home ?page|footer|domain)\b/i,
    tools: ["list_websites", "get_website", "create_website", "update_website", "add_page_to_website", "create_page_in_website", "set_page_in_menu", "publish_website"],
  },
} satisfies Record<string, { about: string; words: RegExp; tools: BuilderTool[] }>;

export type ToolGroup = keyof typeof TOOL_GROUPS;
const GROUP_NAMES = Object.keys(TOOL_GROUPS) as ToolGroup[];
const GROUP_OF = new Map<string, ToolGroup>(GROUP_NAMES.flatMap((g) => TOOL_GROUPS[g].tools.map((t) => [t, g] as const)));

/** The groups on offer from a turn's first step: what the build used before, its target, and what the message asks for. */
export function startingGroups(hints: { text: string; calls: { name: string; args: Record<string, unknown> }[]; targetKind?: string | null }): Set<ToolGroup> {
  const out = new Set<ToolGroup>();
  for (const g of GROUP_NAMES) if (TOOL_GROUPS[g].words.test(hints.text)) out.add(g);
  if (hints.targetKind === "website") out.add("websites");
  for (const c of hints.calls) {
    const g = GROUP_OF.get(c.name);
    if (g) out.add(g);
    if (c.name === LOAD_TOOLS) for (const n of asGroups(c.args.groups)) out.add(n);
  }
  return out;
}

const LOAD_TOOLS = "load_tools";
const asGroups = (v: unknown): ToolGroup[] => (Array.isArray(v) ? v.filter((g): g is ToolGroup => typeof g === "string" && g in TOOL_GROUPS) : []);

type EditKind = "tree" | "html" | "sections";
/** How pages of this build change what they show (the hint after a repeated call). */
const HOW_TO_CHANGE: Record<EditKind, string> = {
  tree: "To change what a page shows (text, a picture, a button), read its blocks with get_page_tree (outline: true) and change the block with update_node (its node id and the props to change, e.g. imageUrl on a hero, split or image block).",
  html: "To change what a page shows, change its HTML with edit_page_html (find / replace).",
  sections: "To change what a section page shows, change the section with update_section (e.g. imageUrl on a hero, split or image section).",
};
/** What generate_image's result tells the model to do with the picture: making it doesn't put it on a page. */
const PUT_IMAGE_ON_PAGE: Record<EditKind, string> = {
  tree: 'The picture is in the Library, not on the page yet. Put it on the page: update_node with props { imageUrl: url } on the hero, split or image block (node ids from get_page_tree outline: true), or insert_node a "picture" element with props { src: url, alt }. Then check with get_page_tree.',
  html: 'The picture is in the Library, not on the page yet. Put it on the page with edit_page_html: an <img src="url" alt="…"> or a CSS background-image: url(url).',
  sections: "The picture is in the Library, not on the page yet. Put it on the page with update_section: imageUrl = url on the hero, split or image section.",
};

/** generate_image calls a turn may make: each is a paid image from the account's own key and can take a minute. */
export const IMAGES_PER_TURN = 4;

/** Page tree tools: only in blocks builds on accounts with the page builder. */
const TREE_TOOLS = new Set(["list_element_types", "get_page_tree", "insert_node", "update_node", "move_node", "duplicate_node", "remove_node"]);

/**
 * Section edits that rewrite a whole page or section: not offered where pages are a tree (the node tools change one
 * block), so the AI edits what was asked and the page stays selectable.
 */
const SECTION_EDITS = new Set(["update_page", "update_section"]);

/**
 * Tools for section and tree pages: blocks builds only (custom HTML pages wire forms and set their look in their own
 * code). set_page_look is how a tree build changes a page's colours and fonts, since update_page isn't offered there.
 */
const SECTION_EMBEDS = new Set(["embed_form", "list_page_popups", "set_page_popups", "embed_calendar", "embed_order_form", "set_page_look", "set_funnel_look"]);

/** Tools that go live: they need the person's go-ahead in the chat first (person_confirmed). */
const PUBLISHING = new Set(["publish_funnel", "publish_page", "publish_website"]);

/** Tools that change one page's draft (page_id): the page's draft before is kept for the version history. */
const PAGE_WRITES = new Set([
  "update_website_page",
  "edit_page_html",
  "update_page",
  "update_section",
  "set_page_seo",
  "set_page_popup",
  "update_page_details",
  "set_page_look",
  "insert_node",
  "update_node",
  "move_node",
  "duplicate_node",
  "remove_node",
  "embed_form",
  "set_page_popups",
  "embed_calendar",
  "embed_order_form",
  "create_form_from_spec",
]);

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
    audience: (id) => as((tx) => clientOrigins(tx, id, { preferred: origin })),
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
  for (const group of [
    pageTools,
    pageManageTools,
    engageTools,
    calendarTools,
    productTools,
    moreTools,
    trackingTools,
    crmTools,
    mediaTools,
    libraryTools,
    customPageTools,
    pageTreeTools,
    embedTools,
    siteTools,
  ])
    group(tool, ctx);
  const allowed = new Map<string, Registered>();
  for (const name of BUILDER_TOOLS) {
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
  person_confirmed: z.literal(true).describe("true only after the person confirmed in this chat, in a message after you told them exactly what will go live"),
};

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
export function buildTools(opts: {
  claims: UserClaims;
  origin: string;
  subAccountId: string;
  mode: "html" | "blocks";
  pageTree?: boolean;
  canPublish: () => boolean;
  /** The tool groups on offer from the start, the rest loaded with load_tools (startingGroups); default: every tool. */
  groups?: Iterable<ToolGroup>;
}) {
  const ctx = builderCtx(opts.claims, opts.origin, opts.subAccountId);
  const sub = opts.subAccountId;
  const registered = collect(ctx);
  const tree = opts.mode === "blocks" && !!opts.pageTree;
  if (!tree) for (const name of TREE_TOOLS) registered.delete(name);
  else for (const name of SECTION_EDITS) registered.delete(name);
  if (opts.mode !== "blocks") for (const name of SECTION_EMBEDS) registered.delete(name);
  for (const name of PUBLISHING) {
    const t = registered.get(name);
    if (t) registered.set(name, { ...t, shape: { ...t.shape, ...confirmArg } });
  }

  const defs: AiChatTool[] = [...registered.values()].map((t) => ({ name: t.name, description: t.description, parameters: parameters(t.shape) }));
  const deferred = opts.groups !== undefined;
  const loaded = new Set<ToolGroup>(opts.groups ?? GROUP_NAMES);
  const groupsHere = GROUP_NAMES.filter((g) => TOOL_GROUPS[g].tools.some((t) => registered.has(t)));
  const loadTool: AiChatTool = {
    name: LOAD_TOOLS,
    description: `More tools, loaded when this build needs them. If a tool you need isn't in your list, load its group first; loaded groups stay for the rest of the build. Groups: ${groupsHere
      .map((g) => `${g} (${TOOL_GROUPS[g].about}: ${TOOL_GROUPS[g].tools.filter((t) => registered.has(t)).join(", ")})`)
      .join("; ")}.`,
    parameters: { type: "object", properties: { groups: { type: "array", items: { type: "string", enum: groupsHere } } }, required: ["groups"] },
  };
  /** The tools on offer now (read before every model call): the core tools, the loaded groups, and load_tools. */
  const offered = (): AiChatTool[] => {
    const list = defs.filter((t) => {
      const g = GROUP_OF.get(t.name);
      return !g || loaded.has(g);
    });
    return deferred && groupsHere.some((g) => !loaded.has(g)) ? [...list, loadTool] : list;
  };
  const effects = newBuildEffects();

  const remember = async (pageIds: string[]) => {
    const fresh = pageIds.filter((id) => !effects.before.has(id));
    if (!fresh.length) return;
    const drafts = await ctx.as((tx) => readPageDrafts(tx, sub, fresh));
    for (const id of fresh) effects.before.set(id, drafts.get(id)?.content ?? null);
  };
  let madeInCall: string[] = [];
  let imagesMade = 0;
  let lastCall = "";
  let repeats = 0;
  const editKind: EditKind = tree ? "tree" : opts.mode === "html" ? "html" : "sections";
  const created = (pageId: string, name: string) => {
    madeInCall.push(pageId);
    if (!effects.before.has(pageId)) effects.before.set(pageId, null);
    effects.touchedPageIds.add(pageId);
    effects.assets.push({ kind: "page", id: pageId, name });
  };
  const funnelPages = async (funnelId: string) => {
    const f = await ctx.as((tx) => getFunnel(tx, sub, funnelId));
    return new Map((f?.steps ?? []).filter((s) => s.pageId).map((s) => [s.pageId!, s.name]));
  };

  async function execute(call: { name: string; args: Record<string, unknown> }): Promise<ToolOutcome> {
    if (call.name === LOAD_TOOLS && deferred) {
      const asked = asGroups(call.args.groups).filter((g) => groupsHere.includes(g));
      if (!asked.length) return { content: `Name one or more groups: ${groupsHere.join(", ")}.`, isError: true };
      for (const g of asked) loaded.add(g);
      const names = asked.flatMap((g) => TOOL_GROUPS[g].tools.filter((t) => registered.has(t)));
      return { content: `Loaded: ${names.join(", ")}. They are in your list from your next step.`, summary: `Got the ${listWords(asked)} tools ready` };
    }
    const t = registered.get(call.name);
    if (!t) return { content: `There is no tool named ${call.name}.`, isError: true };
    // The same call with the same arguments a third time in a row changes nothing: say so and point at the tool that
    // does what the model meant, instead of letting it loop until the step limit and then report a change it never made.
    const signature = `${call.name} ${JSON.stringify(call.args)}`;
    repeats = signature === lastCall ? repeats + 1 : 0;
    lastCall = signature;
    if (repeats >= 2) {
      return {
        content: `You've made this exact call (${call.name}, same arguments) ${repeats + 1} times in a row; it changes nothing more, so it wasn't run again. Don't repeat it. ${HOW_TO_CHANGE[editKind]} If you can't do what was asked, tell the person plainly instead of saying it's done.`,
        isError: true,
        summary: "Skipped a repeated step",
      };
    }
    if (call.name === "generate_image" && ++imagesMade > IMAGES_PER_TURN) {
      return {
        content: `That's ${IMAGES_PER_TURN} new images this turn, the most per turn (each one is paid from the account's AI key). Use the ones made, or pictures from the Library, and tell the person they can ask for more.`,
        isError: true,
      };
    }
    // A tool of a group not loaded yet still runs (the model knew its name); its group is on offer from the next step.
    const group = GROUP_OF.get(call.name);
    if (group) loaded.add(group);
    madeInCall = [];
    try {
      const schema = t.strict ? z.strictObject(t.shape) : z.object(t.shape);
      // The build's own account, whatever the model sends.
      const { sub_account_id: _ignored, ...given } = call.args;
      const args = schema.parse("sub_account_id" in t.shape ? { ...given, sub_account_id: sub } : given) as Record<string, unknown>;
      if (PUBLISHING.has(call.name)) {
        if (!opts.canPublish()) throw new UserFacingError("Publishing needs the person's go-ahead in a new message. Tell them what will go live and ask them to confirm.");
        delete args.person_confirmed;
      }
      // set_page_look with only page_id (set_funnel_look with only funnel_id) reads the look: no change to record.
      const lookRead = isLookRead(call.name, args);
      // set_funnel_look changes every section page of the funnel: each one's draft before is kept for the history.
      // (Website (HTML) pages keep their own design, so they aren't counted as changed.)
      let funnelLook = call.name === "set_funnel_look" && !lookRead ? [...(await funnelPages(String(args.funnel_id))).keys()] : [];
      if (funnelLook.length) {
        await remember(funnelLook);
        funnelLook = funnelLook.filter((id) => typeof (effects.before.get(id) as { html?: unknown } | null | undefined)?.html !== "string");
      }
      const pageId = typeof args.page_id === "string" ? args.page_id : null;
      const writes = !!pageId && PAGE_WRITES.has(call.name) && !lookRead;
      if (writes) await remember([pageId!]);
      const funnelBefore = (call.name === "add_funnel_step" || call.name === "duplicate_funnel_step") && typeof args.funnel_id === "string" ? await funnelPages(args.funnel_id) : null;

      const result = (await t.run(args as never)) as Record<string, unknown> | null;
      const meta: Record<string, unknown> = {};
      const r = result ?? {};

      for (const id of funnelLook) effects.touchedPageIds.add(id);
      if (funnelLook[0]) meta.pageId = funnelLook[0];
      if (writes) {
        effects.touchedPageIds.add(pageId!);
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
        case "create_website":
          effects.assets.push({ kind: "website", id: String(r.id), name: String(args.name) });
          effects.websiteId = String(r.id);
          break;
        case "create_page_in_website":
          created(String(r.id), String(args.title));
          meta.pageId = r.id;
          break;
        case "publish_funnel":
        case "publish_page":
        case "publish_website":
          effects.published = true;
          break;
      }
      if (typeof args.website_id === "string" || (call.name === "create_website" && r.id)) {
        const websiteId = typeof args.website_id === "string" ? args.website_id : String(r.id);
        effects.websiteId ??= websiteId;
        meta.websiteId = websiteId;
      }
      if (typeof args.funnel_id === "string") {
        effects.funnelId ??= args.funnel_id;
        meta.funnelId ??= args.funnel_id;
      }

      // On the page builder, pages made with sections are stored as a tree right away (each section a block).
      let upgraded: string[] = [];
      if (tree && madeInCall.length) upgraded = await ctx.as((tx) => upgradeBuildPagesToTree(tx, sub, madeInCall));
      let content = JSON.stringify(
        upgraded.length
          ? { ...(result ?? {}), pageTree: "Stored as a page tree: read it with get_page_tree (outline: true) and change blocks with update_node." }
          : call.name === "generate_image"
            ? { ...(result ?? {}), next: PUT_IMAGE_ON_PAGE[editKind] }
            : (result ?? { ok: true }),
      );
      if (content.length > MAX_TOOL_JSON) content = `${content.slice(0, MAX_TOOL_JSON)}… [cut: the reply was too long]`;
      return { content, summary: summarize(call.name, args, r), meta };
    } catch (error) {
      return { content: errorMessage(error), isError: true, summary: errorMessage(error) };
    }
  }

  return {
    /** The tools on offer now: it grows as groups load, so read it before every model call. */
    get tools() {
      return offered();
    },
    execute,
    effects,
    ctx,
  };
}

/** "forms", "forms and calendars", "forms, calendars and products". */
function listWords(words: string[]): string {
  return words.length < 2 ? words.join("") : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

/** set_page_look / set_funnel_look called with only the page or funnel: a read of the look, not a change. */
function isLookRead(name: string, args: Record<string, unknown>): boolean {
  const id = name === "set_page_look" ? "page_id" : name === "set_funnel_look" ? "funnel_id" : null;
  return !!id && Object.keys(args).every((k) => k === id || k === "sub_account_id");
}

/** A short line for the tool card in the chat. */
/** What insert_node added, for the chat card: the library element's name, a node's type, or a saved or global section. */
function insertedLabel(args: Record<string, unknown>): string {
  if (args.template_id) return "a saved section";
  if (args.global_id) return "a global section";
  const node = args.node as { type?: unknown } | undefined;
  const label = typeof args.element === "string" ? catalogItem(args.element)?.label : typeof node?.type === "string" ? NODE_TYPE_LABELS[node.type] : undefined;
  if (!label) return "a block";
  const word = lowerLabel(label);
  return `${/^[aeiou]/i.test(word) ? "an" : "a"} ${word}`;
}

/** "Image and text" → "image and text"; "FAQ" stays. */
const lowerLabel = (label: string) => label.replace(/^[A-Z](?![A-Z])/, (c) => c.toLowerCase());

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
    case "set_page_look":
      return isLookRead(name, args) ? "Read the page's look" : "Changed the page's look";
    case "set_funnel_look":
      return isLookRead(name, args) ? "Read the funnel's look" : "Changed the funnel's look";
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
    case "create_website":
      return `Created website${q(args.name)}`;
    case "add_page_to_website":
      return `Added ${(args.page_ids as unknown[]).length === 1 ? "a page" : `${(args.page_ids as unknown[]).length} pages`} to the website`;
    case "create_page_in_website":
      return `Added page${q(args.title)} to the website`;
    case "update_website":
      return "Updated the website";
    case "publish_website":
      return "Published the website";
    case "generate_image":
      return `Made an image${q(args.name || args.prompt)}`;
    case "get_page_html":
      return args.search ? `Looked for${q(args.search)}` : "Read the page";
    case "get_page_tree":
      return args.node_id ? "Read part of the page" : "Read the page";
    case "list_element_types":
      return "Looked at the blocks it can add";
    case "insert_node":
      return `Added ${insertedLabel(args)}`;
    case "update_node": {
      const n = r.node as PageNode | undefined;
      if (!n) return "Changed a block";
      return n.name ? `Changed${q(n.name)}` : `Changed the ${lowerLabel(nodeLabel(n))}`;
    }
    case "move_node":
      return "Moved a block";
    case "duplicate_node":
      return "Copied a block";
    case "remove_node":
      return "Removed a block";
    default:
      return name.replace(/_/g, " ");
  }
}
