import { describe, expect, it, vi } from "vitest";

// request_payment over MCP (docs/CONVERSATIONS.md "Request a payment"): the inbox's Request payment, with an optional
// send on a channel (core functions replaced; packages/core/test/payment-request.test.ts covers the database side).
vi.mock("server-only", () => ({}));
const SUB = "11111111-2222-4333-8444-555555555555";
const CONTACT = "22222222-2222-4333-8444-555555555555";
const DOC = "33333333-2222-4333-8444-555555555555";
const calls: { made?: unknown; sent?: unknown; delivered?: unknown } = {};
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    createPaymentRequest: async (_tx: unknown, scope: unknown, contactId: string, input: unknown, origin: string) => {
      calls.made = { scope, contactId, input, origin };
      const link = `${origin}/doc/tok`;
      return { documentId: DOC, number: "INV-7", total: 236_000, currency: "INR", link, online: true, message: `Here is your payment link for Coaching call (₹2,360.00): ${link}` };
    },
    sendDocument: async (_tx: unknown, _scope: unknown, id: string, input: unknown) => {
      calls.sent = { id, input };
      return { link: "https://crm.example.test/doc/tok", queued: { id: "q1" } };
    },
    deliverDocumentMessage: async (_tx: unknown, _id: string, queued: unknown) => {
      calls.delivered = queued;
      return "sent";
    },
  };
});

const { documentTools } = await import("../src/lib/mcp/tools-documents");

function setup() {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level: "admin", scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  documentTools(tool, ctx as never);
  return tools.get("request_payment")!;
}

describe("MCP: request_payment", () => {
  it("makes the invoice and returns its link and message without sending", async () => {
    const out = (await setup()({ sub_account_id: SUB, contact_id: CONTACT, description: "Coaching call", amount: 2000, gst_rate: 18 })) as Record<string, unknown>;
    expect(calls.made).toMatchObject({ contactId: CONTACT, input: { description: "Coaching call", amount: 2000, gstRate: 18 }, origin: "https://crm.example.test" });
    expect(out).toMatchObject({ documentId: DOC, number: "INV-7", total: 2360, payOnline: true, link: "https://crm.example.test/doc/tok" });
    expect(out.url).toBe(`https://crm.example.test/s/${SUB}/payments/documents/${DOC}`);
    expect(out.status).toBeUndefined();
    expect(calls.sent).toBeUndefined();
  });

  it("sends the message on a channel, with the link placed where it was", async () => {
    const out = (await setup()({ sub_account_id: SUB, contact_id: CONTACT, description: "Coaching call", amount: 2000, gst_rate: 0, channel: "whatsapp_qr" })) as Record<string, unknown>;
    expect(calls.sent).toEqual({ id: DOC, input: { channel: "whatsapp_qr", origin: "https://crm.example.test", message: "Here is your payment link for Coaching call (₹2,360.00): {{link}}" } });
    expect(calls.delivered).toEqual({ id: "q1" });
    expect(out.status).toBe("sent");
  });
});
