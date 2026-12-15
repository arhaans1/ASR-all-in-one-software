import { beforeEach, describe, expect, it, vi } from "vitest";

// Build with AI's tools: the app's MCP tools offered to the model (sub_account_id filled in by the build), the
// publishing gate, and the builder's own HTML edit tool recording what it changed for the version history.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const PAGE = "22222222-2222-4333-8444-555555555555";
const saved: unknown[][] = [];
const NEW_PAGE = "33333333-2222-4333-8444-555555555555";
const upgraded: string[][] = [];
const looks: [string, Record<string, unknown>][] = [];
const FUNNEL = "44444444-2222-4333-8444-555555555555";
const SECTION_PAGE = "55555555-2222-4333-8444-555555555555";
const SECTION_DRAFT = { version: 2, root: [], theme: { primaryColor: "#333333" } };
// A tree page: one section with a headline and a named button.
const TREE = [
  {
    id: "s1",
    type: "section",
    props: {},
    children: [
      {
        id: "r1",
        type: "row",
        props: {},
        children: [
          {
            id: "c1",
            type: "column",
            props: {},
            children: [
              { id: "h1", type: "heading", props: { text: "Hi" } },
              { id: "b1", type: "button", name: "Join button", props: { text: "Join" } },
            ],
          },
        ],
      },
    ],
  },
];
let html = "<!doctype html><html><body><h1>Old</h1></body></html>";

vi.mock("@asr/db", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/db")>();
  return { ...real, getDatabase: () => ({}), withUser: async (_db: unknown, _claims: unknown, fn: (tx: unknown) => unknown) => fn({}) };
});
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getSubAccountAccess: async () => ({ level: "agency_admin", modules: ["funnels"], features: {}, agency: { id: "a" }, subAccount: { id: SUB } }),
    getPage: async (_tx: unknown, _sub: string, id: string) => (id === PAGE ? { id, title: "Home", slug: "home", content: { html } } : null),
    readPageDrafts: async (_tx: unknown, _sub: string, ids: string[]) => new Map(ids.map((id) => [id, { title: "Home", slug: "home", content: id === SECTION_PAGE ? SECTION_DRAFT : { html } }])),
    getFunnel: async (_tx: unknown, _sub: string, id: string) =>
      id === FUNNEL
        ? {
            id,
            steps: [
              { name: "Opt-in", pageId: SECTION_PAGE },
              { name: "Custom", pageId: PAGE },
              { name: "Checkout", pageId: null },
            ],
          }
        : null,
    setFunnelLook: async (_tx: unknown, _sub: string, id: string, look: Record<string, unknown>) => (looks.push([id, look]), { updated: 1, skipped: 1, forms: 0 }),
    getFunnelLook: async () => ({ theme: { primaryColor: "#333333" }, sectionPages: 1, htmlPages: 1, forms: 0 }),
    createPage: async () => ({ id: NEW_PAGE, slug: "offer" }),
    upgradeBuildPagesToTree: async (_tx: unknown, _sub: string, ids: string[]) => (upgraded.push(ids), ids),
    setPageLook: async (_tx: unknown, _sub: string, id: string, look: Record<string, unknown>) => (looks.push([id, look]), { primaryColor: look.primaryColor ?? "#333333" }),
    pagePlace: async () => null,
    changePageTree: async (_tx: unknown, _sub: string, _id: string, fn: (root: unknown[]) => unknown[] | { root: unknown[] }) => {
      const result = fn(structuredClone(TREE));
      return { root: Array.isArray(result) ? result : result.root, result };
    },
    getPageTree: async (_tx: unknown, _sub: string, id: string) => ({
      upgraded: false,
      contentIssues: [],
      content: { version: 2, root: structuredClone(TREE), theme: { primaryColor: "#333333" }, id },
    }),
    saveHtmlPage: async (_tx: unknown, sub: string, id: string, next: string) => (saved.push([sub, id, next]), (html = next), { html: next, forms: [] }),
    // generate_image: the Library, the AI limit, the account's key and the image itself, replaced.
    canAddMedia: async () => true,
    assertWithinMeter: async () => {},
    pageImageCredential: async () => ({ provider: "openai", model: "gpt-image-2.6", apiKey: "sk-test" }),
    makePageImage: async (_c: unknown, input: { prompt: string }) => (images.push(input.prompt), { data: Buffer.from(input.prompt), width: 1600, height: 900 }),
    recordAiUsage: async () => {},
    findMediaByPath: async () => null,
    registerMediaUpload: async () => `m${images.length}`,
    fileStore: () => ({ put: async () => {}, remove: async () => {}, publicUrl: (path: string) => `https://files.example.test/${path}` }),
    storeStorage: () => "supabase",
  };
});
const images: string[] = [];

const { BUILDER_TOOLS, buildTools, startingGroups } = await import("../src/lib/ai-builder/tools");

const make = (canPublish = false) => buildTools({ claims: { sub: "u", imp: "imp-1" }, origin: "https://crm.example.test", subAccountId: SUB, mode: "html", canPublish: () => canPublish });

describe("Build with AI tools", () => {
  beforeEach(() => {
    saved.length = 0;
    html = "<!doctype html><html><body><h1>Old</h1></body></html>";
  });

  it("offers the app's page, funnel, form, calendar and product tools without sub_account_id, and its own HTML tools", () => {
    const { tools } = make();
    const names = tools.map((t) => t.name);
    for (const n of [
      "create_website_page",
      "create_form",
      "create_calendar",
      "create_product",
      "create_funnel_from_template",
      "add_funnel_step",
      "set_tracking",
      "publish_funnel",
      "get_page_html",
      "edit_page_html",
      "create_website",
      "add_page_to_website",
      "update_website",
      "publish_website",
    ])
      expect(names).toContain(n);
    for (const n of ["delete_page", "delete_form", "send_message", "delete_contact", "delete_website", "remove_page_from_website"]) expect(names).not.toContain(n);
    for (const t of tools) {
      expect(t.parameters.type).toBe("object");
      expect(Object.keys((t.parameters.properties as object) ?? {})).not.toContain("sub_account_id");
      expect(t.parameters.$schema).toBeUndefined();
    }
    for (const name of ["publish_page", "publish_funnel", "publish_website"]) expect(tools.find((t) => t.name === name)!.parameters.required).toContain("person_confirmed");
  });

  it("registers every tool on its list (a tool missing from the builder's groups would be dropped silently)", () => {
    const names = [true, false].flatMap((pageTree) =>
      buildTools({ claims: { sub: "u" }, origin: "https://crm.example.test", subAccountId: SUB, mode: "blocks", pageTree, canPublish: () => false }).tools.map((t) => t.name),
    );
    expect(BUILDER_TOOLS.filter((n) => !names.includes(n))).toEqual([]);
  });

  it("offers the core tools first and loads tool groups when the build needs them", async () => {
    const b = buildTools({ claims: { sub: "u" }, origin: "https://crm.example.test", subAccountId: SUB, mode: "blocks", pageTree: true, canPublish: () => false, groups: [] });
    const names = () => b.tools.map((t) => t.name);
    for (const n of ["create_page", "insert_node", "update_node", "set_page_look", "create_funnel_from_template", "get_brand_kit", "load_tools"]) expect(names()).toContain(n);
    for (const n of ["create_form", "embed_form", "create_calendar", "create_product", "set_tracking", "create_website"]) expect(names()).not.toContain(n);
    const all = buildTools({ claims: { sub: "u" }, origin: "https://crm.example.test", subAccountId: SUB, mode: "blocks", pageTree: true, canPublish: () => false });
    // Every step sends these definitions: the core set is well under half of all of them.
    expect(JSON.stringify(b.tools).length).toBeLessThan(JSON.stringify(all.tools).length * 0.5);
    expect(all.tools.map((t) => t.name)).not.toContain("load_tools");

    const loadTool = b.tools.find((t) => t.name === "load_tools")!;
    expect(loadTool.description).toMatch(/forms \(.*create_form_from_spec/);
    expect((await b.execute({ id: "1", name: "load_tools", args: { groups: ["nope"] } })).isError).toBe(true);
    const out = await b.execute({ id: "2", name: "load_tools", args: { groups: ["forms", "calendars"] } });
    expect(out.isError).toBeFalsy();
    expect(out.summary).toBe("Got the forms and calendars tools ready");
    expect(out.content).toMatch(/create_form.*embed_calendar/);
    for (const n of ["create_form", "embed_form", "create_calendar", "embed_calendar"]) expect(names()).toContain(n);
    expect(names()).not.toContain("create_product");

    // A tool of a group not loaded yet still runs (the model knew its name), and its group is on offer after that.
    await b.execute({ id: "3", name: "get_tracking", args: {} });
    expect(names()).toContain("set_tracking");
    await b.execute({ id: "4", name: "load_tools", args: { groups: ["products", "websites"] } });
    // With every group loaded, load_tools goes away.
    expect(names()).not.toContain("load_tools");
    expect(names().sort()).toEqual(all.tools.map((t) => t.name).sort());
  });

  it("starts a turn with the tool groups its message, earlier steps and target call for", () => {
    const groups = (text: string, calls: { name: string; args: Record<string, unknown> }[] = [], targetKind: string | null = null) => [...startingGroups({ text, calls, targetKind })].sort();
    expect(groups("Make the headline speak to working mothers and add a short FAQ")).toEqual([]);
    expect(groups("Simple opt-in page for a free yoga guide, headline, 3 bullets, email form")).toEqual(["forms"]);
    expect(groups("A webinar registration page with a ₹499 upsell")).toEqual(["forms", "products"]);
    expect(groups("Add a section to book a discovery call")).toEqual(["calendars"]);
    expect(groups("Add our Meta pixel")).toEqual(["tracking"]);
    expect(groups("Change the colours", [], "website")).toEqual(["websites"]);
    expect(
      groups("Continue", [
        { name: "create_product", args: {} },
        { name: "load_tools", args: { groups: ["calendars", "bogus"] } },
      ]),
    ).toEqual(["calendars", "products"]);
  });

  it("offers the page builder's tree tools only to blocks builds on accounts that have it", () => {
    const tree = ["list_element_types", "get_page_tree", "insert_node", "update_node", "remove_node"];
    const names = (mode: "html" | "blocks", pageTree: boolean) =>
      buildTools({ claims: { sub: "u" }, origin: "https://crm.example.test", subAccountId: SUB, mode, pageTree, canPublish: () => false }).tools.map((t) => t.name);
    for (const n of tree) expect(names("blocks", true)).toContain(n);
    for (const n of tree) expect(names("blocks", false)).not.toContain(n);
    for (const n of tree) expect(names("html", true)).not.toContain(n);
    // Where pages are a tree, edits go through the node tools, not by rewriting a whole page or section.
    for (const n of ["update_page", "update_section"]) {
      expect(names("blocks", true)).not.toContain(n);
      expect(names("blocks", false)).toContain(n);
    }
    expect(names("blocks", false)).toContain("embed_form");
    expect(names("html", false)).not.toContain("embed_form");
    expect(names("html", false)).toContain("create_form_from_spec");
  });

  it("stores pages made with sections as a page tree right away where pages are a tree", async () => {
    const hero = {
      type: "hero",
      eyebrow: null,
      heading: "Hello",
      subheading: "Hi",
      ctaLabel: "Go",
      ctaHref: "#form",
      secondaryCtaLabel: null,
      secondaryCtaHref: null,
      imageUrl: null,
      align: "center",
    };
    const page = { theme: { primaryColor: "#333333", style: "light", font: "sans" }, seo: { title: "Offer", description: "An offer" }, sections: [hero] };
    const run = (pageTree: boolean) =>
      buildTools({ claims: { sub: "u" }, origin: "https://crm.example.test", subAccountId: SUB, mode: "blocks", pageTree, canPublish: () => false }).execute({
        id: "1",
        name: "create_page",
        args: { title: "Offer", page },
      });
    upgraded.length = 0;
    const tree = await run(true);
    expect(tree.content).not.toMatch(/^(Invalid|Something|Your)/);
    expect(tree.isError).toBeFalsy();
    expect(upgraded).toEqual([[NEW_PAGE]]);
    expect(JSON.parse(tree.content)).toMatchObject({ id: NEW_PAGE, pageTree: expect.stringContaining("get_page_tree") });
    upgraded.length = 0;
    const sections = await run(false);
    expect(sections.isError).toBeFalsy();
    expect(upgraded).toEqual([]);
    expect(JSON.parse(sections.content).pageTree).toBeUndefined();
  });

  it("changes a page's look in blocks builds (tree pages have no update_page), recording the draft before", async () => {
    const blocks = (pageTree: boolean) => buildTools({ claims: { sub: "u" }, origin: "https://crm.example.test", subAccountId: SUB, mode: "blocks", pageTree, canPublish: () => false });
    for (const pageTree of [true, false]) expect(blocks(pageTree).tools.map((t) => t.name)).toContain("set_page_look");
    expect(make().tools.map((t) => t.name)).not.toContain("set_page_look");

    looks.length = 0;
    const b = blocks(true);
    const read = await b.execute({ id: "1", name: "set_page_look", args: { page_id: PAGE } });
    expect(read.isError).toBeFalsy();
    expect(read.summary).toBe("Read the page's look");
    expect(looks).toEqual([]);
    expect([...b.effects.touchedPageIds]).toEqual([]);

    const green = await b.execute({ id: "2", name: "set_page_look", args: { page_id: PAGE, primary_color: "#22c55e" } });
    expect(green.content).not.toMatch(/^(Invalid|Something|Your)/);
    expect(green.summary).toBe("Changed the page's look");
    expect(green.meta).toEqual({ pageId: PAGE });
    expect(looks).toEqual([[PAGE, expect.objectContaining({ primaryColor: "#22c55e" })]]);
    expect([...b.effects.touchedPageIds]).toEqual([PAGE]);
    expect(b.effects.before.get(PAGE)).toEqual({ html: "<!doctype html><html><body><h1>Old</h1></body></html>" });
  });

  it("names what the tree tools changed on the chat card", async () => {
    const b = buildTools({ claims: { sub: "u" }, origin: "https://crm.example.test", subAccountId: SUB, mode: "blocks", pageTree: true, canPublish: () => false });
    const run = async (name: string, args: Record<string, unknown>) => {
      const r = await b.execute({ id: name, name, args: { page_id: PAGE, ...args } });
      expect(r.isError, r.content).toBeFalsy();
      return r.summary;
    };
    expect(await run("update_node", { node_id: "h1", props: { text: "Hello" } })).toBe("Changed the headline");
    expect(await run("update_node", { node_id: "b1", props: { text: "Go" } })).toBe('Changed "Join button"');
    expect(await run("insert_node", { element: "block:faq", index: 1 })).toBe("Added a FAQ");
    expect(await run("insert_node", { element: "image", parent_id: "c1" })).toBe("Added an image");
    expect(await run("insert_node", { node: { type: "paragraph", props: { html: "<p>More</p>" } }, parent_id: "c1" })).toBe("Added a paragraph");
    expect(await run("move_node", { node_id: "b1", parent_id: "c1", index: 0 })).toBe("Moved a block");
    expect(await run("duplicate_node", { node_id: "h1" })).toBe("Copied a block");
    expect(await run("remove_node", { node_id: "b1" })).toBe("Removed a block");
    expect(await run("get_page_tree", { outline: true })).toBe("Read the page");
    expect(await run("get_page_tree", { node_id: "h1" })).toBe("Read part of the page");
  });

  it("changes a funnel's look in blocks builds, keeping each section page's draft before", async () => {
    const b = buildTools({ claims: { sub: "u" }, origin: "https://crm.example.test", subAccountId: SUB, mode: "blocks", pageTree: true, canPublish: () => false });
    expect(make().tools.map((t) => t.name)).not.toContain("set_funnel_look");
    looks.length = 0;
    const read = await b.execute({ id: "1", name: "set_funnel_look", args: { funnel_id: FUNNEL } });
    expect(read.content).not.toMatch(/^(Invalid|Something|Your|Only)/);
    expect(read.summary).toBe("Read the funnel's look");
    expect(looks).toEqual([]);
    expect([...b.effects.touchedPageIds]).toEqual([]);

    const green = await b.execute({ id: "2", name: "set_funnel_look", args: { funnel_id: FUNNEL, primary_color: "#22c55e" } });
    expect(green.content).not.toMatch(/^(Invalid|Something|Your|Only)/);
    expect(green.summary).toBe("Changed the funnel's look");
    expect(looks).toEqual([[FUNNEL, expect.objectContaining({ primaryColor: "#22c55e" })]]);
    // The section page counts as changed, with its draft before; the HTML page keeps its own design.
    expect([...b.effects.touchedPageIds]).toEqual([SECTION_PAGE]);
    expect(b.effects.before.get(SECTION_PAGE)).toEqual(SECTION_DRAFT);
    expect(green.meta).toEqual({ pageId: SECTION_PAGE, funnelId: FUNNEL });
  });

  it("makes a few new images per turn, then asks the model to use what it has", async () => {
    images.length = 0;
    const turn = make();
    expect(turn.tools.map((t) => t.name)).toContain("generate_image");
    for (let i = 1; i <= 4; i++) {
      const made = await turn.execute({ id: String(i), name: "generate_image", args: { prompt: `A calm studio with plants, picture ${i}`, name: `Hero ${i}` } });
      expect(made.isError).toBeFalsy();
      expect(made.summary).toBe(`Made an image "Hero ${i}"`);
      expect(JSON.parse(made.content)).toMatchObject({ id: `m${i}`, width: 1600, url: expect.stringContaining("https://files.example.test/") });
    }
    const fifth = await turn.execute({ id: "5", name: "generate_image", args: { prompt: "A calm studio with plants, picture 5" } });
    expect(fifth.isError).toBe(true);
    expect(fifth.content).toMatch(/4 new images this turn/);
    expect(images).toHaveLength(4);
    // The next turn starts again.
    expect((await make().execute({ id: "6", name: "generate_image", args: { prompt: "A calm studio with plants, picture 6" } })).isError).toBeFalsy();
  });

  it("tells the model how to put a new image on the page, for each kind of page", async () => {
    images.length = 0;
    const next = async (opts: { mode: "html" | "blocks"; pageTree?: boolean }) =>
      JSON.parse(
        (
          await buildTools({ claims: { sub: "u" }, origin: "https://crm.example.test", subAccountId: SUB, canPublish: () => false, ...opts }).execute({
            id: "1",
            name: "generate_image",
            args: { prompt: "A calm yoga room at sunrise with plants" },
          })
        ).content,
      ).next as string;
    expect(await next({ mode: "blocks", pageTree: true })).toMatch(/not on the page yet.*update_node with props \{ imageUrl: url \}/);
    expect(await next({ mode: "html" })).toMatch(/edit_page_html: an <img src="url"/);
    expect(await next({ mode: "blocks", pageTree: false })).toMatch(/update_section: imageUrl = url/);
  });

  it("refuses the same call a third time in a row and points at the tool that changes the page", async () => {
    const turn = buildTools({ claims: { sub: "u" }, origin: "https://crm.example.test", subAccountId: SUB, mode: "blocks", pageTree: true, canPublish: () => false });
    const call = { id: "1", name: "get_page_tree", args: { page_id: PAGE, outline: true } };
    expect((await turn.execute(call)).isError).toBeFalsy();
    expect((await turn.execute(call)).isError).toBeFalsy();
    const third = await turn.execute(call);
    expect(third.isError).toBe(true);
    expect(third.summary).toBe("Skipped a repeated step");
    expect(third.content).toMatch(/3 times in a row.*update_node.*tell the person plainly/);
    // A different call in between starts the count again.
    expect((await turn.execute({ ...call, args: { page_id: PAGE } })).isError).toBeFalsy();
    expect((await turn.execute(call)).isError).toBeFalsy();
  });

  it("publishes only when the request may", async () => {
    const refused = await make(false).execute({ id: "1", name: "publish_page", args: { page_id: PAGE, person_confirmed: true } });
    expect(refused.isError).toBe(true);
    expect(refused.content).toMatch(/go-ahead/);
    const noConfirm = await make(true).execute({ id: "1", name: "publish_page", args: { page_id: PAGE } });
    expect(noConfirm.isError).toBe(true);
    expect(noConfirm.content).toMatch(/person_confirmed/);
  });

  it("edits a page in its own account, keeping the draft before for the version history", async () => {
    const b = make();
    const out = await b.execute({
      id: "1",
      name: "edit_page_html",
      args: { page_id: PAGE, edits: [{ find: "<h1>Old</h1>", replace: "<h1>New</h1>" }], sub_account_id: "99999999-2222-4333-8444-555555555555" },
    });
    expect(out.isError).toBeFalsy();
    expect(out.meta).toEqual({ pageId: PAGE });
    expect(saved).toEqual([[SUB, PAGE, "<!doctype html><html><body><h1>New</h1></body></html>"]]);
    expect([...b.effects.touchedPageIds]).toEqual([PAGE]);
    expect(b.effects.before.get(PAGE)).toEqual({ html: "<!doctype html><html><body><h1>Old</h1></body></html>" });

    // A second edit keeps the first "before"; a find that's missing saves nothing.
    await b.execute({ id: "2", name: "edit_page_html", args: { page_id: PAGE, edits: [{ find: "New", replace: "Newer" }] } });
    expect(b.effects.before.get(PAGE)).toEqual({ html: "<!doctype html><html><body><h1>Old</h1></body></html>" });
    const miss = await b.execute({ id: "3", name: "edit_page_html", args: { page_id: PAGE, edits: [{ find: "nowhere", replace: "x" }] } });
    expect(miss.isError).toBe(true);
    expect(saved).toHaveLength(2);

    const read = await b.execute({ id: "4", name: "get_page_html", args: { page_id: PAGE, search: "newer" } });
    expect(JSON.parse(read.content).matches[0].snippet).toContain("<h1>Newer</h1>");
    expect((await b.execute({ id: "5", name: "no_such_tool", args: {} })).isError).toBe(true);
    expect((await b.execute({ id: "6", name: "get_page_html", args: { page_id: PAGE, extra: 1 } })).content).toMatch(/Invalid input/);
  });
});
