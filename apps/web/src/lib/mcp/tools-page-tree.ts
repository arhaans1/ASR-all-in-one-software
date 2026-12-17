import "server-only";
import { bookingLookSchema, changePageTree, createGlobalNode, deleteSectionTemplate, getPageTree, globalNodeCopy, pagePlace, setPageCustomCss, setPageLook, listSectionTemplates, renameSectionTemplate, savePageTree, saveSectionTemplate, sectionSchema, sectionTemplateCopy, SECTION_LABELS, UserFacingError } from "@asr/core";
import { CATALOG_CATEGORIES, ELEMENT_CATALOG, NODE_TYPE_LABELS, nodeLabel } from "@asr/core/page-tree/catalog";
import { NATIVE_PROPS, nodeStyleSchema } from "@asr/core/page-tree/native";
import {
  clearNodeOverride,
  createFromCatalog,
  createNode,
  duplicateNode,
  duplicateNodes,
  findNode,
  insertNode,
  locateNode,
  moveNode,
  moveNodes,
  nodeLook,
  pasteNodeLook,
  removeNode,
  removeNodes,
  renameNode,
  setNodeCss,
  setNodeGate,
  setNodeHidden,
  updateNodeProps,
  walkTree,
  type NodeInput,
  type NodeLook,
} from "@asr/core/page-tree/ops";
import { richTextToPlain } from "@asr/core/page-tree/rich-text";
import type { PageNode } from "@asr/core/page-tree/types";
import { z } from "zod";
import { requireModuleAccess } from "./access";
import { subArg, type McpCtx, type ToolFn } from "./context";

/**
 * The page builder's tree (content v2; docs/FUNNELS.md "Page builder", docs/MCP-TOOLS.md "Page builder"): read a page as
 * a tree of sections, rows, columns and elements, and change it node by node, per device. Everything runs as the person
 * (RLS) through the shared ops in @asr/core/page-tree, so the editor, the AI builder and these tools agree.
 */

const device = z.enum(["desktop", "tablet", "mobile"]);
const nodeInput: z.ZodType<NodeInput> = z.lazy(() =>
  z.object({
    id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/).optional().describe("Leave out: a new id is made"),
    type: z.string().min(1).max(40).describe("A node type from list_element_types (section, row, column, tab_group, tab, accordion, accordion_item, heading, paragraph, button, picture, video_embed, list, icon, spacer, or a block type such as hero or form)"),
    props: z.record(z.string(), z.unknown()).optional(),
    children: z.array(nodeInput).max(200).optional(),
    responsive: z.object({ tablet: z.record(z.string(), z.unknown()).optional(), mobile: z.record(z.string(), z.unknown()).optional() }).optional(),
    hidden: z.object({ desktop: z.boolean().optional(), tablet: z.boolean().optional(), mobile: z.boolean().optional() }).optional(),
    name: z.string().max(80).optional(),
    hideUntilVideoUnlocks: z.boolean().optional().describe("true: kept off the page until the visitor's locked video (vsl_watch) unlocks"),
  }),
);

const gateArg = z
  .boolean()
  .optional()
  .describe(
    "true: hide it (and everything inside it) until the page's locked video (vsl_watch) unlocks for the visitor; false shows it always. While locked the server leaves its words, links and data out of the page entirely; once the watch time is reached it appears in place without a reload. Not for the vsl_watch block itself.",
  );

/** A short line of a node's own words (Layers, outlines). */
function snippet(n: PageNode): string | null {
  const p = n.props;
  const text = typeof p.text === "string" ? p.text : typeof p.label === "string" ? p.label : typeof p.html === "string" ? richTextToPlain(p.html) : typeof p.heading === "string" ? p.heading : null;
  return text ? text.replace(/\s+/g, " ").slice(0, 80) : null;
}

/** The tree in a few tokens: one line per node, indented. */
export function treeOutline(root: PageNode[]): { id: string; type: string; label: string; depth: number; text?: string; hidden?: string[]; overrides?: string[]; globalId?: string }[] {
  const out: ReturnType<typeof treeOutline> = [];
  walkTree(root, (n, _p, depth) => {
    const text = snippet(n);
    const hidden = n.hidden ? Object.keys(n.hidden) : [];
    const overrides = n.responsive ? Object.keys(n.responsive) : [];
    out.push({ id: n.id, type: n.type, label: nodeLabel(n), depth, ...(text ? { text } : {}), ...(hidden.length ? { hidden } : {}), ...(overrides.length ? { overrides } : {}), ...(n.globalId ? { globalId: n.globalId } : {}) });
  });
  return out;
}

const jsonSchema = (s: z.ZodType) => z.toJSONSchema(s, { io: "input", unrepresentable: "any" });

export function pageTreeTools(tool: ToolFn, ctx: McpCtx) {
  const editorUrl = (sub: string, pageId: string) => `${ctx.origin}/s/${sub}/pages/${pageId}`;
  const writable = async (sub?: string) => {
    const a = await ctx.account(sub);
    requireModuleAccess(a, "funnels");
    return a.scope.subAccountId;
  };
  /** Runs one change on a page's tree and saves it; answers with the outline and the editor link. */
  const change = async <T extends PageNode[] | { root: PageNode[]; id: string }>(sub: string, pageId: string, fn: (root: PageNode[]) => T) => {
    const { root, result } = await ctx.as((tx) => changePageTree(tx, sub, pageId, fn));
    return { root, result, editorUrl: editorUrl(sub, pageId) };
  };

  tool(
    "list_element_types",
    "The page builder's elements (GHL-style: sections, rows, columns and elements) for get_page_tree / insert_node: the library (key, label, category, what it makes), each node type's props as JSON Schema, the style props every native node has (each can differ per device), and where each node type may go. Blocks are the ready-made sections (list_section_types) used as elements.",
    { type: z.string().max(40).optional().describe("Only this node type's props (e.g. button, hero)") },
    async ({ type }) => {
      const nativeTypes = Object.keys(NATIVE_PROPS);
      const blockSchemas = Object.fromEntries(sectionSchema.options.map((o) => [o.shape.type.value, o]));
      if (type) {
        if (NATIVE_PROPS[type as keyof typeof NATIVE_PROPS]) return { type, label: NODE_TYPE_LABELS[type], props: jsonSchema(NATIVE_PROPS[type as keyof typeof NATIVE_PROPS]) };
        if (blockSchemas[type]) return { type, label: SECTION_LABELS[type as keyof typeof SECTION_LABELS], block: true, props: jsonSchema(blockSchemas[type]!), extraProps: { tone: "soft | brand | dark | light", events: "Meta events its buttons fire, keyed by the button's path" } };
        throw new UserFacingError(`There's no node type "${type}". Call list_element_types without a type to see them all.`);
      }
      return {
        hierarchy:
          "The page (root) holds sections and blocks. A section holds rows, tab groups, elements and blocks; a row holds columns; a column holds rows, tab groups, elements and blocks. A tab_group (the Tabs element, library key \"tabs\") holds up to 8 tabs; a tab is one panel, named by its label prop, and holds rows, elements and blocks (not another tab_group or accordion). An accordion (library key \"accordion\") holds up to 20 accordion_items: each has a title, opens to show its rows, elements and blocks, and can be open when the page loads (open: true); exclusive: true on the accordion keeps one item open at a time. insert_node wraps an element put at the top of the page in a section, row and column, and an element put straight in a tab_group or accordion in a new tab or item.",
        categories: CATALOG_CATEGORIES,
        library: ELEMENT_CATALOG.map((c) => {
          const t = c.template();
          return { key: c.key, label: c.label, category: c.category, description: c.description, makes: t.type };
        }),
        nodeTypes: nativeTypes.map((t) => ({ type: t, label: NODE_TYPE_LABELS[t], props: jsonSchema(NATIVE_PROPS[t as keyof typeof NATIVE_PROPS]) })),
        blockTypes: Object.keys(blockSchemas).map((t) => ({ type: t, label: SECTION_LABELS[t as keyof typeof SECTION_LABELS] })),
        style: jsonSchema(nodeStyleSchema),
        devices: "desktop (the props), tablet (≤ 1023 px: applies to phones too) and mobile (≤ 767 px). Per-device changes hold only what differs; style merges key by key.",
        elementCss:
          'Every node can have CSS of its own (update_node css; get_page_tree returns it as the node\'s "css"): drawn inside its class\'s rule (.n-<id> { … }, CSS nesting) on the builder\'s canvas, previews and the live page alike. Declarations style the node itself; nested rules style what\'s inside it: "& h2 { … }", "&:hover { … }", "& .asr-bk-times::-webkit-scrollbar-thumb { … }", "@media (max-width: 767px) { … }". At most 5,000 characters, braces balanced; it loads nothing (no url(), image-set(), @import, @font-face, < or backslashes). The page-wide CSS is set_page_look custom_css. Neither needs the custom code permission (that is only for head / body code: scripts).',
        bookingLook: {
          about:
            'A booking block\'s own look: its props.look (update_node props { look: { … } }; per device with device; null removes a key). Unset keys keep the theme-matched default: a thin, rounded scrollbar in the calendar colour on a clear track, the brand colour for the chosen day and buttons. Colours #rrggbb, #rrggbbaa, "transparent" or "brand"; sizes px. Its parts also have classes for CSS: .asr-bk (the calendar), .asr-bk-card, .asr-bk-head, .asr-bk-heading, .asr-bk-sub, .asr-bk-info, .asr-bk-steps, .asr-bk-step, .asr-bk-step-on, .asr-bk-step-n, .asr-bk-month, .asr-bk-day (aria-pressed="true" when chosen), .asr-bk-times (the scrolling list), .asr-bk-slot, .asr-bk-form, .asr-bk-input, .asr-bk-btn, .asr-bk-done, .asr-bk-tz.',
          props: jsonSchema(bookingLookSchema),
        },
        notes:
          'Colours are #rrggbb, #rrggbbaa, "transparent" or "brand" (the page\'s brand colour). padding and margin are [top, right, bottom, left] in px. Links: https://…, "#anchor", "#popup" (the page\'s pop-up), "#popup:<form id>", "/path", tel: or mailto:. Paragraph html allows <p> <strong> <em> <u> <s> <a href> <ul> <ol> <li> <br> <h2>-<h4> <blockquote>. Use only facts from get_brand_kit or the user.',
      };
    },
    { readOnly: true },
  );

  tool(
    "get_page_tree",
    "A section page as the page builder's tree (content v2): every node with its id, type, props, children, per-device changes (responsive), per-device hiding and hideUntilVideoUnlocks (shown only once the page's locked video unlocks). v1 pages come back upgraded (each section a block) and are stored as v2 on their next change. outline: true gives one short line per node instead (fewer tokens); node_id: only that part of the page. place: the page's funnel (with the step showing it and the funnel's pages in step order) or website (with its pages), or null.",
    { ...subArg, page_id: z.uuid(), outline: z.boolean().optional(), node_id: z.string().max(64).optional() },
    async ({ sub_account_id, page_id, outline, node_id }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const [page, place] = await ctx.as(async (tx) => {
        const p = await getPageTree(tx, sub, page_id);
        return [p, p ? await pagePlace(tx, sub, page_id) : null] as const;
      });
      if (!page) throw new UserFacingError("No page with that id.");
      let root = page.content.root;
      if (node_id) {
        const n = findNode(root, node_id);
        if (!n) throw new UserFacingError(`There's no node "${node_id}" on the page.`);
        root = [n];
      }
      const { theme, seo, popup } = page.content;
      return {
        id: page.id,
        title: page.title,
        slug: page.slug,
        version: 2,
        ...(page.upgraded ? { upgradedFromSections: true } : {}),
        status: page.publishedAt ? (page.liveInSync ? "live" : "live, with unpublished edits") : "draft",
        theme,
        seo,
        popup: popup ?? null,
        ...(outline ? { outline: treeOutline(root) } : { root }),
        ...(page.contentIssues.length ? { contentIssues: page.contentIssues } : {}),
        // Its funnel (in step order) or website, with that place's other pages.
        place,
        editorUrl: editorUrl(sub, page.id),
      };
    },
    { readOnly: true },
  );

  tool(
    "insert_node",
    'Add to a section page\'s draft: a library element by key (element, e.g. "section", "columns-2", "headline", "button", "image", "form", "block:hero"; see list_element_types) or a node you describe (node: { type, props, children }, ids are made). parent_id: the section, row, column, tab_group, tab, accordion or accordion_item to put it in (null or left out: the top of the page; an element there is wrapped in a section, row and column; one put in a tab_group or accordion gets a new tab or item). index: its place among the parent\'s children (0 = first; default the end). template_id: a saved section (list_section_templates) instead, copied with new ids. global_id: a global section made from the page builder\'s own parts (list_global_sections, the ones with an outline) instead, added as a linked copy. props given with element are applied on top of its defaults. Returns the new node\'s id and the page outline. Publish the page to make it live.',
    {
      ...subArg,
      page_id: z.uuid(),
      parent_id: z.string().max(64).nullable().optional(),
      index: z.number().int().min(0).optional(),
      element: z.string().max(60).optional(),
      node: nodeInput.optional(),
      template_id: z.uuid().optional().describe("A saved section's id (list_section_templates)"),
      global_id: z.uuid().optional().describe("A global section's id (list_global_sections, one with an outline): a linked copy"),
      props: z.record(z.string(), z.unknown()).optional().describe("With element: props to set on the new node (style merges)"),
      hide_until_video_unlocks: gateArg,
    },
    async ({ sub_account_id, page_id, parent_id, index, element, node, template_id, global_id, props, hide_until_video_unlocks }) => {
      const sub = await writable(sub_account_id);
      if ([element, node, template_id, global_id].filter(Boolean).length !== 1) throw new UserFacingError("Give one of element (a library key), node, template_id or global_id.");
      let made: PageNode;
      try {
        made = global_id
          ? await ctx.as((tx) => globalNodeCopy(tx, sub, global_id))
          : template_id
            ? await ctx.as((tx) => sectionTemplateCopy(tx, sub, template_id))
            : element ? createFromCatalog(element) : createNode(node!, { freshIds: true });
      } catch (e) {
        if (e instanceof UserFacingError) throw e;
        throw new UserFacingError((e as Error).message);
      }
      if (props && element) made = updateNodeProps([made], made.id, props)[0]!;
      if (hide_until_video_unlocks !== undefined) {
        if (hide_until_video_unlocks && made.type === "vsl_watch") throw new UserFacingError("The locked video itself can't be hidden until it unlocks.");
        made = setNodeGate([made], made.id, hide_until_video_unlocks)[0]!;
      }
      const { root, result, editorUrl } = await change(sub, page_id, (r) => insertNode(r, { parentId: parent_id ?? null, index, node: made }));
      const found = locateNode(root, result.id);
      // Ids inside it (a section's row and column), so the next call can fill them.
      const inside: { id: string; type: string }[] = [];
      if (found) walkTree([found.node], (n) => void (n.id !== found.node.id && inside.push({ id: n.id, type: n.type })));
      const top = locateNode(root, result.id)?.ancestors[0]?.id ?? result.id;
      return { ok: true, nodeId: result.id, ...(top !== result.id ? { wrappedIn: top } : {}), ...(inside.length ? { inside } : {}), outline: treeOutline(root), editorUrl };
    },
  );

  tool(
    "list_section_templates",
    "The account's saved sections (docs/FUNNELS.md \"Saved sections\"): parts of pages (sections, rows, columns, elements or ready-made blocks) saved under a name to copy onto pages with insert_node template_id. Copies are the page's own; to change a part on many pages at once use global sections (list_global_sections). Rename or delete one with rename_section_template / delete_section_template.",
    { ...subArg },
    async ({ sub_account_id }) => {
      const sub = await writable(sub_account_id);
      const list = await ctx.as((tx) => listSectionTemplates(tx, sub));
      return list.map((t) => ({ id: t.id, name: t.name, type: t.type, label: t.label, outline: treeOutline([t.node]) }));
    },
    { readOnly: true },
  );

  tool(
    "save_section_template",
    "Save one part of a section page (node_id from get_page_tree: a section, row, column, element or block) as a saved section under a name, like Save as template in the page builder, to copy onto other pages later (insert_node template_id). The page itself doesn't change. Links to global sections inside it are dropped.",
    { ...subArg, page_id: z.uuid(), node_id: z.string().min(1).max(64), name: z.string().trim().min(1).max(80) },
    async ({ sub_account_id, page_id, node_id, name }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      const saved = await ctx.as(async (tx) => {
        const page = await getPageTree(tx, a.scope.subAccountId, page_id);
        if (!page) throw new UserFacingError("No page with that id.");
        const n = findNode(page.content.root, node_id);
        if (!n) throw new UserFacingError(`There's no node "${node_id}" on the page.`);
        return saveSectionTemplate(tx, a.scope, name, n);
      });
      return { ok: true, templateId: saved.id, name: saved.name, type: saved.type };
    },
  );

  tool(
    "make_node_global",
    "Make one part of a section page (node_id from get_page_tree: a section, row, column, element or ready-made block) a global section under a name, like Make global in the page builder: the page's part becomes a linked copy, and copies added to other pages (insert_node global_id; update_section's global_section_id for blocks) stay the same everywhere. Editing any copy and saving changes the others' drafts; their live pages change when each is published. Global sections inside it become its own parts.",
    { ...subArg, page_id: z.uuid(), node_id: z.string().min(1).max(64), name: z.string().trim().min(1).max(80) },
    async ({ sub_account_id, page_id, node_id, name }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      const id = await ctx.as(async (tx) => {
        // A v1 page is stored as a tree first (its part ids are kept).
        const page = await getPageTree(tx, a.scope.subAccountId, page_id);
        if (!page) throw new UserFacingError("No page with that id.");
        if (!findNode(page.content.root, node_id)) throw new UserFacingError(`There's no node "${node_id}" on the page.`);
        if (page.upgraded) await savePageTree(tx, a.scope.subAccountId, page_id, page.content.root);
        return createGlobalNode(tx, a.scope, page_id, node_id, name);
      });
      return { ok: true, globalId: id, name };
    },
  );

  tool(
    "rename_section_template",
    "Rename a saved section (list_section_templates).",
    { ...subArg, template_id: z.uuid(), name: z.string().trim().min(1).max(80) },
    async ({ sub_account_id, template_id, name }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      await ctx.as((tx) => renameSectionTemplate(tx, a.scope.subAccountId, template_id, name));
      return { ok: true };
    },
  );

  tool(
    "delete_section_template",
    "Delete a saved section (list_section_templates). Pages it was added to keep their copies (they were never linked). Only when the user asks.",
    { ...subArg, template_id: z.uuid() },
    async ({ sub_account_id, template_id }) => {
      const a = await ctx.account(sub_account_id);
      requireModuleAccess(a, "funnels");
      await ctx.as((tx) => deleteSectionTemplate(tx, a.scope.subAccountId, template_id));
      return { ok: true };
    },
    { destructive: true },
  );

  tool(
    "update_node",
    'Change one node of a section page\'s draft. props: the props to change (style, attrs and a booking block\'s look merge key by key; null removes a key). device: "tablet" or "mobile" makes the change on that device only (e.g. a smaller headline on phones); default desktop, which every device shows unless it changes it. replace: true sets the desktop props to exactly props. hidden: show or hide it per device, e.g. { mobile: true }. name: its name in Layers ("" resets). css: the node\'s own CSS, scoped to it ("" or null removes it; see list_element_types elementCss), e.g. a booking block\'s "& .asr-bk-times::-webkit-scrollbar-thumb { background: #b2f64d }". A booking block\'s look (scrollbar, time buttons, days, card, font, steps, buttons) is props.look (list_element_types bookingLook). A video\'s border and glow (video_embed, and the video and vsl_watch blocks): props border: true, glow: true (a soft glow in the same colour), borderColor ("brand", the default, follows the page\'s brand colour; or "#f97316"), borderWidth (1 to 12 px, default 2); they follow the player\'s corner radius on every screen size, e.g. { "border": true, "glow": true }. detach: true makes a copy of a global section (a node with a globalId) the page\'s own, so it no longer changes with the others. clear_overrides: per-device changes to drop, e.g. ["style.fontSize"] or ["look.accent"] (with device). hide_until_video_unlocks: true keeps the node off the live page until the page\'s locked video (vsl_watch) unlocks for the visitor, then shows it in place without a reload (false: always shown). A vsl_watch block\'s props.unlockButtonHtml is your own Book button (HTML and CSS, {href} for the booking link; see update_paid_vsl_funnel). Publish the page to make it live: the live page and preview links draw exactly what the builder shows.',
    {
      ...subArg,
      page_id: z.uuid(),
      node_id: z.string().min(1).max(64),
      props: z.record(z.string(), z.unknown()).optional(),
      device: device.optional(),
      replace: z.boolean().optional(),
      hidden: z.object({ desktop: z.boolean().optional(), tablet: z.boolean().optional(), mobile: z.boolean().optional() }).optional(),
      name: z.string().max(80).optional(),
      css: z.string().max(5_000).nullable().optional().describe('The node\'s own CSS ("" or null removes it)'),
      clear_overrides: z.array(z.string().max(60)).max(40).optional(),
      detach: z.boolean().optional().describe("true: unlink this copy from its global section"),
      hide_until_video_unlocks: gateArg,
    },
    async ({ sub_account_id, page_id, node_id, props, device: d, replace, hidden, name, css, clear_overrides, detach, hide_until_video_unlocks }) => {
      const sub = await writable(sub_account_id);
      if (!props && !hidden && name === undefined && css === undefined && !clear_overrides?.length && !detach && hide_until_video_unlocks === undefined) throw new UserFacingError("Give props, hidden, name, css, clear_overrides, detach or hide_until_video_unlocks to change.");
      if (clear_overrides?.length && (d === undefined || d === "desktop")) throw new UserFacingError('clear_overrides needs device "tablet" or "mobile".');
      const { root, editorUrl } = await change(sub, page_id, (r) => {
        let next = r;
        if (props) next = updateNodeProps(next, node_id, props, { device: d, replace });
        for (const key of clear_overrides ?? []) next = clearNodeOverride(next, node_id, d as "tablet" | "mobile", key);
        for (const [dev, v] of Object.entries(hidden ?? {})) if (typeof v === "boolean") next = setNodeHidden(next, node_id, dev as z.infer<typeof device>, v);
        if (name !== undefined) next = renameNode(next, node_id, name);
        if (css !== undefined) next = setNodeCss(next, node_id, css ?? "");
        if (hide_until_video_unlocks !== undefined) {
          if (hide_until_video_unlocks && findNode(next, node_id)?.type === "vsl_watch") throw new UserFacingError("The locked video itself can't be hidden until it unlocks.");
          next = setNodeGate(next, node_id, hide_until_video_unlocks);
        }
        if (detach) {
          // Unlinked before saving, so changes made in the same call stay this page's own.
          next = structuredClone(next);
          const n = findNode(next, node_id);
          if (n && !n.globalId) throw new UserFacingError("That node isn't a copy of a global section (no globalId).");
          if (n) delete n.globalId;
        }
        if (!findNode(next, node_id)) throw new UserFacingError(`There's no node "${node_id}" on the page.`);
        return next;
      });
      return { ok: true, node: findNode(root, node_id), editorUrl };
    },
  );

  tool(
    "move_node",
    "Move a node of a section page's draft: into parent_id (a section, row, column, tab_group, tab, accordion or accordion_item; null: the top of the page) at index (0 = first; default the end), counted without the node itself. Sections and blocks can go at the top; elements in sections, columns or tabs; columns only in rows; tabs only in tab groups (at most 8); accordion items only in accordions (at most 20). node_ids instead: move several together, in page order, like dragging the builder's selection (one change; index counted without them; a part inside another listed one goes with it).",
    { ...subArg, page_id: z.uuid(), node_id: z.string().min(1).max(64).optional(), node_ids: z.array(z.string().min(1).max(64)).min(1).max(50).optional(), parent_id: z.string().max(64).nullable(), index: z.number().int().min(0).optional() },
    async ({ sub_account_id, page_id, node_id, node_ids, parent_id, index }) => {
      const sub = await writable(sub_account_id);
      if (!node_id === !node_ids) throw new UserFacingError("Give node_id or node_ids.");
      const to = { parentId: parent_id, index };
      const { root, editorUrl } = await change(sub, page_id, (r) => (node_ids ? moveNodes(r, node_ids, to) : moveNode(r, node_id!, to)));
      return { ok: true, outline: treeOutline(root), editorUrl };
    },
  );

  tool(
    "duplicate_node",
    "Copy a node (and everything inside it) right after itself, with new ids. A copy of a global section is the page's own (not linked). Returns the copy's id. node_ids instead: copy several at once, like the builder's selection (one change; a part inside another listed one is copied with it); copies maps each id to its copy's.",
    { ...subArg, page_id: z.uuid(), node_id: z.string().min(1).max(64).optional(), node_ids: z.array(z.string().min(1).max(64)).min(1).max(50).optional() },
    async ({ sub_account_id, page_id, node_id, node_ids }) => {
      const sub = await writable(sub_account_id);
      if (!node_id === !node_ids) throw new UserFacingError("Give node_id or node_ids.");
      if (node_ids) {
        let copies: Record<string, string> = {};
        const { root, editorUrl } = await change(sub, page_id, (r) => {
          const res = duplicateNodes(r, node_ids);
          copies = res.ids;
          return res.root;
        });
        return { ok: true, copies, outline: treeOutline(root), editorUrl };
      }
      const { root, result, editorUrl } = await change(sub, page_id, (r) => duplicateNode(r, node_id!));
      return { ok: true, nodeId: result.id, outline: treeOutline(root), editorUrl };
    },
  );

  tool(
    "copy_node_style",
    "Copy one part's look onto other parts, like the builder's Copy style / Paste style (Ctrl+Alt+C / V): each target's style and its tablet and mobile style changes become the source's (none where the source has none); their words, links and other settings stay. from_page_id: take the look from a part on another page of this account (default: the same page). Style keys a target can't use are left out. Changes the draft; publish the page to make it live.",
    {
      ...subArg,
      page_id: z.uuid().describe("The page whose parts take the look"),
      from_node_id: z.string().min(1).max(64).describe("The part whose look is copied"),
      to_node_ids: z.array(z.string().min(1).max(64)).min(1).max(50).describe("The parts that take it"),
      from_page_id: z.uuid().optional().describe("The page of from_node_id, when it isn't page_id"),
    },
    async ({ sub_account_id, page_id, from_node_id, to_node_ids, from_page_id }) => {
      const sub = await writable(sub_account_id);
      let look: NodeLook | null = null;
      if (from_page_id && from_page_id !== page_id) {
        const source = await ctx.as((tx) => getPageTree(tx, sub, from_page_id));
        if (!source) throw new UserFacingError("No page with that from_page_id.");
        const n = findNode(source.content.root, from_node_id);
        if (!n) throw new UserFacingError(`There's no node "${from_node_id}" on page ${from_page_id}.`);
        look = nodeLook(n);
      }
      const targets = [...new Set(to_node_ids)];
      const { root, editorUrl } = await change(sub, page_id, (r) => {
        if (!look) {
          const n = findNode(r, from_node_id);
          if (!n) throw new UserFacingError(`There's no node "${from_node_id}" on the page.`);
          look = nodeLook(n);
        }
        let next = r;
        for (const id of targets) next = pasteNodeLook(next, id, look);
        return next;
      });
      return { ok: true, look, nodes: targets.map((id) => findNode(root, id)), editorUrl };
    },
  );

  tool(
    "remove_node",
    "Remove a node (and everything inside it) from a section page's draft; node_ids instead removes several at once (one change, like deleting the builder's selection). Version history keeps the page before the change (restore_page_version).",
    { ...subArg, page_id: z.uuid(), node_id: z.string().min(1).max(64).optional(), node_ids: z.array(z.string().min(1).max(64)).min(1).max(50).optional() },
    async ({ sub_account_id, page_id, node_id, node_ids }) => {
      const sub = await writable(sub_account_id);
      if (!node_id === !node_ids) throw new UserFacingError("Give node_id or node_ids.");
      const { root, editorUrl } = await change(sub, page_id, (r) => (node_ids ? removeNodes(r, node_ids) : removeNode(r, node_id!)));
      return { ok: true, outline: treeOutline(root), editorUrl };
    },
    { destructive: true },
  );

  /** Theme tokens (docs/FUNNELS.md "Funnel theme"): snake_case like set_funnel_look; null clears one. */
  const color = (what: string) => z.string().nullable().optional().describe(`${what}, #rrggbb (null clears it)`);
  const lookTokens = {
    background: color("Page background"),
    surface: color("Cards, the booking box and the pop-up form's box"),
    text_color: color("Body text"),
    heading_color: color("Headings"),
    muted_color: color("Secondary text"),
    border_color: color("Lines and input borders"),
    accent_2: color("Gradient partner of the brand colour: buttons become a gradient from primary_color to this"),
    button_text: color("Text on buttons"),
    radius: z.number().int().min(0).max(40).nullable().optional().describe("Corner radius of cards and boxes in px"),
    button_radius: z.number().int().min(0).max(40).nullable().optional().describe("Corner radius of buttons and inputs in px (40 = pill)"),
  };
  const TOKEN_KEYS = { background: "background", surface: "surface", text_color: "text", heading_color: "heading", muted_color: "muted", border_color: "border", accent_2: "accent2", button_text: "buttonText", radius: "radius", button_radius: "buttonRadius" } as const;

  tool(
    "set_page_look",
    'Set one section page\'s look, like the builder\'s Theme panel: brand colour (primary_color, #rrggbb), style (light or dark), font (sans = Modern, serif = Classic), Google fonts (heading_font, body_font; null or "" back to the default) and theme tokens: background, surface (cards, boxes), text_color, heading_color, muted_color, border_color, accent_2 (buttons become a gradient from primary_color to it), button_text, radius and button_radius (px, 40 = pill). A token set to null is cleared; clear_tokens removes them all. custom_css: the page\'s own CSS, drawn after its styles (a part\'s own class is .n-<node id>; at most 20,000 characters; no url(), @import, @font-face, < or backslashes; "" or null removes it). Omitted fields are kept. Changes the draft; publish the page to make it live. For every page of a funnel at once use set_funnel_look. Call with only page_id to read the look.',
    {
      ...subArg,
      page_id: z.uuid(),
      primary_color: z.string().optional(),
      style: z.enum(["light", "dark"]).optional(),
      font: z.enum(["sans", "serif"]).optional(),
      heading_font: z.string().max(40).nullable().optional(),
      body_font: z.string().max(40).nullable().optional(),
      ...lookTokens,
      clear_tokens: z.boolean().optional().describe("Remove every theme token from the page"),
      custom_css: z.string().max(20_000).nullable().optional().describe('The page\'s custom CSS ("" or null removes it)'),
    },
    async ({ sub_account_id, page_id, primary_color, style, font, heading_font, body_font, clear_tokens, custom_css, ...rest }) => {
      const a = await ctx.account(sub_account_id);
      const sub = a.scope.subAccountId;
      const patch: Record<string, unknown> = {};
      for (const [arg, key] of Object.entries(TOKEN_KEYS)) {
        const v = (rest as Record<string, unknown>)[arg];
        if (v !== undefined) patch[key] = v;
      }
      const tokens = clear_tokens ? null : Object.keys(patch).length ? patch : undefined;
      const changing = [primary_color, style, font, heading_font, body_font, tokens].some((v) => v !== undefined);
      const { theme, css } = await ctx.as(async (tx) => {
        const look = changing ? await setPageLook(tx, sub, page_id, { primaryColor: primary_color, style, font, headingFont: heading_font, bodyFont: body_font, tokens: tokens as never }) : null;
        if (custom_css !== undefined) await setPageCustomCss(tx, sub, page_id, custom_css);
        const page = await getPageTree(tx, sub, page_id);
        if (!page) throw new UserFacingError("No page with that id.");
        return { theme: look ?? page.content.theme, css: page.content.customCss ?? null };
      });
      const changed = changing || custom_css !== undefined;
      return { ...(changed ? { ok: true } : {}), look: theme, custom_css: css, editorUrl: editorUrl(sub, page_id) };
    },
  );
}
