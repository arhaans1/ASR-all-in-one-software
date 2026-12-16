import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

// The Supabase Send Email Hook end to end (signature, agency lookup, branding, sending) with the database and
// senders replaced. Only a white-label agency with a verified sending domain (authEmailSender returns a row) brands the
// email from noreply@ its domain, links on its app domain. Any other agency's people get its look from the platform's
// address; everyone else gets ASR Media Pro's, links on the platform.
type Mail = { to: string; subject: string; fromName?: string; text: string };
const sent: { email: Mail; domain: string | null; fallback?: Mail }[] = [];
type Sender = { agencyId: string; brand: { name: string; logoUrl: string | null; primaryColor: string | null }; domain: string; appDomain: string };
let senderRow: Sender | null = null;
let lookups: Record<string, unknown>[] = [];
let appDomainAgency: { agencyId: string; name: string; logoUrl: string | null; primaryColor: string | null } | null = null;
let sesRefuses = false;
const delivered: { via: string; email: Mail }[] = [];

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
    // Like the real one: SES for a domain, else (or when SES refuses) the fallback / the email through Resend.
    sendAuthEmail: async (email: Mail, domain: string | null, _deps: unknown, fallback?: Mail) => {
      sent.push({ email, domain, fallback });
      if (domain && !sesRefuses) return delivered.push({ via: "ses", email }), { id: "m1", via: "ses", from: null };
      const out = domain && fallback ? fallback : email;
      return delivered.push({ via: "resend", email: out }), { id: "m2", via: "resend", from: null };
    },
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
    sesRefuses = false;
    delivered.length = 0;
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

  const wl: Sender = { agencyId: "a1", brand: { name: "Get Paid", logoUrl: null, primaryColor: null }, domain: "mail.getpaid.in", appDomain: "app.getpaid.in" };

  it("white label + verified domain, reset started on the platform: agency look, its domain, link on its app domain", async () => {
    senderRow = wl;
    expect((await call(magic())).status).toBe(200);
    expect(lookups).toEqual([{ userId: "11111111-1111-4111-8111-111111111111", email: "me@example.com", agencyId: null }]);
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.via).toBe("ses");
    expect(sent[0]!.domain).toBe("mail.getpaid.in");
    expect(sent[0]!.email).toMatchObject({ to: "me@example.com", subject: "Your sign-in link for Get Paid", fromName: "Get Paid" });
    expect(sent[0]!.email.text).toContain("https://app.getpaid.in/auth/confirm?token_hash=h1&type=magiclink&next=%2Fdashboard");
    expect(sent[0]!.email.text).not.toContain("crm.test");
  });

  it("white label + verified domain, started on its app domain: that agency is asked for, link on the app domain", async () => {
    appDomainAgency = { agencyId: "a1", name: "Get Paid", logoUrl: null, primaryColor: null };
    senderRow = wl;
    await call({ ...magic("https://app.getpaid.in/auth/confirm?next=/x"), email_data: { email_action_type: "recovery", token_hash: "h2", redirect_to: "https://app.getpaid.in/auth/confirm?next=/x" } });
    expect(lookups[0]).toMatchObject({ agencyId: "a1" });
    expect(sent[0]!.email.subject).toBe("Reset your Get Paid password");
    expect(sent[0]!.email.text).toContain("https://app.getpaid.in/auth/confirm?token_hash=h2&type=recovery&next=%2Fauth%2Fset-password");
  });

  it("SES refuses the branded email: the agency's look from the platform's address goes out instead, link on the platform", async () => {
    senderRow = wl;
    sesRefuses = true;
    await call(magic());
    expect(delivered).toHaveLength(1);
    expect(delivered[0]!.via).toBe("resend");
    expect(delivered[0]!.email).toMatchObject({ subject: "Your sign-in link for Get Paid", fromName: "Get Paid" });
    expect(delivered[0]!.email.text).toContain("https://crm.test/auth/confirm?token_hash=h1&type=magiclink&next=%2Fdashboard");
    expect(delivered[0]!.email.text).not.toContain("app.getpaid.in");
    expect(delivered[0]!.email.subject).not.toContain("ASR");
  });

  it("not white label, no verified domain, platform agency, pending or archived domain (no sender): fully ASR, link on the platform", async () => {
    await call(magic());
    expect(sent[0]!.email.subject).toBe("Your sign-in link for ASR Media Pro");
    expect(sent[0]!.email.fromName).toBe("ASR Media Pro");
    expect(sent[0]!.domain).toBeNull();
    expect(sent[0]!.email.text).toContain("https://crm.test/auth/confirm?");
  });

  it("started on a white-label app domain whose agency has no verified domain: ASR's email, link on the platform, page kept", async () => {
    appDomainAgency = { agencyId: "a2", name: "Brand Co", logoUrl: null, primaryColor: null };
    await call(magic("https://app.brand.co/auth/confirm?next=/x"));
    expect(lookups[0]).toMatchObject({ agencyId: "a2" });
    expect(sent[0]!.email.subject).toBe("Your sign-in link for ASR Media Pro");
    expect(sent[0]!.email.text).toContain("https://crm.test/auth/confirm?token_hash=h1&type=magiclink&next=%2Fx");
    expect(sent[0]!.email.text).not.toContain("brand.co");
  });

  it("an unknown redirect host is never used for the link or the page", async () => {
    senderRow = wl;
    await call(magic("https://evil.test/steal?next=/x"));
    expect(lookups[0]).toMatchObject({ agencyId: null });
    expect(sent[0]!.email.text).toContain("https://app.getpaid.in/auth/confirm?token_hash=h1&type=magiclink&next=%2F");
    expect(sent[0]!.email.text).not.toContain("evil.test");
    expect(sent[0]!.email.text).not.toContain("steal");
  });
});
