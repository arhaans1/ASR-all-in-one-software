import { beforeEach, describe, expect, it, vi } from "vitest";

// add_funnel_step, create_custom_field and create_form / update_form, with the core functions replaced:
// checks where a step goes, admin-only access, the argument mapping and the reply.
vi.mock("server-only", () => ({}));
const calls: unknown[] = [];
const STEPS = [
  { id: "s1", name: "Opt-in", kind: "page", pageId: "p1", slug: "optin", url: null },
  { id: "s2", name: "Thanks", kind: "page", pageId: "p2", slug: "thanks", url: null },
];
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getFunnel: async () => ({ id: "f1", name: "Masterclass", status: "draft", steps: STEPS }),
    listDomains: async () => [
      { hostname: "go.example.com", status: "active", homePageId: "p1" },
      { hostname: "old.example.com", status: "pending", homePageId: null },
    ],
    addFunnelStep: async (_tx: unknown, _scope: unknown, _f: string, input: unknown) => (calls.push(["add", input]), { id: "new", pageId: "p9" }),
    moveFunnelStep: async (_tx: unknown, _s: string, _f: string, id: string, to: number) => (calls.push(["move", id, to]), []),
    publishFunnelStepPage: async (_tx: unknown, _s: string, _f: string, id: string) => void calls.push(["publish", id]),
    listCustomFields: async () => [{ id: "cf1", key: "city", label: "City", type: "text", options: [] }],
    createCustomField: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["field", input]), "cf1"),
    createFormFromSpec: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["create_form", input]), form),
    updateFormFromSpec: async (_tx: unknown, _s: string, _id: string, input: unknown) => (calls.push(["update_form", input]), form),
    addFormToFunnel: async (_tx: unknown, _s: string, funnelId: string, formId: string, opts: unknown) => (calls.push(["add_form", funnelId, formId, opts]), { wired: [{ id: "w1", name: "Course: W1" }] }),
    getForm: async () => form,
    idleFormAutomations: async () => idleRows,
    getPage: async () => pageRow,
    addPopupForm: async (_tx: unknown, _scope: unknown, id: string) => {
      calls.push(["add_popup_form", id]);
      pageRow = { ...(pageRow as object), content: { ...(pageRow as { content: object }).content, popup: { formId: "form-new", heading: "Reserve your spot", subheading: "Enter your details below." } } };
      return "form-new";
    },
    savePageContent: async (_tx: unknown, _s: string, id: string, content: unknown) => void calls.push(["save_page", id, content]),
    setFunnelLook: async (_tx: unknown, _s: string, id: string, input: Record<string, unknown>) => (calls.push(["look", id, input]), { updated: 3, skipped: 1, forms: 2 }),
    getFunnelLook: async () => ({ theme: { primaryColor: "#aa3366", style: "dark", font: "sans", headingFont: "Poppins", tokens: { background: "#ffffff" } }, sectionPages: 3, htmlPages: 1, forms: 2 }),
    setPageFonts: async (_tx: unknown, _s: string, id: string, input: Record<string, unknown>) => (calls.push(["fonts", id, input]), { primaryColor: "#123456", headingFont: input.headingFont ?? undefined }),
    listPipelineSummaries: async () => [{ id: "p1", name: "Sales" }, { id: "p2", name: "Coaching" }],
    getBoard: async (_tx: unknown, _s: string, pipelineId: string) => (calls.push(["board", pipelineId]), [{ id: `${pipelineId}-s1`, name: "New", total: 0, opportunities: [] }]),
  };
});

// Automations the form starts that aren't on (empty: all on).
let idleRows: { id: string; name: string; status: string; formIds: string[] }[] = [];
// A section page with a pop-up (and its own tracking code, which set_page_popup must leave alone).
let pageRow: unknown = null;
const real = await vi.importActual<typeof import("@asr/core")>("@asr/core");
const form = {
  id: "form-1",
  name: "Sign-up",
  status: "active",
  fields: [{ ...real.newField("email", "email"), required: true }, { ...real.newField("hidden", "h1"), param: "coupon" }],
  settings: { ...real.NEW_FORM_SETTINGS, tags: ["vip"] },
  updatedAt: new Date(),
};
const { pageTools } = await import("../src/lib/mcp/tools-pages");
const { crmTools } = await import("../src/lib/mcp/tools-crm");
const { engageTools } = await import("../src/lib/mcp/tools-engage");
const SUB = "11111111-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const PAGE = "33333333-2222-4333-8444-555555555555";

function setup(level: string) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    audience: async () => ({ links: "https://crm.example.test", pages: null, app: "https://crm.example.test", own: false }),
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  pageTools(tool, ctx as never);
  crmTools(tool, ctx as never);
  engageTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP add_funnel_step", () => {
  beforeEach(() => void (calls.length = 0));

  it("attaches an existing page at a position, publishes it, and lists the steps with domain links", async () => {
    const out = (await setup("admin")("add_funnel_step")({ sub_account_id: SUB, funnel_id: FUNNEL, page_id: PAGE, position: 2, publish: true })) as { steps: { domainUrls: string[] }[] };
    expect(calls).toEqual([
      ["add", { kind: "existing_page", pageId: PAGE, name: undefined, afterStepId: "s1" }],
      ["publish", "new"],
    ]);
    // The connected domain's home page is served at /, other pages at /<slug>; pending domains are left out.
    expect(out.steps.map((s) => s.domainUrls)).toEqual([["https://go.example.com/"], ["https://go.example.com/thanks"]]);
  });

  it("adds a blank page first (moved to the front) or a link at the end", async () => {
    const tool = setup("admin")("add_funnel_step");
    await tool({ funnel_id: FUNNEL, name: "Welcome", position: 1, publish: false });
    await tool({ funnel_id: FUNNEL, name: "Group", url: "{{funnel.whatsapp_group_link}}", publish: false });
    expect(calls).toEqual([
      ["add", { kind: "page", name: "Welcome", copyPageId: null, afterStepId: null }],
      ["move", "new", 0],
      ["add", { kind: "link", name: "Group", url: "{{funnel.whatsapp_group_link}}", afterStepId: "s2" }],
    ]);
  });

  it("refuses people who aren't admins and unclear calls", async () => {
    await expect(setup("user")("add_funnel_step")({ funnel_id: FUNNEL, page_id: PAGE })).rejects.toThrow(/Only admins/);
    await expect(setup("admin")("add_funnel_step")({ funnel_id: FUNNEL })).rejects.toThrow(/Pass page_id/);
    await expect(setup("admin")("add_funnel_step")({ funnel_id: FUNNEL, page_id: PAGE, url: "https://x.example" })).rejects.toThrow(/not both/);
    expect(calls).toEqual([]);
  });
});

describe("MCP create_custom_field and forms", () => {
  beforeEach(() => void (calls.length = 0));

  it("returns the existing field's key for a name already used, else creates it", async () => {
    const tool = setup("admin")("create_custom_field");
    expect(await tool({ sub_account_id: SUB, label: " city ", type: "text", object: "contact" })).toMatchObject({ key: "city", created: false });
    expect(calls).toEqual([]);
    await tool({ sub_account_id: SUB, label: "Budget", type: "select", options: ["Low", "High"], object: "contact" }).catch(() => null);
    expect(calls).toEqual([["field", { object: "contact", label: "Budget", type: "select", options: ["Low", "High"], placeholder: undefined }]]);
  });

  it("maps create_form's snake_case arguments and replies with input names and a snippet", async () => {
    const out = (await setup("user")("create_form")({
      sub_account_id: SUB,
      name: "Sign-up",
      fields: [{ kind: "email", required: true }, { kind: "custom", custom_field_key: "city", show_if: { field_id: "email", equals: "x" } }],
      settings: { tags: ["vip"], redirect_url: "", meta_event: "Lead" },
    })) as { fields: { input_name: string }[]; headless_html: string; url: string };
    expect(calls[0]).toEqual([
      "create_form",
      {
        name: "Sign-up",
        fields: [
          { kind: "email", required: true, id: undefined, label: undefined, placeholder: undefined, options: undefined, customFieldKey: undefined, param: undefined, showIf: undefined },
          { kind: "custom", customFieldKey: "city", showIf: { fieldId: "email", equals: "x" }, id: undefined, label: undefined, required: undefined, placeholder: undefined, options: undefined, param: undefined },
        ],
        settings: expect.objectContaining({ tags: ["vip"], redirectUrl: null, metaEvent: "Lead", submitLabel: undefined }),
      },
    ]);
    expect(out.url).toBe("https://crm.example.test/f/form-1");
    expect(out.fields.map((f) => f.input_name)).toEqual(["email", "coupon"]);
    expect(out.headless_html).toContain('<form data-asr-form="form-1">');
  });

  it("update_form needs something to change", async () => {
    await expect(setup("user")("update_form")({ sub_account_id: SUB, form_id: PAGE })).rejects.toThrow(/at least one/);
    await setup("user")("update_form")({ sub_account_id: SUB, form_id: PAGE, settings: { submit_label: "Go" } });
    expect(calls).toEqual([["update_form", { name: undefined, fields: undefined, settings: expect.objectContaining({ submitLabel: "Go", redirectUrl: undefined }) }]]);
  });

  it("maps scoring tiers with their redirects and disqualify rules", async () => {
    await setup("user")("update_form")({
      sub_account_id: SUB,
      form_id: PAGE,
      settings: {
        scoring: { points: { stage: { Growing: 3 } }, outcomes: [{ label: "Hot", min: 4, max: 99, redirect_url: "https://x.test/book?assess_score={{score}}&assess_tier={{outcome}}" }, { label: "Cold", min: 0, max: 3, redirect_url: "" }], score_field_key: "quiz_score" },
        disqualify: { rules: [{ field_id: "fit", equals: "No" }], redirect_url: "" },
      },
    });
    expect((calls[0] as [string, { settings: unknown }])[1].settings).toMatchObject({
      scoring: {
        points: { stage: { Growing: 3 } },
        outcomes: [
          { label: "Hot", min: 4, max: 99, redirectUrl: "https://x.test/book?assess_score={{score}}&assess_tier={{outcome}}" },
          { label: "Cold", min: 0, max: 3, redirectUrl: null },
        ],
        scoreFieldKey: "quiz_score",
      },
      disqualify: { rules: [{ fieldId: "fit", equals: "No" }], redirectUrl: null },
    });
  });

  it("create_form with a funnel_id adds it to the funnel and reports the automations it now starts", async () => {
    const out = (await setup("user")("create_form")({ sub_account_id: SUB, name: "Sales", fields: [{ kind: "email" }], funnel_id: FUNNEL, wire_automations: true })) as { automations_now_started_by_this_form: unknown };
    expect(calls[1]).toEqual(["add_form", FUNNEL, "form-1", { wire: true }]);
    expect(out.automations_now_started_by_this_form).toEqual([{ id: "w1", name: "Course: W1" }]);
    calls.length = 0;
    await setup("user")("add_form_to_funnel")({ sub_account_id: SUB, funnel_id: FUNNEL, form_id: PAGE, wire_automations: false });
    expect(calls).toEqual([["add_form", FUNNEL, PAGE, { wire: false }]]);
  });

  it("add_form_to_funnel warns when an automation the form starts is a draft (submissions would create no deal)", async () => {
    const quiet = (await setup("user")("add_form_to_funnel")({ sub_account_id: SUB, funnel_id: FUNNEL, form_id: PAGE, wire_automations: true })) as Record<string, unknown>;
    expect(quiet.warning).toBeUndefined();
    idleRows = [{ id: "w1", name: "Course: W1", status: "draft", formIds: [PAGE] }];
    try {
      const out = (await setup("user")("add_form_to_funnel")({ sub_account_id: SUB, funnel_id: FUNNEL, form_id: PAGE, wire_automations: true })) as { warning: string; inactive_automations: unknown };
      expect(out.warning).toContain("“Course: W1” is a draft");
      expect(out.warning).toContain("publish_funnel");
      expect(out.inactive_automations).toEqual([{ id: "w1", name: "Course: W1", status: "draft" }]);
      const created = (await setup("user")("create_form")({ sub_account_id: SUB, name: "Sales", fields: [{ kind: "email" }], funnel_id: FUNNEL, wire_automations: true })) as { warning?: string };
      expect(created.warning).toContain("is a draft");
    } finally {
      idleRows = [];
    }
  });

  it("maps the form theme (snake_case, null clears) and a funnel's form matches its pages by default", async () => {
    await setup("user")("update_form")({
      sub_account_id: SUB,
      form_id: PAGE,
      settings: { theme: { preset: "dark", match_page: false, button_bg: "#f4a300", button_shadow: "3px 4px 0 #8a5600", input_border: null, font: "DM Sans", radius: 10 } },
    });
    expect((calls[0] as [string, { settings: { theme: unknown } }])[1].settings.theme).toEqual({ preset: "dark", matchPage: false, buttonBg: "#f4a300", buttonShadow: "3px 4px 0 #8a5600", inputBorder: null, font: "DM Sans", radius: 10 });
    calls.length = 0;
    await setup("user")("create_form")({ sub_account_id: SUB, name: "Opt-in", fields: [{ kind: "email" }], funnel_id: FUNNEL, wire_automations: true });
    expect((calls[0] as [string, { settings: { theme: unknown } }])[1].settings.theme).toEqual({ matchPage: true });
    calls.length = 0;
    await setup("user")("create_form")({ sub_account_id: SUB, name: "Opt-in", fields: [{ kind: "email" }], funnel_id: FUNNEL, wire_automations: true, settings: { theme: { preset: "light", text: "#111111" } } });
    expect((calls[0] as [string, { settings: { theme: unknown } }])[1].settings.theme).toEqual({ preset: "light", text: "#111111" });
    // get_form replies with the theme in the same shape.
    const out = (await setup("user")("get_form")({ sub_account_id: SUB, form_id: PAGE })) as { settings: { theme: Record<string, unknown> } };
    expect(out.settings.theme).toMatchObject({ preset: "light", match_page: false });
  });

  it("maps the pop-up header (image_url → image, null clears) and get_form returns it", async () => {
    await setup("user")("update_form")({
      sub_account_id: SUB,
      form_id: PAGE,
      settings: { popup_header: { title: "Hair Growth Blueprint", image_url: "https://cdn.example.test/bundle.png", price: "1999", kicker: null } },
    });
    expect((calls[0] as [string, { settings: { popup: unknown } }])[1].settings.popup).toEqual({ title: "Hair Growth Blueprint", image: "https://cdn.example.test/bundle.png", price: "1999", kicker: null });
    const out = (await setup("user")("get_form")({ sub_account_id: SUB, form_id: PAGE })) as { settings: { popup_header: unknown } };
    expect(out.settings.popup_header).toEqual({});
  });

  it("set_page_popup sets the page's pop-up header, keeps fields it isn't given and the page's code, and checks the form", async () => {
    const content = { theme: {}, seo: {}, sections: [], popup: { formId: "form-1", heading: "Reserve", subheading: null, price: "999" }, headCode: "<script>x</script>" };
    pageRow = { id: PAGE, content };
    const out = (await setup("admin")("set_page_popup")({ sub_account_id: SUB, page_id: PAGE, heading: "Hair Growth Blueprint", image_url: "https://cdn.example.test/bundle.png", price: "1999" })) as { popup: unknown };
    const saved = (calls[0] as [string, string, Record<string, unknown>])[2];
    expect(saved.popup).toEqual({ formId: "form-1", heading: "Hair Growth Blueprint", subheading: null, image: "https://cdn.example.test/bundle.png", kicker: null, price: "1999", offer: null });
    expect(saved.headCode).toBeUndefined();
    expect(out.popup).toEqual(saved.popup);
    await expect(setup("admin")("set_page_popup")({ sub_account_id: SUB, page_id: PAGE, image_url: "javascript:alert(1)" })).rejects.toThrow(/https/);
    calls.length = 0;
    await setup("admin")("set_page_popup")({ sub_account_id: SUB, page_id: PAGE, form_id: null });
    expect((calls[0] as [string, string, Record<string, unknown>])[2].popup).toBeNull();
    // new_form creates the usual opt-in form for the pop-up, then applies the header fields given.
    calls.length = 0;
    pageRow = { id: PAGE, content: { theme: {}, seo: {}, sections: [] } };
    const made = (await setup("admin")("set_page_popup")({ sub_account_id: SUB, page_id: PAGE, new_form: true, heading: "Hair Growth Blueprint" })) as { popup: { formId: string } };
    expect(calls[0]).toEqual(["add_popup_form", PAGE]);
    expect(made.popup).toMatchObject({ formId: "form-new", heading: "Hair Growth Blueprint", subheading: "Enter your details below." });
    await expect(setup("admin")("set_page_popup")({ sub_account_id: SUB, page_id: PAGE, new_form: true, form_id: "44444444-2222-4333-8444-555555555555" })).rejects.toThrow(/not both/);
    pageRow = { id: PAGE, content: { html: "<html></html>" } };
    await expect(setup("admin")("set_page_popup")({ sub_account_id: SUB, page_id: PAGE, heading: "x" })).rejects.toThrow(/data-asr-popup-title/);
    await expect(setup("admin")("set_page_popup")({ sub_account_id: SUB, page_id: PAGE, new_form: true })).rejects.toThrow(/data-asr-popup-title/);
    pageRow = null;
  });

  it("set_page_fonts passes the fonts on; update_page keeps fonts its theme leaves out", async () => {
    const out = await setup("admin")("set_page_fonts")({ sub_account_id: SUB, page_id: PAGE, heading_font: "Playfair Display", body_font: null });
    expect(calls[0]).toEqual(["fonts", PAGE, { headingFont: "Playfair Display", bodyFont: null }]);
    expect(out).toMatchObject({ ok: true, headingFont: "Playfair Display", bodyFont: null });
    calls.length = 0;
    pageRow = { id: PAGE, content: { theme: { primaryColor: "#000000", style: "light", font: "sans", headingFont: "Montserrat", bodyFont: "Lato" }, seo: { title: "", description: "" }, sections: [] } };
    const theme = { primaryColor: "#123456", style: "dark", font: "serif" };
    await setup("admin")("update_page")({ sub_account_id: SUB, page_id: PAGE, page: { theme, seo: { title: "T", description: "" }, sections: [] } });
    expect((calls[0] as [string, string, { theme: unknown }])[2].theme).toEqual({ ...theme, headingFont: "Montserrat", bodyFont: "Lato" });
    calls.length = 0;
    // Given ones win; "" clears.
    await setup("admin")("update_page")({ sub_account_id: SUB, page_id: PAGE, page: { theme: { ...theme, headingFont: "Poppins", bodyFont: "" }, seo: { title: "T", description: "" }, sections: [] } });
    expect((calls[0] as [string, string, { theme: unknown }])[2].theme).toEqual({ ...theme, headingFont: "Poppins" });
    pageRow = null;
  });

  it("set_funnel_look sets every page's look (admins), and reads it with no fields", async () => {
    const out = await setup("admin")("set_funnel_look")({ sub_account_id: SUB, funnel_id: FUNNEL, primary_color: "#AA3366", style: "dark", heading_font: "Poppins", body_font: null });
    expect(calls).toEqual([["look", FUNNEL, { primaryColor: "#AA3366", style: "dark", font: undefined, headingFont: "Poppins", bodyFont: null }]]);
    expect(out).toMatchObject({ updatedPages: 3, skippedHtmlPages: 1, look: { style: "dark", headingFont: "Poppins" }, sectionPages: 3, htmlPages: 1 });
    calls.length = 0;
    const read = await setup("admin")("set_funnel_look")({ sub_account_id: SUB, funnel_id: FUNNEL });
    expect(calls).toEqual([]);
    expect(read).not.toHaveProperty("updatedPages");
    expect(read).toMatchObject({ look: { primaryColor: "#aa3366" } });
    await expect(setup("user")("set_funnel_look")({ sub_account_id: SUB, funnel_id: FUNNEL, style: "light" })).rejects.toThrow(/Only admins/);
  });

  it("set_funnel_look maps theme tokens, clears them, and leaves forms alone on request; get_funnel_look reads", async () => {
    const out = await setup("admin")("set_funnel_look")({
      sub_account_id: SUB,
      funnel_id: FUNNEL,
      background: "#FFFFFF",
      surface: "#f6faf3",
      text_color: "#1c232b",
      heading_color: "#0c1118",
      muted_color: "#5b6672",
      border_color: null,
      accent_2: "#1f6d0a",
      button_text: "#ffffff",
      radius: 18,
      button_radius: 40,
      apply_to_forms: false,
    });
    expect(calls).toEqual([
      ["look", FUNNEL, { tokens: { background: "#FFFFFF", surface: "#f6faf3", text: "#1c232b", heading: "#0c1118", muted: "#5b6672", border: null, accent2: "#1f6d0a", buttonText: "#ffffff", radius: 18, buttonRadius: 40 }, forms: false }],
    ]);
    expect(out).toMatchObject({ updatedPages: 3, updatedForms: 2, forms: 2, look: { tokens: { background: "#ffffff" } } });
    calls.length = 0;
    await setup("admin")("set_funnel_look")({ sub_account_id: SUB, funnel_id: FUNNEL, clear_tokens: true, accent_2: "#000000" });
    expect((calls[0] as [string, string, { tokens: unknown }])[2].tokens).toBeNull();
    calls.length = 0;
    // Reading needs no admin and changes nothing.
    expect(await setup("user")("get_funnel_look")({ sub_account_id: SUB, funnel_id: FUNNEL })).toMatchObject({ look: { primaryColor: "#aa3366", tokens: { background: "#ffffff" } }, sectionPages: 3, htmlPages: 1, forms: 2 });
    expect(calls).toEqual([]);
  });

  it("list_opportunities without a pipeline lists every pipeline", async () => {
    const out = (await setup("user")("list_opportunities")({ sub_account_id: SUB, status: "open" })) as { pipeline: string; stages: unknown[] }[];
    expect(out.map((p) => p.pipeline)).toEqual(["Sales", "Coaching"]);
    expect(calls).toEqual([["board", "p1"], ["board", "p2"]]);
    calls.length = 0;
    const one = (await setup("user")("list_opportunities")({ sub_account_id: SUB, pipeline_id: PAGE, status: "open" })) as { stageId: string }[];
    expect(one[0]!.stageId).toBe(`${PAGE}-s1`);
  });
});
