import { beforeEach, describe, expect, it, vi } from "vitest";

// connect_payment_gateway / get_payment_gateway_status: the keys go to connectPaymentAccount (which checks them
// with the provider and encrypts them) and never come back in a reply, an error or a log line.
vi.mock("server-only", () => ({}));
const calls: unknown[][] = [];
let rows: { provider: string; publicKey: string | null; keyHint: string | null; testMode: number; hasWebhookSecret: boolean }[] = [];
let fail: Error | null = null;
let hookRefused = false;
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    connectPaymentAccount: async (_tx: unknown, scope: unknown, input: { provider: string; mode?: "test" | "live"; publicKey?: string; secret: string; webhookSecret?: string }) => {
      calls.push(["connect", scope, input]);
      if (fail) throw fail;
      real.paymentAccountInput.parse(input);
      const testMode = input.mode ? input.mode === "test" : /_test_/.test(input.publicKey ?? input.secret);
      rows = [
        ...rows.filter((r) => r.provider !== input.provider),
        { provider: input.provider, publicKey: input.publicKey ?? null, keyHint: input.secret.slice(-4), testMode: testMode ? 1 : 0, hasWebhookSecret: !!input.webhookSecret || input.provider === "payu" || input.provider === "cashfree" },
      ];
      return { webhookMissing: hookRefused };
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
    account: async () => ({ level, modules, features: {}, permissions: level === "user" ? [] : ["payments.manage", "settings.edit"], scope: { agencyId: "a", subAccountId: SUB, userId: "u" } }),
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
      { provider: "payu", connected: false, mode: null, keyLast4: null },
      { provider: "cashfree", connected: false, mode: null, keyLast4: null },
      { provider: "instamojo", connected: false, mode: null, keyLast4: null },
      { provider: "paypal", connected: false, mode: null, keyLast4: null },
    ]);
  });

  it("connects PayU, Cashfree and Instamojo with an explicit mode (one-time payments only), never echoing the keys", async () => {
    const CF_SECRET = "cfsk_ma_test_9876abcdWXYZ";
    const cf = await setup("admin")("connect_payment_gateway")({ provider: "cashfree", mode: "test", key_id: "TEST12345APP", key_secret: CF_SECRET });
    expect(calls.at(-1)).toEqual(["connect", { agencyId: "a", subAccountId: SUB, userId: "u" }, { provider: "cashfree", mode: "test", publicKey: "TEST12345APP", secret: CF_SECRET }]);
    expect(cf).toEqual({
      provider: "cashfree",
      connected: true,
      mode: "test",
      keyLast4: "WXYZ",
      webhookUrl: `https://crm.example.test/api/payments/webhook/cashfree/${SUB}`,
      note: expect.stringContaining("One-time payments only"),
    });
    expect(JSON.stringify(cf)).not.toContain(CF_SECRET);
    const payu = await setup("admin")("connect_payment_gateway")({ provider: "payu", mode: "live", key_id: "gtKFFx", key_secret: "eCwWELxi1234" });
    expect(payu).toMatchObject({ provider: "payu", mode: "live", keyLast4: "1234" });
    await setup("admin")("connect_payment_gateway")({ provider: "instamojo", mode: "test", key_id: "clientid1234567890", key_secret: "clientsecret1234567890", webhook_secret: "privatesalt12345" });
    expect(calls.at(-1)![2]).toEqual({ provider: "instamojo", mode: "test", publicKey: "clientid1234567890", secret: "clientsecret1234567890", webhookSecret: "privatesalt12345" });
    expect((await setup("admin")("get_payment_gateway_status")({})) as { provider: string; connected: boolean }[]).toEqual(
      expect.arrayContaining([expect.objectContaining({ provider: "payu", connected: true, mode: "live" }), expect.objectContaining({ provider: "instamojo", connected: true, mode: "test" })]),
    );

    // Missing pieces are named, and nothing is saved.
    const before = calls.length;
    await expect(setup("admin")("connect_payment_gateway")({ provider: "cashfree", key_id: "TEST12345APP", key_secret: CF_SECRET })).rejects.toThrow("mode");
    await expect(setup("admin")("connect_payment_gateway")({ provider: "payu", mode: "test", key_secret: "eCwWELxi1234" })).rejects.toThrow("merchant key");
    await expect(setup("admin")("connect_payment_gateway")({ provider: "instamojo", mode: "test", key_id: "clientid1234567890", key_secret: "clientsecret1234567890" })).rejects.toThrow("private salt");
    expect(calls.length).toBe(before);
    // Test keys in Live mode are refused by the input's own check.
    await expect(setup("admin")("connect_payment_gateway")({ provider: "cashfree", mode: "live", key_id: "TEST12345APP", key_secret: CF_SECRET })).rejects.toThrow("pick Test");
  });

  it("connects PayPal with a mode, says what it can't take, and whether its webhook was added", async () => {
    const PP = { provider: "paypal", mode: "live", key_id: "AYSq3RDGsmBLJE-otTkBtM-jBRd1TCQwFf9RGfwddNXWz0uFU9ztymyl", key_secret: "EGnHDxD_qRPdaLdZz8iCr8N7_MzF-YHPTkjs6NKYQvQSBngp4PTTVWkP" };
    const ok = (await setup("admin")("connect_payment_gateway")(PP)) as { note?: string };
    expect(ok).toMatchObject({ provider: "paypal", connected: true, mode: "live", keyLast4: "VWkP" });
    expect(JSON.stringify(ok)).toContain("INR");
    expect(JSON.stringify(ok)).not.toContain(PP.key_secret);
    hookRefused = true;
    const missing = await setup("admin")("connect_payment_gateway")(PP);
    hookRefused = false;
    expect(JSON.stringify(missing)).toMatch(/webhook/i);
    await expect(setup("admin")("connect_payment_gateway")({ ...PP, mode: undefined })).rejects.toThrow("mode");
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
    await expect(setup("user")("connect_payment_gateway")({ provider: "razorpay", key_id: KEY_ID, key_secret: SECRET })).rejects.toThrow("can connect payment gateways.");
    await expect(setup("user")("get_payment_gateway_status")({})).rejects.toThrow("Only admins");
    await expect(setup("admin", ["contacts"])("get_payment_gateway_status")({})).rejects.toThrow("isn't turned on for you");
    expect(calls).toEqual([]);
  });
});

