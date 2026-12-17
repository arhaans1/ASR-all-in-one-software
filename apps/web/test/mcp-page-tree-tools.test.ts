import { addPagesToWebsite, createAgency, createPage, createWebsite, createSubAccount, emptyPage, getPage, getPageTree, blankSection, listGlobalNodes, type StoredSection } from "@asr/core";
import { funnels, funnelSteps, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../../packages/db/test/helpers";

// The page builder's MCP tools against a real database, as real people (row-level security applies): the acceptance
// flow of docs/FUNNELS.md "Page builder" done by an AI: a section with two columns, a headline and button in the first,
// an image in the second, reorder, button colour, a smaller headline on phones only, the image hidden on phones.
vi.mock("server-only", () => ({}));
const { pageTreeTools } = await import("../src/lib/mcp/tools-page-tree");

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
let pageId: string;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("contacts-only@example.com");
  const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: outsider, role: "user", modules: ["contacts"] });
  pageId = (await as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "Builder", content: { ...emptyPage(), sections: [{ ...blankSection("hero"), id: "hero1" } as StoredSection] } }))).id;
});
afterAll(async () => {
  await t?.cleanup();
});

function setup(userId: string, modules: string[] = ["funnels"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId,
    origin: "https://crm.example.test",
    as: <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn),
    service: async () => {
      throw new Error("not used");
    },
    account: async () => ({ level: "admin", modules, scope: { agencyId, subAccountId, userId } }),
  };
  pageTreeTools(tool, ctx as never);
  return (name: string, args: Record<string, unknown>) => tools.get(name)!({ sub_account_id: subAccountId, ...args }) as Promise<Record<string, unknown>>;
}

describe("MCP page tree tools", () => {
  it("lists the element library with prop schemas", async () => {
    const call = setup(owner);
    const all = await call("list_element_types", {});
    expect((all.library as { key: string }[]).map((x) => x.key)).toEqual(expect.arrayContaining(["section", "columns-2", "headline", "button", "image", "form", "block:hero"]));
    const button = await call("list_element_types", { type: "button" });
    expect(JSON.stringify(button.props)).toContain("metaEvent");
    expect((await call("list_element_types", { type: "hero" })).block).toBe(true);
  });

  it("builds the acceptance layout node by node, per device", async () => {
    const call = setup(owner);
    const before = await call("get_page_tree", { page_id: pageId, outline: true });
    expect(before.upgradedFromSections).toBe(true);

    const section = await call("insert_node", { page_id: pageId, element: "section" });
    const row = (section.inside as { id: string; type: string }[]).find((x) => x.type === "row")!.id;
    // Replace the one-column row with two columns.
    await call("remove_node", { page_id: pageId, node_id: row });
    const cols = await call("insert_node", { page_id: pageId, parent_id: section.nodeId, element: "columns-2" });
    const [c1, c2] = (cols.inside as { id: string }[]).map((x) => x.id);
    const headline = await call("insert_node", { page_id: pageId, parent_id: c1, element: "headline", props: { text: "Smile brighter" } });
    const button = await call("insert_node", { page_id: pageId, parent_id: c1, element: "button", props: { label: "Book a visit" } });
    const image = await call("insert_node", { page_id: pageId, parent_id: c2, element: "image", props: { src: "https://example.com/smile.png", alt: "Smile" } });

    // Reorder: the button above the headline.
    await call("move_node", { page_id: pageId, node_id: button.nodeId, parent_id: c1, index: 0 });
    await call("update_node", { page_id: pageId, node_id: button.nodeId, props: { style: { background: "#16a34a" } } });
    await call("update_node", { page_id: pageId, node_id: headline.nodeId, props: { style: { fontSize: 26 } }, device: "mobile" });
    await call("update_node", { page_id: pageId, node_id: image.nodeId, hidden: { mobile: true } });

    const tree = await call("get_page_tree", { page_id: pageId });
    const root = tree.root as { id: string; type: string; children?: unknown[] }[];
    expect(root.map((n) => n.type)).toEqual(["hero", "section"]);
    const col1 = await call("get_page_tree", { page_id: pageId, node_id: c1 });
    const [first, second] = (col1.root as { children: { id: string; props: Record<string, unknown>; responsive?: unknown }[] }[])[0]!.children;
    expect(first!.id).toBe(button.nodeId);
    expect(first!.props.style).toEqual({ background: "#16a34a" });
    expect(second!.props.text).toBe("Smile brighter");
    expect(second!.responsive).toEqual({ mobile: { style: { fontSize: 26 } } });
    const outline = (await call("get_page_tree", { page_id: pageId, outline: true })).outline as { id: string; hidden?: string[] }[];
    expect(outline.find((x) => x.id === image.nodeId)!.hidden).toEqual(["mobile"]);

    // Duplicate, then clear the phone change.
    const dup = await call("duplicate_node", { page_id: pageId, node_id: headline.nodeId });
    expect(dup.nodeId).not.toBe(headline.nodeId);
    await call("update_node", { page_id: pageId, node_id: headline.nodeId, device: "mobile", clear_overrides: ["style.fontSize"] });
    const h = await call("get_page_tree", { page_id: pageId, node_id: headline.nodeId as string });
    expect((h.root as { responsive?: unknown }[])[0]!.responsive).toBeUndefined();

    // v1 readers still see the hero as a section.
    const page = await withUser(t.admin, { sub: owner }, (tx) => getPage(tx, subAccountId, pageId));
    expect(page!.content.sections.map((s) => s.id)).toEqual(["hero1"]);
  });

  it("adds Tabs whose panels hold any element", async () => {
    const call = setup(owner);
    expect((await call("list_element_types", { type: "tab" })).props).toBeTruthy();
    const section = await call("insert_node", { page_id: pageId, element: "section" });
    const column = (section.inside as { id: string; type: string }[]).find((x) => x.type === "column")!.id;
    const tabs = await call("insert_node", { page_id: pageId, parent_id: column, element: "tabs", props: { variant: "pills" } });
    const inside = tabs.inside as { id: string; type: string }[];
    expect(inside.filter((x) => x.type === "tab")).toHaveLength(3);
    const first = inside.find((x) => x.type === "tab")!.id;
    await call("update_node", { page_id: pageId, node_id: first, props: { label: "Pricing" } });
    await call("insert_node", { page_id: pageId, parent_id: first, element: "button", props: { label: "Buy" } });
    // An element put straight in the group gets a tab of its own.
    const img = await call("insert_node", { page_id: pageId, parent_id: tabs.nodeId, element: "image", props: { src: "https://example.com/a.png", alt: "A" } });
    const group = (await call("get_page_tree", { page_id: pageId, node_id: tabs.nodeId as string })).root as unknown as { props: { variant: string }; children: { type: string; props: { label?: string }; children: { id: string; type: string }[] }[] }[];
    expect(group[0]!.props.variant).toBe("pills");
    const tabsList = group[0]!.children;
    expect(tabsList.map((c) => c.props.label)).toEqual(["Pricing", "Second tab", "Third tab", "New tab"]);
    expect(tabsList[0]!.children.map((c) => c.type)).toEqual(["paragraph", "button"]);
    expect(tabsList[3]!.children[0]!.id).toBe(img.nodeId);
    await expect(call("insert_node", { page_id: pageId, parent_id: first, element: "tabs" })).rejects.toThrow(/can't go in a tab/);
  });

  it("adds an Accordion whose items hold any element", async () => {
    const call = setup(owner);
    const section = await call("insert_node", { page_id: pageId, element: "section" });
    const column = (section.inside as { id: string; type: string }[]).find((x) => x.type === "column")!.id;
    const acc = await call("insert_node", { page_id: pageId, parent_id: column, element: "accordion" });
    const items = (acc.inside as { id: string; type: string }[]).filter((x) => x.type === "accordion_item");
    expect(items).toHaveLength(3);
    await call("update_node", { page_id: pageId, node_id: items[1]!.id, props: { title: "How do I book?", open: true } });
    await call("insert_node", { page_id: pageId, parent_id: items[1]!.id, element: "button", props: { label: "Book" } });
    const tree = (await call("get_page_tree", { page_id: pageId, node_id: acc.nodeId as string })).root as unknown as { props: { exclusive?: boolean }; children: { props: { title?: string; open?: boolean }; children: { type: string }[] }[] }[];
    expect(tree[0]!.props.exclusive).toBe(true);
    expect(tree[0]!.children[1]!.props).toMatchObject({ title: "How do I book?", open: true });
    expect(tree[0]!.children[1]!.children.map((c) => c.type)).toEqual(["paragraph", "button"]);
  });

  it("animates a part: an entrance and a loop, changed key by key and removed, a button hover effect, a background video and show / hide on click", async () => {
    const call = setup(owner);
    const added = await call("insert_node", { page_id: pageId, element: "headline", props: { animation: { entrance: "fade-up", delay: 0.5 } } });
    const id = added.nodeId as string;
    await call("update_node", { page_id: pageId, node_id: id, props: { animation: { loop: "glow", delay: null } } });
    const read = async () => ((await call("get_page_tree", { page_id: pageId, node_id: id })).root as unknown as { props: { animation?: unknown } }[])[0]!.props.animation;
    expect(await read()).toEqual({ entrance: "fade-up", loop: "glow" });
    await expect(call("update_node", { page_id: pageId, node_id: id, props: { animation: { entrance: "explode" } } })).rejects.toThrow(/can't be saved/);
    await call("update_node", { page_id: pageId, node_id: id, props: { animation: null } });
    expect(await read()).toBeUndefined();
    const button = await call("insert_node", { page_id: pageId, element: "button", props: { hover: { effect: "glow", color: "#16a34a" } } });
    const tree = (await call("get_page_tree", { page_id: pageId, node_id: button.nodeId as string })).root as unknown as { props: { hover?: unknown } }[];
    expect(tree[0]!.props.hover).toEqual({ effect: "glow", color: "#16a34a" });
    const section = await call("insert_node", { page_id: pageId, element: "section", props: { backgroundVideo: "https://cdn.example.com/loop.webm" } });
    const sec = (await call("get_page_tree", { page_id: pageId, node_id: section.nodeId as string })).root as unknown as { props: { backgroundVideo?: string } }[];
    expect(sec[0]!.props.backgroundVideo).toBe("https://cdn.example.com/loop.webm");
    await expect(call("update_node", { page_id: pageId, node_id: section.nodeId, props: { backgroundVideo: "https://cdn.example.com/loop.mov" } })).rejects.toThrow(/can't be saved/);
    await call("update_node", { page_id: pageId, node_id: button.nodeId, props: { toggle: { show: [section.nodeId], hide: [id] } } });
    const toggled = (await call("get_page_tree", { page_id: pageId, node_id: button.nodeId as string })).root as unknown as { props: { toggle?: unknown } }[];
    expect(toggled[0]!.props.toggle).toEqual({ show: [section.nodeId], hide: [id] });
  });

  it("saves a part as a template and inserts copies of it", async () => {
    const call = setup(owner);
    const section = await call("insert_node", { page_id: pageId, element: "section" });
    await call("insert_node", { page_id: pageId, parent_id: (section.inside as { id: string; type: string }[]).find((x) => x.type === "column")!.id, element: "headline", props: { text: "Saved headline" } });
    const saved = await call("save_section_template", { page_id: pageId, node_id: section.nodeId, name: "Headline section" });
    expect(saved.type).toBe("section");
    const list = (await call("list_section_templates", {})) as unknown as { id: string; name: string; outline: { text?: string }[] }[];
    const found = list.find((x) => x.id === saved.templateId)!;
    expect(found.outline.some((l) => l.text === "Saved headline")).toBe(true);
    const copy = await call("insert_node", { page_id: pageId, template_id: saved.templateId, index: 0 });
    expect(copy.nodeId).not.toBe(section.nodeId);
    const tree = await call("get_page_tree", { page_id: pageId, outline: true });
    expect((tree.outline as { text?: string }[]).filter((l) => l.text === "Saved headline")).toHaveLength(2);
    await expect(call("insert_node", { page_id: pageId, template_id: saved.templateId, element: "button" })).rejects.toThrow(/one of/);

    // Renamed, then deleted; the page keeps its copies.
    await call("rename_section_template", { template_id: saved.templateId, name: "Headline block" });
    const renamed = (await call("list_section_templates", {})) as unknown as { id: string; name: string }[];
    expect(renamed.find((x) => x.id === saved.templateId)?.name).toBe("Headline block");
    await expect(setup(outsider)("delete_section_template", { template_id: saved.templateId })).rejects.toThrow();
    await call("delete_section_template", { template_id: saved.templateId });
    expect(((await call("list_section_templates", {})) as unknown as { id: string }[]).some((x) => x.id === saved.templateId)).toBe(false);
    await expect(call("delete_section_template", { template_id: saved.templateId })).rejects.toThrow(/no longer exists/);
    const after = await call("get_page_tree", { page_id: pageId, outline: true });
    expect((after.outline as { text?: string }[]).filter((l) => l.text === "Saved headline")).toHaveLength(2);
  });

  it("makes a part global and keeps its copies in step across pages", async () => {
    const call = setup(owner);
    const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
    const other = (await as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "Other", content: emptyPage() }))).id;
    const section = await call("insert_node", { page_id: pageId, element: "section" });
    const column = (section.inside as { id: string; type: string }[]).find((x) => x.type === "column")!.id;
    await call("insert_node", { page_id: pageId, parent_id: column, element: "headline", props: { text: "Global headline" } });
    const made = await call("make_node_global", { page_id: pageId, node_id: section.nodeId, name: "Banner" });
    await expect(call("make_node_global", { page_id: pageId, node_id: column, name: "Inner" })).rejects.toThrow(/already part of a global/);
    const globalId = made.globalId as string;
    expect((await as((tx) => listGlobalNodes(tx, subAccountId))).map((g) => [g.id, g.name])).toContainEqual([globalId, "Banner"]);

    // Two linked copies on another page; editing the second one changes the first, and this page's copy.
    const first = await call("insert_node", { page_id: other, global_id: globalId });
    const second = await call("insert_node", { page_id: other, global_id: globalId });
    const headlineOf = async (page: string, id: string) => (await as((tx) => getPageTree(tx, subAccountId, page)))!.content.root.find((n) => n.id === id)!;
    const inner = (second.inside as { id: string; type: string }[]).find((x) => x.type === "heading")!.id;
    await call("update_node", { page_id: other, node_id: inner, props: { text: "Changed everywhere" } });
    const texts = (n: { children?: unknown[]; props: Record<string, unknown> }): string[] => [...(typeof n.props.text === "string" ? [n.props.text] : []), ...((n.children ?? []) as never[]).flatMap(texts)];
    expect(texts(await headlineOf(other, first.nodeId as string))).toContain("Changed everywhere");
    expect(texts(await headlineOf(pageId, section.nodeId as string))).toContain("Changed everywhere");
    expect((await headlineOf(other, first.nodeId as string)).globalId).toBe(globalId);
    await expect(call("insert_node", { page_id: other, global_id: "00000000-0000-4000-8000-000000000000" })).rejects.toThrow(/No global section/);

    // A copy detached (with a change in the same call) is the page's own: the others don't follow it.
    const outline = (await call("get_page_tree", { page_id: other, outline: true })).outline as { id: string; globalId?: string }[];
    expect(outline.find((l) => l.id === first.nodeId)?.globalId).toBe(globalId);
    const firstHeading = (first.inside as { id: string; type: string }[]).find((x) => x.type === "heading")!.id;
    await call("update_node", { page_id: other, node_id: first.nodeId, detach: true });
    await call("update_node", { page_id: other, node_id: firstHeading, props: { text: "Only here" } });
    expect((await headlineOf(other, first.nodeId as string)).globalId).toBeUndefined();
    expect(texts(await headlineOf(pageId, section.nodeId as string))).toContain("Changed everywhere");
    expect(texts(await headlineOf(other, second.nodeId as string))).toContain("Changed everywhere");
    await expect(call("update_node", { page_id: other, node_id: first.nodeId, detach: true })).rejects.toThrow(/isn't a copy/);
  });

  it("says where the page lives: its funnel in step order, or its website", async () => {
    const call = setup(owner);
    const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
    const mk = (title: string) => as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title, content: emptyPage() })).then((p) => p.id);
    const optin = await mk("Opt-in page");
    const thanks = await mk("Thanks page");
    expect((await call("get_page_tree", { page_id: optin, outline: true })).place).toBeNull();
    const [f] = await t.admin.insert(funnels).values({ agencyId, subAccountId, name: "Free guide", type: "blank" }).returning({ id: funnels.id });
    await t.admin.insert(funnelSteps).values([
      { agencyId, subAccountId, funnelId: f!.id, position: 2, key: "thank_you", name: "Thank you", kind: "page", pageId: thanks },
      { agencyId, subAccountId, funnelId: f!.id, position: 1, key: "optin", name: "Opt-in", kind: "page", pageId: optin },
      { agencyId, subAccountId, funnelId: f!.id, position: 3, key: "offer", name: "Offer", kind: "link", url: "https://example.com" },
    ]);
    const inFunnel = (await call("get_page_tree", { page_id: thanks, outline: true })).place as { kind: string; name: string; step: string; pages: { id: string; title: string }[] };
    expect(inFunnel).toMatchObject({ kind: "funnel", id: f!.id, name: "Free guide", step: "Thank you" });
    expect(inFunnel.pages.map((p) => [p.id, p.title])).toEqual([[optin, "Opt-in"], [thanks, "Thank you"]]);
    // A page in a website: the website, with its pages.
    const site = await as((tx) => createWebsite(tx, { agencyId, subAccountId, userId: owner }, { name: "Smile site" }));
    await as((tx) => addPagesToWebsite(tx, subAccountId, site, [optin], { inMenu: false }));
    const inSite = (await call("get_page_tree", { page_id: optin, outline: true })).place as { kind: string; pages: { id: string }[] };
    expect(inSite).toMatchObject({ kind: "website", id: site, name: "Smile site" });
    expect(inSite.pages.map((p) => p.id)).toEqual([optin]);
  });

  it("sets one page's look: colours, corners and fonts, kept or cleared field by field", async () => {
    const call = setup(owner);
    const set = await call("set_page_look", { page_id: pageId, primary_color: "#0E7490", background: "#FAFAF9", button_radius: 0, heading_font: "Poppins" });
    expect(set.look).toMatchObject({ primaryColor: "#0e7490", headingFont: "Poppins", tokens: { background: "#fafaf9", buttonRadius: 0 } });
    const after = await call("set_page_look", { page_id: pageId, background: null, radius: 12 });
    expect((after.look as { tokens: unknown }).tokens).toEqual({ buttonRadius: 0, radius: 12 });
    // Only page_id: the current look, unchanged.
    const read = await call("set_page_look", { page_id: pageId });
    expect(read.ok).toBeUndefined();
    expect(read.look).toEqual(after.look);
    expect((await withUser(t.admin, { sub: owner }, (tx) => getPage(tx, subAccountId, pageId)))!.content.theme.tokens).toEqual({ buttonRadius: 0, radius: 12 });
    expect(((await call("set_page_look", { page_id: pageId, clear_tokens: true })).look as { tokens?: unknown }).tokens).toBeUndefined();
    await expect(call("set_page_look", { page_id: pageId, accent_2: "red" })).rejects.toThrow();
  });

  it("sets, reads and removes a page's custom CSS, refusing CSS that loads files", async () => {
    const call = setup(owner);
    const css = ".n-hero1 h1{letter-spacing:.05em}";
    const set = await call("set_page_look", { page_id: pageId, custom_css: css });
    expect(set).toMatchObject({ ok: true, custom_css: css });
    expect((await call("set_page_look", { page_id: pageId })).custom_css).toBe(css);
    // Tree changes keep it.
    await call("update_node", { page_id: pageId, node_id: "hero1", props: { heading: "Still styled" } });
    expect((await withUser(t.admin, { sub: owner }, (tx) => getPage(tx, subAccountId, pageId)))!.content.customCss).toBe(css);
    await expect(call("set_page_look", { page_id: pageId, custom_css: "body{background:url(https://x.test/a.png)}" })).rejects.toThrow(/can't load files/);
    expect((await call("set_page_look", { page_id: pageId, custom_css: "" })).custom_css).toBeNull();
    expect((await withUser(t.admin, { sub: owner }, (tx) => getPage(tx, subAccountId, pageId)))!.content.customCss).toBeUndefined();
  });

  it("styles a booking calendar (its look, per device) and any part with CSS of its own, read back by get_page_tree", async () => {
    const call = setup(owner);
    const all = await call("list_element_types", {});
    expect(JSON.stringify((all.bookingLook as { props: unknown }).props)).toContain("scrollbarThumb");
    expect(all.elementCss).toContain(".n-<id>");
    const added = await call("insert_node", { page_id: pageId, element: "calendar" });
    const id = added.nodeId as string;
    await call("update_node", { page_id: pageId, node_id: id, props: { look: { scrollbarThumb: "#b2f64d", scrollbarWidth: 6, slotRadius: 12 } } });
    await call("update_node", { page_id: pageId, node_id: id, props: { look: { scrollbarWidth: 0 } }, device: "mobile" });
    const css = "& .asr-bk-times::-webkit-scrollbar-thumb { background: #b2f64d }";
    await call("update_node", { page_id: pageId, node_id: id, props: { look: { slotRadius: null } }, css });
    const read = async () => ((await call("get_page_tree", { page_id: pageId, node_id: id })).root as unknown as { props: { look?: unknown }; responsive?: unknown; css?: string }[])[0]!;
    const node = await read();
    expect(node.props.look).toEqual({ scrollbarThumb: "#b2f64d", scrollbarWidth: 6 });
    expect(node.responsive).toEqual({ mobile: { look: { scrollbarWidth: 0 } } });
    expect(node.css).toBe(css);
    await expect(call("update_node", { page_id: pageId, node_id: id, props: { look: { accent: "lime" } } })).rejects.toThrow(/can't be saved/);
    await expect(call("update_node", { page_id: pageId, node_id: id, css: "background: url(https://x.test/a.png)" })).rejects.toThrow(/can't be used/);
    await expect(call("update_node", { page_id: pageId, node_id: id, css: "} body { display: none" })).rejects.toThrow(/can't be used/);
    await call("update_node", { page_id: pageId, node_id: id, css: null });
    expect((await read()).css).toBeUndefined();
    await call("remove_node", { page_id: pageId, node_id: (added.wrappedIn as string | undefined) ?? id });
  });

  it("copies one part's look onto others, on the same page or from another page, keeping their words", async () => {
    const call = setup(owner);
    const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
    const page = (await as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "Style copy", content: emptyPage() }))).id;
    const section = await call("insert_node", { page_id: page, element: "section" });
    const col = (section.inside as { id: string; type: string }[]).find((x) => x.type === "column")!.id;
    const src = await call("insert_node", { page_id: page, parent_id: col, element: "button", props: { label: "Source", style: { background: "#16a34a", radius: 40 } } });
    await call("update_node", { page_id: page, node_id: src.nodeId, props: { style: { fontSize: 14 } }, device: "mobile" });
    const a = await call("insert_node", { page_id: page, parent_id: col, element: "button", props: { label: "Target A", style: { color: "#ff0000" } } });
    const b = await call("insert_node", { page_id: page, parent_id: col, element: "button", props: { label: "Target B" } });

    const res = await call("copy_node_style", { page_id: page, from_node_id: src.nodeId, to_node_ids: [a.nodeId, b.nodeId, a.nodeId] });
    expect(res.look).toEqual({ style: { background: "#16a34a", radius: 40 }, mobile: { fontSize: 14 } });
    const tree = (await as((tx) => getPageTree(tx, subAccountId, page)))!.content.root;
    const find = (id: unknown, nodes = tree): { props: Record<string, unknown>; responsive?: Record<string, unknown> } | undefined => {
      for (const n of nodes) {
        if (n.id === id) return n;
        const hit = find(id, n.children ?? []);
        if (hit) return hit;
      }
    };
    for (const [id, label] of [[a.nodeId, "Target A"], [b.nodeId, "Target B"]] as const) {
      expect(find(id)!.props).toMatchObject({ label, style: { background: "#16a34a", radius: 40 } });
      expect(find(id)!.props.style).not.toHaveProperty("color");
      expect(find(id)!.responsive).toEqual({ mobile: { style: { fontSize: 14 } } });
    }

    // From another page: the acceptance page's headline look onto this page's source button.
    const other = (await as((tx) => getPageTree(tx, subAccountId, pageId)))!.content.root;
    const headingOf = (nodes: typeof other): string | undefined => {
      for (const n of nodes) {
        if (n.type === "heading") return n.id;
        const hit = headingOf(n.children ?? []);
        if (hit) return hit;
      }
    };
    const headingId = headingOf(other);
    expect(headingId).toBeTruthy();
    await call("update_node", { page_id: pageId, node_id: headingId, props: { style: { color: "#123456" } } });
    const cross = await call("copy_node_style", { page_id: page, from_page_id: pageId, from_node_id: headingId, to_node_ids: [src.nodeId] });
    expect((cross.look as { style: Record<string, unknown> }).style).toMatchObject({ color: "#123456" });
    expect((cross.nodes as { props: { label: string } }[])[0]!.props.label).toBe("Source");

    await expect(call("copy_node_style", { page_id: page, from_node_id: "nope", to_node_ids: [a.nodeId] })).rejects.toThrow(/no node "nope"/);
    await expect(call("copy_node_style", { page_id: page, from_node_id: src.nodeId, to_node_ids: ["nope"] })).rejects.toThrow(/no node "nope"/);
    await expect(setup(outsider)("copy_node_style", { page_id: page, from_node_id: src.nodeId, to_node_ids: [a.nodeId] })).rejects.toThrow();
  });

  it("duplicates and removes several parts at once, like the builder's selection", async () => {
    const call = setup(owner);
    const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
    const page = (await as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "Several parts", content: emptyPage() }))).id;
    const section = await call("insert_node", { page_id: page, element: "section" });
    const col = (section.inside as { id: string; type: string }[]).find((x) => x.type === "column")!.id;
    const ids: string[] = [];
    for (const label of ["One", "Two", "Three"]) ids.push((await call("insert_node", { page_id: page, parent_id: col, element: "button", props: { label } })).nodeId as string);
    const kids = async () => (await call("get_page_tree", { page_id: page, outline: true })).outline as { id: string; depth: number; type: string }[];

    const dup = await call("duplicate_node", { page_id: page, node_ids: [ids[2], ids[0]] });
    const copies = dup.copies as Record<string, string>;
    expect(Object.keys(copies).sort()).toEqual([ids[0], ids[2]].sort());
    expect((await kids()).filter((n) => n.type === "button").map((n) => n.id)).toEqual([ids[0], copies[ids[0]!], ids[1], ids[2], copies[ids[2]!]]);

    // Move two of them together to the front, keeping their order.
    await call("move_node", { page_id: page, node_ids: [copies[ids[2]!], ids[2]], parent_id: col, index: 0 });
    expect((await kids()).filter((n) => n.type === "button").map((n) => n.id)).toEqual([ids[2], copies[ids[2]!], ids[0], copies[ids[0]!], ids[1]]);
    await call("move_node", { page_id: page, node_ids: [ids[2], copies[ids[2]!]], parent_id: col });
    expect((await kids()).filter((n) => n.type === "button").map((n) => n.id)).toEqual([ids[0], copies[ids[0]!], ids[1], ids[2], copies[ids[2]!]]);
    await expect(call("move_node", { page_id: page, node_ids: [ids[0]], parent_id: null })).rejects.toThrow(/can't go at the top/);
    await expect(call("move_node", { page_id: page, parent_id: col })).rejects.toThrow(/node_id or node_ids/);

    // The column and a button inside it: the column goes, with everything in it.
    await call("remove_node", { page_id: page, node_ids: [ids[1], copies[ids[0]!]] });
    expect((await kids()).filter((n) => n.type === "button").map((n) => n.id)).toEqual([ids[0], ids[2], copies[ids[2]!]]);
    await call("remove_node", { page_id: page, node_ids: [col, ids[0]] });
    expect((await kids()).some((n) => n.type === "button")).toBe(false);

    await expect(call("remove_node", { page_id: page })).rejects.toThrow(/node_id or node_ids/);
    await expect(call("duplicate_node", { page_id: page, node_id: "x", node_ids: ["y"] })).rejects.toThrow(/node_id or node_ids/);
    await expect(call("remove_node", { page_id: page, node_ids: ["nope"] })).rejects.toThrow(/None of those parts/);
  });

  it("turns on a video's border and glow (element and Video block), in the brand colour unless one is given", async () => {
    const call = setup(owner);
    expect(JSON.stringify((await call("list_element_types", { type: "video_embed" })).props)).toMatch(/borderWidth.*glow/s);
    expect(JSON.stringify((await call("list_element_types", { type: "vsl_watch" })).props)).toMatch(/borderColor/);
    const section = await call("insert_node", { page_id: pageId, element: "section" });
    const column = (section.inside as { id: string; type: string }[]).find((x) => x.type === "column")!.id;
    const video = await call("insert_node", { page_id: pageId, parent_id: column, element: "video", props: { url: "https://youtu.be/dQw4w9WgXcQ" } });
    await call("update_node", { page_id: pageId, node_id: video.nodeId, props: { border: true, glow: true } });
    let node = ((await call("get_page_tree", { page_id: pageId, node_id: video.nodeId as string })).root as { props: Record<string, unknown> }[])[0]!;
    expect(node.props).toMatchObject({ border: true, glow: true });
    expect(node.props.borderColor).toBeUndefined();
    await call("update_node", { page_id: pageId, node_id: video.nodeId, props: { borderColor: "#f97316", borderWidth: 4 } });
    node = ((await call("get_page_tree", { page_id: pageId, node_id: video.nodeId as string })).root as { props: Record<string, unknown> }[])[0]!;
    expect(node.props).toMatchObject({ border: true, glow: true, borderColor: "#f97316", borderWidth: 4 });
    // Off again, the way the builder stores a default: nothing.
    await call("update_node", { page_id: pageId, node_id: video.nodeId, props: { border: null, glow: null, borderColor: null, borderWidth: null } });
    node = ((await call("get_page_tree", { page_id: pageId, node_id: video.nodeId as string })).root as { props: Record<string, unknown> }[])[0]!;
    expect(node.props.border).toBeUndefined();
    expect(node.props.glow).toBeUndefined();
    await expect(call("update_node", { page_id: pageId, node_id: video.nodeId, props: { borderWidth: 40 } })).rejects.toThrow();
    await expect(call("update_node", { page_id: pageId, node_id: video.nodeId, props: { borderColor: "red; background:url(x)" } })).rejects.toThrow();

    // The Video block takes the same settings.
    const block = await call("insert_node", { page_id: pageId, parent_id: column, element: "block:video" });
    await call("update_node", { page_id: pageId, node_id: block.nodeId, props: { border: true, borderWidth: 3, glow: true } });
    const b = ((await call("get_page_tree", { page_id: pageId, node_id: block.nodeId as string })).root as { props: Record<string, unknown> }[])[0]!;
    expect(b.props).toMatchObject({ border: true, borderWidth: 3, glow: true });
  });

  it("hides any part until the locked video unlocks (insert_node, update_node, get_page_tree, update_section, get_page)", async () => {
    const call = setup(owner);
    const as = <T,>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
    const id = (await as((tx) => createPage(tx, { agencyId, subAccountId, userId: owner }, { title: "Watch", content: { ...emptyPage(), sections: [{ ...blankSection("vsl_watch"), id: "vsl" } as StoredSection, { ...blankSection("faq"), id: "faq" } as StoredSection] } }))).id;
    // A new node hidden from the start, and an existing one switched on and off.
    const offer = await call("insert_node", { page_id: id, element: "headline", props: { text: "The offer" }, hide_until_video_unlocks: true });
    const tree = await call("get_page_tree", { page_id: id });
    const top = (tree.root as { id: string; hideUntilVideoUnlocks?: boolean }[]).find((n) => n.id === offer.wrappedIn)!;
    // An element at the top is wrapped in a section: the flag stays on the element itself.
    expect(top.hideUntilVideoUnlocks).toBeUndefined();
    let node = ((await call("get_page_tree", { page_id: id, node_id: offer.nodeId as string })).root as { hideUntilVideoUnlocks?: boolean }[])[0]!;
    expect(node.hideUntilVideoUnlocks).toBe(true);
    await call("update_node", { page_id: id, node_id: "faq", hide_until_video_unlocks: true });
    node = ((await call("get_page_tree", { page_id: id, node_id: "faq" })).root as { hideUntilVideoUnlocks?: boolean }[])[0]!;
    expect(node.hideUntilVideoUnlocks).toBe(true);
    await call("update_node", { page_id: id, node_id: offer.nodeId, hide_until_video_unlocks: false });
    node = ((await call("get_page_tree", { page_id: id, node_id: offer.nodeId as string })).root as { hideUntilVideoUnlocks?: boolean }[])[0]!;
    expect(node.hideUntilVideoUnlocks).toBeUndefined();
    // The locked video itself can't be hidden behind itself.
    await expect(call("update_node", { page_id: id, node_id: "vsl", hide_until_video_unlocks: true })).rejects.toThrow(/locked video itself/);
    // The player's own button HTML is a prop of the vsl_watch block.
    await call("update_node", { page_id: id, node_id: "vsl", props: { unlockButtonHtml: '<a href="{href}">Book now</a>' } });
    const player = ((await call("get_page_tree", { page_id: id, node_id: "vsl" })).root as { props: Record<string, unknown> }[])[0]!;
    expect(player.props.unlockButtonHtml).toBe('<a href="{href}">Book now</a>');
    await expect(call("update_node", { page_id: id, node_id: "vsl", props: { unlockButtonHtml: "x".repeat(20_001) } })).rejects.toThrow();

    // The sections view (get_page / update_section) shows and changes the same flag.
    const { pageTools } = await import("../src/lib/mcp/tools-pages");
    const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
    const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
    pageTools(tool, { userId: owner, origin: "https://crm.example.test", as, service: async () => { throw new Error("not used"); }, account: async () => ({ level: "admin", modules: ["funnels"], features: {}, scope: { agencyId, subAccountId, userId: owner } }) } as never);
    const page = async () => ((await tools.get("get_page")!({ sub_account_id: subAccountId, page_id: id })) as { content: { sections: { id: string; hideUntilVideoUnlocks?: boolean }[] } }).content.sections;
    expect((await page()).find((s) => s.id === "faq")!.hideUntilVideoUnlocks).toBe(true);
    await tools.get("update_section")!({ sub_account_id: subAccountId, page_id: id, section_id: "faq", hide_until_video_unlocks: false });
    expect((await page()).find((s) => s.id === "faq")!.hideUntilVideoUnlocks).toBeUndefined();
    await tools.get("update_section")!({ sub_account_id: subAccountId, page_id: id, section_id: "faq", hide_until_video_unlocks: true });
    // Replacing the section keeps the setting.
    await tools.get("update_section")!({ sub_account_id: subAccountId, page_id: id, section_id: "faq", section: blankSection("faq") });
    expect((await page()).find((s) => s.id === "faq")!.hideUntilVideoUnlocks).toBe(true);
    // And the tree sees it the same way.
    node = ((await call("get_page_tree", { page_id: id, node_id: "faq" })).root as { hideUntilVideoUnlocks?: boolean }[])[0]!;
    expect(node.hideUntilVideoUnlocks).toBe(true);
    await expect(tools.get("update_section")!({ sub_account_id: subAccountId, page_id: id, section_id: "vsl", hide_until_video_unlocks: true })).rejects.toThrow(/locked video itself/);
  });

  it("explains bad changes, and needs the funnels module and access to the page", async () => {
    const call = setup(owner);
    await expect(call("insert_node", { page_id: pageId, parent_id: "nope", element: "button" })).rejects.toThrow(/no node "nope"/);
    await expect(call("insert_node", { page_id: pageId, element: "unknown-thing" })).rejects.toThrow(/no element/);
    await expect(call("update_node", { page_id: pageId, node_id: "hero1", props: { heading: 42 } })).rejects.toThrow(/can't be saved/);
    await expect(setup(owner, ["contacts"])("insert_node", { page_id: pageId, element: "button" })).rejects.toThrow(/isn.t turned on/);
    await expect(setup(outsider)("remove_node", { page_id: pageId, node_id: "hero1" })).rejects.toThrow();
  });
});
