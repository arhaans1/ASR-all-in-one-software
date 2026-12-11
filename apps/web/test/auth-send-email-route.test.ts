import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The Supabase Send Email Hook end to end (signature, agency lookup, branding, sending) with the database and
// senders replaced: an agency's person gets its look and domain; the app domain's agency wins; nobody gets ASR's.
const sent: { email: { to: string; subject: string; fromName?: string; text: string }; domain: string | null }[] = [];
let senderRow: { agencyId: string; brand: { name: string; logoUrl: string | null; primaryColor: string | null } | null; domain: string | null } | null = null;
let lookups: Record<string, unknown>[] = [];
let appDomainAgency: { agencyId: string; name: string; logoUrl: string | null; primaryColor: string | null } | null = null;

vi.mock("@asr/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@asr/db")>()),
  getDatabase: () => ({}),
  withAnon: async (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
  withService: async (_db: unknown, fn: (tx: unknown) => unknown) => fn({}),
}));
vi.mock("@asr/core", async (importOriginal) => {
  const real = await importOriginal<typeof import("@asr/core")>();
  return {
    ...real,
    resolveAppDomain: async () => appDomainAgency,
    authEmailSender: async (_tx: unknown, who: Record<string, unknown>) => (lookups.push(who), senderRow),
    sendAuthEmail: async (email: (typeof sent)[number]["email"], domain: string | null) => (sent.push({ email, domain }), { id: "m1", via: domain ? "ses" : "resend", from: null }),
  };
});

const { POST } = await import("../src/app/api/auth/send-email/route");
const KEY = Buffer.from("test-hook-key-0123456789");
const SECRET = `v1,whsec_${KEY.toString("base64")}`;

function call(payload: unknown) {
  const body = JSON.stringify(payload);
  const id = "msg_1";
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", KEY).update(`${id}.${ts}.${body}`).digest("base64");
  return POST(new Request("https://crm.test/api/auth/send-email", { method: "POST", body, headers: { "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` } }));
}
const magic = (redirect = "https://crm.test/auth/confirm?next=/dashboard") => ({
  user: { id: "11111111-1111-4111-8111-111111111111", email: "me@example.com" },
  email_data: { email_action_type: "magiclink", token_hash: "h1", redirect_to: redirect },
});

describe("Send Email Hook", () => {
  beforeEach(() => {
    vi.stubEnv("SEND_EMAIL_HOOK_SECRET", SECRET);
    vi.stubEnv("APP_URL", "https://crm.test");
    sent.length = 0;
    lookups = [];
    senderRow = null;
    appDomainAgency = null;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("is off without the secret and refuses bad signatures", async () => {
    vi.stubEnv("SEND_EMAIL_HOOK_SECRET", "");
    expect((await call(magic())).status).toBe(503);
    vi.stubEnv("SEND_EMAIL_HOOK_SECRET", SECRET);
    const r = await POST(new Request("https://crm.test/api/auth/send-email", { method: "POST", body: "{}", headers: { "webhook-id": "x", "webhook-timestamp": String(Math.floor(Date.now() / 1000)), "webhook-signature": "v1,AAAA" } }));
    expect(r.status).toBe(401);
    expect(sent).toEqual([]);
  });

  it("someone in an agency's client account: the agency's look, from its domain, link on the platform", async () => {
    senderRow = { agencyId: "a1", brand: { name: "Get Paid", logoUrl: null, primaryColor: null }, domain: "mail.getpaid.in" };
    expect((await call(magic())).status).toBe(200);
    expect(lookups).toEqual([{ userId: "11111111-1111-4111-8111-111111111111", email: "me@example.com", agencyId: null }]);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.domain).toBe("mail.getpaid.in");
    expect(sent[0]!.email).toMatchObject({ to: "me@example.com", subject: "Your sign-in link for Get Paid", fromName: "Get Paid" });
    expect(sent[0]!.email.text).toContain("https://crm.test/auth/confirm?token_hash=h1&type=magiclink&next=%2Fdashboard");
  });

  it("started on the agency's app domain: that agency, link on its domain", async () => {
    appDomainAgency = { agencyId: "a2", name: "Brand Co", logoUrl: null, primaryColor: null };
    senderRow = { agencyId: "a2", brand: { name: "Brand Co", logoUrl: null, primaryColor: null }, domain: null };
    await call(magic("https://app.brand.co/auth/confirm?next=/x"));
    expect(lookups[0]).toMatchObject({ agencyId: "a2" });
    expect(sent[0]!.email.subject).toBe("Your sign-in link for Brand Co");
    expect(sent[0]!.email.text).toContain("https://app.brand.co/auth/confirm?");
    expect(sent[0]!.domain).toBeNull();
  });

  it("nobody's agency (or one not branded yet): ASR's look and address", async () => {
    await call(magic());
    expect(sent[0]!.email.subject).toBe("Your sign-in link for ASR All-in-One");
    expect(sent[0]!.email.fromName).toBeUndefined();
    expect(sent[0]!.domain).toBeNull();
  });
});
