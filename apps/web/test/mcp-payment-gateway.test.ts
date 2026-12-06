import { beforeEach, describe, expect, it, vi } from "vitest";

// connect_payment_gateway / get_payment_gateway_status: the keys go to connectPaymentAccount (which checks them
// with the provider and encrypts them) and never come back in a reply, an error or a log line.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
let rows: { provider: string; publicKey: string | null; keyHint: string | null; testMode: number; hasWebhookSecret: boolean }[] = [];
let fail: Error | null = null;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    connectPaymentAccount: async (_tx: unknown, scope: unknown, input: { provider: string; publicKey?: string; secret: string; webhookSecret?: string }) => {
      calls.push(["connect", scope, input]);
      if (fail) throw fail;
      real.paymentAccountInput.parse(input);
      rows = [{ provider: input.provider, publicKey: input.publicKey ?? null, keyHint: input.secret.slice(-4), testMode: /_test_/.test(input.publicKey ?? input.secret) ? 1 : 0, hasWebhookSecret: !!input.webhookSecret }];
    },
    listPaymentAccounts: async () => rows,
  };
});

const real = await vi.importActual<typeof import("@asr/core")>("@asr/core");
const { paymentGatewayTools } = await import("../src/lib/mcp/tools-payment-gateway");
const SUB = "33333333-2222-4333-8444-555555555555";
const KEY_ID = "rzp_live_AbCdEf123456";
const SECRET = "s3cr3tKeyValue9876WXYZ";
const HOOK = "hook-secret-value-1234";

function setup(level: string, modules = ["payments"]) {
  const tools = new Map<string, (args: Record<string, unknown>) => Promise<unknown>>();
  const tool = ((name: string, _d: string, _i: unknown, run: (a: Record<string, unknown>) => Promise<unknown>) => void tools.set(name, run)) as never;
  const ctx = {
    userId: "u",
    origin: "https://crm.example.test",
    as: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    service: async <T,>(fn: (tx: unknown) => Promise<T>) => fn({}),
    account: async () => ({ level, modules, features: {}, scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
  };
  paymentGatewayTools(tool, ctx as never);
  return (name: string) => tools.get(name)!;
}

describe("MCP payment gateway tools", () => {
  beforeEach(() => {
    calls.length = 0;
    rows = [];
    fail = null;
  });

  it("connects Razorpay through connectPaymentAccount and replies with connected / mode / last 4 only", async () => {
    const out = await setup("admin")("connect_payment_gateway")({ sub_account_id: SUB, provider: "razorpay", key_id: KEY_ID, key_secret: SECRET, webhook_secret: HOOK });
    expect(calls).toEqual([["connect", { agencyId: "a", subAccountId: SUB, userId: "u" }, { provider: "razorpay", publicKey: KEY_ID, secret: SECRET, webhookSecret: HOOK }]]);
    expect(out).toEqual({ provider: "razorpay", connected: true, mode: "live", keyLast4: "WXYZ", webhookUrl: `https://crm.example.test/api/payments/webhook/razorpay/${SUB}` });
    const text = JSON.stringify(out);
    for (const s of [SECRET, HOOK, KEY_ID]) expect(text).not.toContain(s);
  });

  it("status lists both providers without the key id or secrets; without a webhook secret the reply says what's missing", async () => {
    const connect = await setup("owner")("connect_payment_gateway")({ provider: "stripe", key_secret: "sk_test_1234567890abcdEFGH" });
    expect(connect).toMatchObject({ provider: "stripe", mode: "test", keyLast4: "EFGH", note: expect.stringContaining("webhook secret") });
    expect(await setup("admin")("get_payment_gateway_status")({})).toEqual([
      { provider: "razorpay", connected: false, mode: null, keyLast4: null },
      { provider: "stripe", connected: true, mode: "test", keyLast4: "EFGH" },
    ]);
  });

  it("a rejected key or bad input says why without echoing the value", async () => {
    fail = new real.UserFacingError("The payment provider rejected these keys.");
    await expect(setup("admin")("connect_payment_gateway")({ provider: "razorpay", key_id: KEY_ID, key_secret: SECRET })).rejects.toThrow("The payment provider rejected these keys.");
    fail = null;
    const bad = setup("admin")("connect_payment_gateway")({ provider: "razorpay", key_id: "not-a-key", key_secret: SECRET });
    await expect(bad).rejects.toThrow("Razorpay key ids start with rzp_test_ or rzp_live_");
    await bad.catch((e: Error) => expect(e.message).not.toContain("not-a-key"));
    await expect(setup("admin")("connect_payment_gateway")({ provider: "razorpay", key_secret: SECRET })).rejects.toThrow("needs the key id");
  });

  it("an unexpected error is logged without its details (a database error carries the query's values)", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    fail = Object.assign(new Error(`Failed query: insert ... params: ${SECRET}`), { name: "DrizzleQueryError" });
    await expect(setup("admin")("connect_payment_gateway")({ provider: "razorpay", key_id: KEY_ID, key_secret: SECRET })).rejects.toThrow("Couldn't save the keys.");
    expect(log).toHaveBeenCalledWith("connect_payment_gateway failed", "DrizzleQueryError");
    expect(JSON.stringify(log.mock.calls)).not.toContain(SECRET);
    log.mockRestore();
  });

  it("is admin-only with Payments, for status too", async () => {
    await expect(setup("user")("connect_payment_gateway")({ provider: "razorpay", key_id: KEY_ID, key_secret: SECRET })).rejects.toThrow("Only admins can connect payment accounts.");
    await expect(setup("user")("get_payment_gateway_status")({})).rejects.toThrow("Only admins");
    await expect(setup("admin", ["contacts"])("get_payment_gateway_status")({})).rejects.toThrow("isn't turned on for you");
    expect(calls).toEqual([]);
  });
});

