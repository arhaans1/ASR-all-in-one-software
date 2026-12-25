import { beforeEach, describe, expect, it, vi } from "vitest";

// create_form_from_spec, embed_form, set_page_popups, create_calendar_quick and embed_order_form with the core
// functions replaced: checks the argument mapping, module access and the reply.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
const real = await vi.importActual<typeof import("@asr/core")>("@asr/core");
const form = { id: "form-1", name: "Guide", status: "active", fields: [{ ...real.newField("email", "email"), required: true }], settings: { ...real.NEW_FORM_SETTINGS }, updatedAt: new Date() };
vi.mock("@asr/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@asr/core")>();
  return {
    ...actual,
    createFormForPage: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["create", input]), { form, redirectUrl: "https://x.test/p/s/thanks", nextStep: "Thanks", followsFunnel: true, funnelId: "f1", note: null }),
    embedForm: async (_tx: unknown, _scope: unknown, input: { pageId: string; mode: string }) => (
      calls.push(["embed", input]),
      { pageId: input.pageId, formId: "form-1", mode: input.mode, sectionId: null, popup: { id: "pp-abcd1234", href: "#popup:pp-abcd1234" }, buttons: [{ sectionId: "s1", path: "ctaHref", label: "Go" }], skippedButtons: [{ sectionId: "s2", path: "ctaHref", label: "Pricing" }], changed: "created", updated: false, changes: ["added the pop-up"], redirectUrl: null, funnel: null, followsFunnel: false }
    ),
    listPagePopups: async () => [
      { id: "main", name: "Guide", formId: "AAAAAAAA-2222-4333-8444-555555555555", href: "#popup" },
      { id: "pp-msg00001", name: "Exit", formId: null, href: "#popup:pp-msg00001" },
    ],
    popupFormNumbers: async (_tx: unknown, _s: string, ids: string[], days: number) => (
      calls.push(["numbers", ids, days]), { "aaaaaaaa-2222-4333-8444-555555555555": { views: 12, visitors: 9, submissions: 3 } }
    ),
    pagePopupNumbers: async (_tx: unknown, _s: string, pageId: string, days: number) => (
      calls.push(["page_numbers", pageId, days]), { "pp-msg00001": { opens: 5, visitors: 4, conversions: 0 } }
    ),
    setPagePopups: async (_tx: unknown, _s: string, pageId: string, list: unknown, opts: unknown) => (calls.push(["popups", pageId, list, opts]), []),
    createCalendarQuick: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["calendar", input]), { calendarId: "c1", name: "Discovery call", created: true, bookingUrl: "/book/c1" }),
    embedCalendar: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["embed_calendar", input]), { sectionId: "b1", added: true }),
    listPageButtons: async () => [
      { sectionId: "btn1", path: "href", label: "Join", where: "button element", href: "#popup:pp-x", action: { type: "popup", popupId: "pp-x", popupName: "Exit", popupKind: "message", onPage: true } },
      { sectionId: "hero", path: "ctaHref", label: "Next", where: "hero section", href: "https://x.test/p/s/thanks", action: { type: "step", stepName: "Thanks", pageId: "p2" } },
    ],
    setButtonAction: async (_tx: unknown, _s: string, input: unknown) => (
      calls.push(["button", input]), { href: "#form", action: { type: "scroll", to: "form" }, buttons: [{ sectionId: "btn1", path: "href", label: "Join" }] }
    ),
    formSubmissionFile: async (_tx: unknown, _s: string, formId: string, submissionId: string, path: string) => (
      calls.push(["file", formId, submissionId, path]), path.endsWith(".pdf") ? { path, name: "CV.pdf", size: 1200, type: "application/pdf" } : null
    ),
    formFileStore: () => ({ signedUrl: async (path: string, seconds: number, name: string) => `https://storage.test/${path}?exp=${seconds}&name=${name}` }),
    embedOrderForm: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["order", input]), { pageId: "p", productId: "pr1", productCreated: true, price: 9, currency: "INR", sectionId: "k1", added: true, checkoutUrl: "/pay/pr1" }),
  };
});
const { embedTools } = await import("../src/lib/mcp/tools-embeds");
const SUB = "11111111-2222-4333-8444-555555555555";
const PAGE = "33333333-2222-4333-8444-555555555555";

function setup(level: string, modules = ["funnels", "calendars", "payments"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    audience: async () => ({ links: "https://crm.example.test", pages: null, app: "https://crm.example.test", own: false }),
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, permissions: level === "user" ? [] : ["payments.manage", "settings.edit"], subAccount: { timezone: "Asia/Kolkata" }, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  embedTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP embed tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("create_form_from_spec makes the form for the page and puts it in a pop-up its buttons open", async () => {
    const out = (await setup("admin")("create_form_from_spec")({
      sub_account_id: SUB,
      name: "Guide",
      fields: [{ kind: "full_name", required: true }, { kind: "email", required: true }, { kind: "phone", label: "WhatsApp", required: true }],
      tags: ["guide"],
      page_id: PAGE,
      embed: "cta",
      popup: { name: "Get the guide", trigger: "delay", delay_seconds: 5 },
    })) as Record<string, unknown>;
    expect(calls[0]).toEqual(["create", expect.objectContaining({ name: "Guide", pageId: PAGE, settings: { tags: ["guide"], theme: { matchPage: true } }, fields: expect.arrayContaining([expect.objectContaining({ kind: "phone", label: "WhatsApp" })]) })]);
    expect(calls[1]).toEqual(["embed", { pageId: PAGE, formId: "form-1", mode: "cta", popup: { name: "Get the guide", trigger: "delay", delaySeconds: 5 } }]);
    expect(out).toMatchObject({ form_id: "form-1", after_submit: { redirect_url: "https://x.test/p/s/thanks", next_step: "Thanks" }, follows_funnel: true, placed: { popup: { href: "#popup:pp-abcd1234" }, changed: "created", updated: false, changes: ["added the pop-up"], skipped_buttons: [{ sectionId: "s2" }] } });
    await expect(setup("admin")("create_form_from_spec")({ name: "X", fields: [{ kind: "email" }], embed: "inline" })).rejects.toThrow(/page_id/);
  });

  it("embed_form maps chosen buttons; set_page_popups maps messages; access is checked", async () => {
    await setup("admin")("embed_form")({ page_id: PAGE, form_id: "form-1", mode: "cta", buttons: [{ section_id: "s1", path: "plans.0.ctaHref" }] });
    expect(calls[0]![1]).toMatchObject({ buttons: [{ sectionId: "s1", path: "plans.0.ctaHref" }] });
    await setup("admin")("set_page_popups")({ page_id: PAGE, popups: [{ name: "Exit", trigger: "exit", message: { heading: "Wait", cta_label: "Claim", cta_href: "/offer" } }] });
    expect(calls[1]).toEqual(["popups", PAGE, [{ name: "Exit", trigger: "exit", formId: null, message: { heading: "Wait", body: null, imageUrl: null, ctaLabel: "Claim", ctaHref: "/offer" } }], { removeMain: false }]);
    await setup("admin")("set_page_popups")({ page_id: PAGE, popups: [], remove_main: true });
    expect(calls[2]).toEqual(["popups", PAGE, [], { removeMain: true }]);
    await expect(setup("admin", ["contacts"])("embed_form")({ page_id: PAGE, form_id: "form-1", mode: "inline" })).rejects.toThrow(/isn't turned on/);
  });

  it("list_page_popups adds each pop-up's numbers on the page, and its form's, only when asked", async () => {
    const plain = (await setup("user")("list_page_popups")({ page_id: PAGE })) as Record<string, unknown>[];
    expect(plain[0]).not.toHaveProperty("numbers");
    expect(calls).toEqual([]);
    const out = (await setup("user")("list_page_popups")({ page_id: PAGE, with_numbers: true, days: 7 })) as Record<string, unknown>[];
    expect(calls).toEqual([["numbers", ["AAAAAAAA-2222-4333-8444-555555555555"], 7], ["page_numbers", PAGE, 7]]);
    expect(out[0]).toMatchObject({ numbers: { views: 12, visitors: 9, submissions: 3 }, page_numbers: { opens: 0, visitors: 0, conversions: 0 } });
    expect(out[1]).not.toHaveProperty("numbers");
    expect(out[1]).toMatchObject({ page_numbers: { opens: 5, visitors: 4, conversions: 0 } });
  });

  it("get_form_file signs a 10-minute link only for a file the person's own read of the response lists", async () => {
    const FORM = "44444444-2222-4333-8444-555555555555";
    const RESP = "55555555-2222-4333-8444-555555555555";
    const out = await setup("member")("get_form_file")({ sub_account_id: SUB, form_id: FORM, submission_id: RESP, path: `${SUB}/${FORM}/x.pdf` });
    expect(calls[0]).toEqual(["file", FORM, RESP, `${SUB}/${FORM}/x.pdf`]);
    expect(out).toEqual({ name: "CV.pdf", size: 1200, type: "application/pdf", link: `https://storage.test/${SUB}/${FORM}/x.pdf?exp=600&name=CV.pdf` });
    await expect(setup("member")("get_form_file")({ sub_account_id: SUB, form_id: FORM, submission_id: RESP, path: "elsewhere.webp" })).rejects.toThrow("no such file");
    await expect(setup("member", ["calendars"])("get_form_file")({ sub_account_id: SUB, form_id: FORM, submission_id: RESP, path: "x.pdf" })).rejects.toThrow();
  });

  it("list_page_buttons and set_button_action use snake_case and map the action", async () => {
    const listed = await setup("user")("list_page_buttons")({ page_id: PAGE });
    expect(listed).toEqual([
      { section_id: "btn1", path: "href", label: "Join", where: "button element", href: "#popup:pp-x", action: { type: "popup", popup_id: "pp-x", popup_name: "Exit", popup_kind: "message", on_page: true } },
      { section_id: "hero", path: "ctaHref", label: "Next", where: "hero section", href: "https://x.test/p/s/thanks", action: { type: "step", step_name: "Thanks", page_id: "p2" } },
    ]);
    const out = await setup("user")("set_button_action")({ page_id: PAGE, buttons: [{ section_id: "btn1" }], action: { type: "popup", popup_id: "pp-x" } });
    expect(calls[0]).toEqual(["button", { pageId: PAGE, buttons: [{ sectionId: "btn1", path: undefined }], action: { type: "popup", popupId: "pp-x" } }]);
    expect(out).toEqual({ href: "#form", action: { type: "scroll", to: "form" }, buttons: [{ section_id: "btn1", path: "href", label: "Join" }], editor_url: `https://crm.example.test/s/${SUB}/pages/${PAGE}` });
    await setup("user")("set_button_action")({ page_id: PAGE, buttons: [{ section_id: "hero", path: "ctaHref" }], action: { type: "step", step: "next" } });
    expect(calls[1]).toEqual(["button", { pageId: PAGE, buttons: [{ sectionId: "hero", path: "ctaHref" }], action: { type: "step", step: "next" } }]);
    await expect(setup("user", ["contacts"])("set_button_action")({ page_id: PAGE, buttons: [{ section_id: "x" }], action: { type: "none" } })).rejects.toThrow(/isn't turned on/);
  });

  it("create_calendar_quick and embed_order_form", async () => {
    const cal = await setup("admin")("create_calendar_quick")({ name: "Discovery call", duration_minutes: 30, page_id: PAGE });
    expect(calls[0]).toEqual(["calendar", expect.objectContaining({ name: "Discovery call", durationMinutes: 30 })]);
    expect(calls[1]).toEqual(["embed_calendar", { pageId: PAGE, calendarId: "c1" }]);
    expect(cal).toMatchObject({ bookingUrl: "https://crm.example.test/book/c1", placed: { sectionId: "b1" } });
    await expect(setup("user")("create_calendar_quick")({ name: "X", duration_minutes: 30 })).rejects.toThrow(/Only admins/);
    const order = await setup("admin")("embed_order_form")({ page_id: PAGE, product: { name: "Test", price: 9 } });
    expect(calls[2]).toEqual(["order", expect.objectContaining({ pageId: PAGE, product: { name: "Test", price: 9, currency: "INR", description: undefined } })]);
    expect(order).toMatchObject({ checkoutUrl: "https://crm.example.test/pay/pr1" });
  });

  it("embed_calendar as a Book a call pop-up its buttons open; set_page_popups takes calendar_id", async () => {
    await setup("user")("embed_calendar")({ page_id: PAGE, calendar_id: "c1", mode: "cta", popup: { name: "Book", size: "lg" }, buttons: [{ section_id: "s1" }] });
    expect(calls[0]).toEqual(["embed_calendar", expect.objectContaining({ pageId: PAGE, calendarId: "c1", mode: "cta", popup: expect.objectContaining({ name: "Book", size: "lg" }), buttons: [{ sectionId: "s1", path: undefined }] })]);
    await setup("admin")("set_page_popups")({ page_id: PAGE, popups: [{ name: "Call", calendar_id: "AAAAAAAA-2222-4333-8444-555555555555" }] });
    expect(calls[1]).toEqual(["popups", PAGE, [expect.objectContaining({ name: "Call", formId: null, calendarId: "AAAAAAAA-2222-4333-8444-555555555555", message: null })], { removeMain: false }]);
  });

  it("embed_order_form as a Buy now pop-up its buttons open; set_page_popups takes product_id", async () => {
    await setup("admin")("embed_order_form")({ page_id: PAGE, product_id: "BBBBBBBB-2222-4333-8444-555555555555", mode: "cta", popup: { name: "Buy", size: "md" }, buttons: [{ section_id: "s1", path: "ctaHref" }] });
    expect(calls[0]).toEqual([
      "order",
      expect.objectContaining({ pageId: PAGE, productId: "BBBBBBBB-2222-4333-8444-555555555555", mode: "cta", popup: expect.objectContaining({ name: "Buy", size: "md" }), buttons: [{ sectionId: "s1", path: "ctaHref" }] }),
    ]);
    await setup("admin")("embed_order_form")({ page_id: PAGE, product_id: "BBBBBBBB-2222-4333-8444-555555555555", mode: "popup" });
    expect(calls[1]).toEqual(["order", expect.objectContaining({ mode: "popup", buttons: undefined })]);
    await setup("admin")("set_page_popups")({ page_id: PAGE, popups: [{ name: "Buy", product_id: "BBBBBBBB-2222-4333-8444-555555555555" }] });
    expect(calls[2]).toEqual(["popups", PAGE, [expect.objectContaining({ name: "Buy", formId: null, productId: "BBBBBBBB-2222-4333-8444-555555555555", message: null })], { removeMain: false }]);
  });
});
