import { beforeEach, describe, expect, it, vi } from "vitest";

// list_review_requests / update_review_settings / send_review_request / set_review_shown with the core functions
// replaced: the module check, settings changed only where passed, delivery through the service role, and the widget link.
vi.mock("server-only", () => ({}));
const SUB = "33333333-2222-4333-8444-555555555555";
const REQ = "44444444-2222-4333-8444-555555555555";
const CONTACT = "55555555-2222-4333-8444-555555555555";
const calls: unknown[][] = [];
let settings = { reviewUrl: "https://g.page/r/x/review", message: "Hi {{first_name}} {{link}}", emailSubject: "How did we do?", saved: true };
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    getReviewSettings: async () => settings,
    reviewStats: async () => ({ sent: 1, opened: 1, rated: 1, average: 5, clicked: 0, feedback: 0, stars: [0, 0, 0, 0, 1] }),
    listReviewRequests: async (_tx: unknown, _s: string, opts: unknown) => (
      calls.push(["list", opts]),
      [{ id: REQ, contactId: CONTACT, contactName: "Priya Sharma", channel: "email", createdAt: new Date(0), openedAt: null, rating: 5, feedback: null, ratedAt: null, reviewClickedAt: null, testimonial: "Lovely", publicOk: true, shownAt: new Date(0) }]
    ),
    saveReviewSettings: async (_tx: unknown, _scope: unknown, input: typeof settings) => void (calls.push(["save", input]), (settings = { ...settings, ...input })),
    sendReviewRequest: async (_tx: unknown, _scope: unknown, input: unknown) => (calls.push(["send", input]), { requestId: REQ, queued: { messageId: "m" } }),
    deliverMessage: async () => (calls.push(["deliver"]), "sent"),
    setReviewShown: async (_tx: unknown, _s: string, id: string, shown: boolean) => void calls.push(["shown", id, shown]),
  };
});

const { reputationTools } = await import("../src/lib/mcp/tools-reputation");

function setup(modules = ["reputation"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => (calls.push(["service"]), fn({})),
    account: async () => ({ level: "user", modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  reputationTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP reputation tools", () => {
  beforeEach(() => void (calls.length = 0));

  it("lists requests with the customer's words and the widget link and embed code", async () => {
    const out = (await setup()("list_review_requests")({ sub_account_id: SUB, contact_id: CONTACT })) as Record<string, unknown>;
    expect(calls[0]).toEqual(["list", { contactId: CONTACT, limit: 100 }]);
    expect((out.requests as unknown[])[0]).toMatchObject({ id: REQ, contact: "Priya Sharma", rating: 5, testimonial: "Lovely", public_ok: true, shown: true });
    expect(out.widget_url).toBe(`https://crm.example.test/reviews/${SUB}`);
    expect(out.embed_code).toContain(`<iframe src="https://crm.example.test/reviews/${SUB}"`);
  });

  it("changes only the settings passed, sends through the service role, and shows a review", async () => {
    const run = setup();
    await run("update_review_settings")({ email_subject: "Quick favour?" });
    expect(calls[0]).toEqual(["save", { reviewUrl: "https://g.page/r/x/review", message: "Hi {{first_name}} {{link}}", emailSubject: "Quick favour?" }]);
    calls.length = 0;
    expect(await run("send_review_request")({ contact_id: CONTACT, channel: "whatsapp_qr" })).toEqual({ request_id: REQ, status: "sent" });
    expect(calls).toEqual([["send", { contactId: CONTACT, channel: "whatsapp_qr", origin: "https://crm.example.test" }], ["service"], ["deliver"]]);
    calls.length = 0;
    expect(await run("set_review_shown")({ request_id: REQ, shown: true })).toMatchObject({ request_id: REQ, shown: true, widget_url: `https://crm.example.test/reviews/${SUB}` });
    expect(calls).toEqual([["shown", REQ, true]]);
  });

  it("needs Reputation turned on for the person", async () => {
    await expect(setup(["contacts"])("list_review_requests")({})).rejects.toThrow("isn't turned on for you");
  });
});
