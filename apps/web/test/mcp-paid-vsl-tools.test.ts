import { beforeEach, describe, expect, it, vi } from "vitest";

// The Paid VSL MCP tools with the core functions replaced: arguments are mapped from the tools' snake_case to the core
// inputs, writes are admin-only, reads need the module turned on, and results carry live links. list_funnels' type
// filter (tools-pages) is covered here too; delete_funnel's delete_parts in mcp-page-manage.test.ts. The core functions themselves are tested against a
// real database in packages/core/test/paid-vsl.test.ts.
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const FUNNEL = "22222222-2222-4333-8444-555555555555";
const CAL = "33333333-2222-4333-8444-555555555555";
const CONTACT = "44444444-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
const overview = {
  id: FUNNEL,
  name: "VSL",
  status: "draft",
  settings: { price: "₹99" },
  landing: { pageId: "p1", slug: "vsl", hero: null, popup: null },
  watch: { pageId: "p2", slug: "vsl-watch", player: null },
  booking: { pageId: "p3", slug: null, calendar: null },
};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    instantiateFunnelTemplate: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["create", input]), { id: FUNNEL, name: "VSL" }),
    paidVslOverview: async (_tx: unknown, sub: string, id: string) => (calls.push(["overview", sub, id]), overview),
    updatePaidVsl: async (_tx: unknown, _scope: unknown, id: string, input: Record<string, unknown>) => {
      calls.push(["update", id, input]);
      const changed = Object.entries(input).filter(([, v]) => v !== undefined).map(([k]) => k);
      return { changed, live: false };
    },
    setPaidVslFollowup: async (_tx: unknown, _s: string, id: string, input: unknown) => (calls.push(["followup", id, input]), { workflowId: "w1", status: "paused", reminders: [] }),
    paidVslLeads: async (_tx: unknown, _s: string, id: string, opts: unknown) => (calls.push(["leads", id, opts]), { total: 0, leads: [] }),
    paidVslPayments: async (_tx: unknown, _s: string, id: string, opts: unknown) => (calls.push(["payments", id, opts]), { productId: "x", payments: [] }),
    paidVslWatchProgress: async (_tx: unknown, _s: string, id: string, opts: unknown) => (calls.push(["watch", id, opts]), { watchers: [] }),
    folderNames: async () => new Map([["f1", "Masterclasses"]]),
    listFunnelsOverview: async (_tx: unknown, _s: string, q: { type?: string }) => {
      const base = { steps: 2, firstSlug: "vsl", domain: null, visitors: 10, optIns: 4, sales: 1, revenue: { INR: 69900 }, updatedAt: new Date("2026-12-01T00:00:00Z") };
      return [
        { ...base, id: FUNNEL, name: "VSL", type: "paid_vsl_call", status: "draft", folderId: "f1" },
        { ...base, id: CAL, name: "Webinar", type: "free_webinar", status: "published", folderId: null },
      ].filter((f) => !q.type || f.type === q.type);
    },
  };
});

const { paidVslTools } = await import("../src/lib/mcp/tools-paid-vsl");
const { pageTools } = await import("../src/lib/mcp/tools-pages");

function setup(level: string, modules = ["funnels", "contacts", "payments"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const meta = new Map<string, unknown>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>, opts?: unknown) => (tools.set(name, run), meta.set(name, opts))) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    audience: async () => ({ links: "https://crm.example.test", pages: null, app: "https://crm.example.test", own: false }),
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  paidVslTools(tool, ctx as never);
  pageTools(tool, ctx as never);
  return { run: (name: string) => tools.get(name)!, meta: (name: string) => meta.get(name) };
}

describe("Paid VSL MCP tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("create_paid_vsl_funnel makes a paid_vsl_call funnel with the settings passed and returns the overview with live links", async () => {
    const out = (await setup("admin").run("create_paid_vsl_funnel")({ sub_account_id: SUB, name: "VSL", price: "₹199", video_url: "https://vimeo.com/1", book_after_minutes: 30, calendar_id: CAL, whatsapp_channel: "none", timezone: "Asia/Kolkata" })) as Record<string, any>;
    expect(calls[0]).toEqual(["create", { type: "paid_vsl_call", name: "VSL", settings: { price: "₹199", bookAfterMinutes: 30, timezone: "Asia/Kolkata", whatsappChannel: "none", videoUrl: "https://vimeo.com/1", calendarId: CAL } }]);
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/funnels/${FUNNEL}`);
    expect(out.landing.liveUrl).toBe(`https://crm.example.test/p/${SUB}/vsl`);
    expect(out.watch.liveUrl).toBe(`https://crm.example.test/p/${SUB}/vsl-watch`);
    expect(out.booking.liveUrl).toBeNull();
    expect(out.next).toContain("publish_funnel");
  });

  it("update_paid_vsl_funnel maps every group to the core input", async () => {
    const q = [{ id: "goal", label: "Your goal?", kind: "text", required: true, options: [] }];
    const out = (await setup("admin").run("update_paid_vsl_funnel")({
      funnel_id: FUNNEL,
      price: "₹149",
      gateway: "payu",
      video_url: "https://youtu.be/x",
      book_after_minutes: 40,
      calendar_id: null,
      whatsapp_channel: "qr",
      landing: { heading: "H", subheading: null, cta_label: "Go" },
      popup: { heading: "P", subheading: "S", submit_label: "Pay", success_message: "Thanks" },
      player: { heading: "W", subheading: null, video_url: null, unlock_minutes: 5, cta_label: "Book", unlock_tag: "t", locked_text: "L", unlock_note: "Your call link unlocks in {time}" },
      qualifying_questions: q,
      stage_names: { paid: "Bought" },
    })) as Record<string, any>;
    expect(calls[0]).toEqual([
      "update",
      FUNNEL,
      {
        price: "₹149",
        gateway: "payu",
        videoUrl: "https://youtu.be/x",
        bookAfterMinutes: 40,
        calendarId: null,
        whatsappChannel: "qr",
        landing: { heading: "H", subheading: null, ctaLabel: "Go" },
        popup: { heading: "P", subheading: "S", submitLabel: "Pay", successMessage: "Thanks" },
        player: { heading: "W", subheading: null, videoUrl: null, unlockMinutes: 5, ctaLabel: "Book", unlockTag: "t", lockedText: "L", unlockNote: "Your call link unlocks in {time}" },
        qualifyingQuestions: q,
        stageNames: { paid: "Bought" },
      },
    ]);
    expect(out.liveNow).toBe(false);
    expect(out.funnel.id).toBe(FUNNEL);
  });

  it("update_paid_vsl_funnel passes the player's own button HTML through (null = the default button)", async () => {
    const html = '<a href="{href}" class="cta">Book my call</a><style>.cta{background:#b2f64d}</style>';
    await setup("admin").run("update_paid_vsl_funnel")({ funnel_id: FUNNEL, player: { unlock_button_html: html } });
    await setup("admin").run("update_paid_vsl_funnel")({ funnel_id: FUNNEL, player: { unlock_button_html: null } });
    expect((calls[0]![2] as { player: Record<string, unknown> }).player.unlockButtonHtml).toBe(html);
    expect((calls[2]![2] as { player: Record<string, unknown> }).player.unlockButtonHtml).toBeNull();
  });

  it("the player's button HTML input is limited and blank means the default button", async () => {
    const { paidVslUpdateInput } = await import("@asr/core");
    expect(paidVslUpdateInput.parse({ player: { unlockButtonHtml: "   " } }).player?.unlockButtonHtml).toBeNull();
    expect(paidVslUpdateInput.parse({ player: { unlockButtonHtml: '<a href="{href}">Go</a>' } }).player?.unlockButtonHtml).toBe('<a href="{href}">Go</a>');
    expect(() => paidVslUpdateInput.parse({ player: { unlockButtonHtml: "x".repeat(20_001) } })).toThrow();
  });

  it("update_paid_vsl_funnel with nothing to change is refused", async () => {
    await expect(setup("admin").run("update_paid_vsl_funnel")({ funnel_id: FUNNEL })).rejects.toThrow("Pass at least one thing to change.");
  });

  it("set_paid_vsl_followup maps reminders and enabled", async () => {
    await setup("admin").run("set_paid_vsl_followup")({ funnel_id: FUNNEL, enabled: false, reminders: [{ after_minutes: 30, email_subject: "S", email_body: "B", whatsapp_text: "W" }] });
    expect(calls[0]).toEqual(["followup", FUNNEL, { enabled: false, reminders: [{ afterMinutes: 30, emailSubject: "S", emailBody: "B", whatsappText: "W" }] }]);
  });

  it("the readers pass their filters and paging through and are marked read-only", async () => {
    const s = setup("user");
    await s.run("get_paid_vsl_funnel")({ funnel_id: FUNNEL });
    await s.run("list_paid_vsl_leads")({ funnel_id: FUNNEL, stage: "paid", limit: 10, offset: 5 });
    await s.run("list_paid_vsl_payments")({ funnel_id: FUNNEL, status: "paid", limit: 50, offset: 0 });
    await s.run("get_vsl_watch_progress")({ funnel_id: FUNNEL, contact_id: CONTACT, limit: 50, offset: 0 });
    expect(calls).toEqual([
      ["overview", SUB, FUNNEL],
      ["leads", FUNNEL, { stage: "paid", limit: 10, offset: 5 }],
      ["payments", FUNNEL, { status: "paid", limit: 50, offset: 0 }],
      ["watch", FUNNEL, { contactId: CONTACT, limit: 50, offset: 0 }],
    ]);
    for (const n of ["get_paid_vsl_funnel", "list_paid_vsl_leads", "list_paid_vsl_payments", "get_vsl_watch_progress"]) expect(s.meta(n)).toEqual({ readOnly: true });
  });

  it("writes are admin-only; reads need the module turned on", async () => {
    const user = setup("user");
    for (const n of ["create_paid_vsl_funnel", "update_paid_vsl_funnel", "set_paid_vsl_followup"]) await expect(user.run(n)({ name: "x", funnel_id: FUNNEL, price: "1" })).rejects.toThrow("Only admins can change funnels.");
    await expect(setup("admin", []).run("get_paid_vsl_funnel")({ funnel_id: FUNNEL })).rejects.toThrow("isn't turned on for you");
    await expect(setup("admin", ["funnels"]).run("list_paid_vsl_payments")({ funnel_id: FUNNEL })).rejects.toThrow("isn't turned on for you");
    expect(calls).toEqual([]);
  });

  it("list_funnels filters by type and returns folder and 30-day numbers", async () => {
    const s = setup("admin");
    expect(await s.run("list_funnels")({ type: "paid_vsl_call" })).toEqual([
      {
        id: FUNNEL,
        name: "VSL",
        type: "paid_vsl_call",
        status: "draft",
        folder: { id: "f1", name: "Masterclasses" },
        steps: 2,
        firstPage: "/vsl",
        domain: null,
        visitors30d: 10,
        optIns30d: 4,
        optInRate30d: 0.4,
        sales30d: 1,
        revenue30d: { INR: 699 },
        updatedAt: "2026-12-01T00:00:00.000Z",
        url: `https://crm.example.test/s/${SUB}/funnels/${FUNNEL}`,
      },
    ]);
    expect(await s.run("list_funnels")({})).toHaveLength(2);
  });
});
