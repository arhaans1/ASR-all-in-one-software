import { describe, expect, it, vi } from "vitest";
import { authEmailFrom, authEmailSender, authEmailStatus, sendAuthEmail, sendAuthTestEmail } from "../src/auth-email-sender";
import type { SesApi, SesMessage } from "../src/ses";

// Branded sign-in emails: which agency, from where, and the fallback to the platform's address.
const fakeTx = (row: Record<string, unknown> | null) => ({ execute: async () => (row ? [row] : []) }) as never;
const fakeSes = (fail = false) => {
  const sent: SesMessage[] = [];
  const ses = { send: async (m: SesMessage) => (fail ? Promise.reject(new Error("Email address is not verified")) : (sent.push(m), { messageId: "ses-1" })) } as unknown as SesApi;
  return { ses, sent };
};
const email = { to: "me@example.com", subject: "Your sign-in link for Get Paid", text: "t", html: "<p>h</p>", fromName: "Get Paid" };

describe("authEmailSender", () => {
  const row = { agency_id: "a1", name: "Get Paid", logo_url: "https://cdn.test/logo.png", primary_color: "#112233", sending_domain: "mail.getpaid.in", logo_url_dark: "https://cdn.test/logo-dark.png", app_domain: "app.getpaid.in" };
  it("brands a white-label agency with a verified domain: its look, its domain and its app domain", async () => {
    expect(await authEmailSender(fakeTx(row), { userId: "11111111-1111-4111-8111-111111111111", email: "me@example.com" })).toEqual({
      agencyId: "a1",
      brand: { name: "Get Paid", logoUrl: "https://cdn.test/logo.png", primaryColor: "#112233", logoDarkUrl: "https://cdn.test/logo-dark.png" },
      domain: "mail.getpaid.in",
      appDomain: "app.getpaid.in",
    });
  });
  it("is ASR's email without a row, a sending domain or an app domain; drops bad logo / colour values", async () => {
    expect(await authEmailSender(fakeTx(null), { email: "me@example.com" })).toBeNull();
    expect(await authEmailSender(fakeTx({ ...row, sending_domain: null }), { email: "me@example.com" })).toBeNull();
    expect(await authEmailSender(fakeTx({ ...row, app_domain: null }), { email: "me@example.com" })).toBeNull();
    expect(await authEmailSender(fakeTx({ ...row, app_domain: "bad host/x" }), { email: "me@example.com" })).toBeNull();
    const bad = { ...row, logo_url: "javascript:x", primary_color: "red", logo_url_dark: "http://x.test/d.png" };
    expect((await authEmailSender(fakeTx(bad), { email: "me@example.com", agencyId: "not-a-uuid" }))!.brand).toEqual({ name: "Get Paid", logoUrl: null, primaryColor: null, logoDarkUrl: null });
  });
  it("passes only a valid agency id to the database", async () => {
    const calls: unknown[] = [];
    const tx = { execute: async (q: { queryChunks?: unknown[] }) => (calls.push(q), [row]) } as never;
    await authEmailSender(tx, { email: "me@example.com", agencyId: "22222222-2222-4222-8222-222222222222" });
    await authEmailSender(tx, { email: "me@example.com", agencyId: "x' or 1=1" });
    const params = (q: unknown) => JSON.stringify(q);
    expect(params(calls[0])).toContain("22222222-2222-4222-8222-222222222222");
    expect(params(calls[1])).not.toContain("1=1");
  });
});

describe("authEmailStatus", () => {
  const base = { name: "Get Paid", logo_url: "https://cdn.test/logo.png", logo_url_dark: null, primary_color: "#112233", sending_domain: "mail.getpaid.in", app_domain: "app.getpaid.in", app_domain_status: "active", is_platform: false, archived: false };
  const status = (r: Record<string, unknown>, ses: SesApi | null = fakeSes().ses) => authEmailStatus(fakeTx({ ...base, ...r }), "a1", { ses, platformHost: "crm.asrmediapro.com" });
  it("white label with a verified domain: the agency's look, From and app domain", async () => {
    expect(await status({})).toMatchObject({ whiteLabel: true, branded: true, look: "Get Paid", from: '"Get Paid" <noreply@mail.getpaid.in>', linkHost: "app.getpaid.in" });
  });
  it("not white label (or no domain, or no SES): the agency's look from the platform's address, links on the platform", async () => {
    for (const r of [{ app_domain: null }, { app_domain_status: "pending" }, { is_platform: true }, { sending_domain: null }]) {
      const s = await status(r);
      expect(s, JSON.stringify(r)).toMatchObject({ look: "Get Paid", linkHost: "crm.asrmediapro.com" });
      expect(s!.from).toMatch(/^"Get Paid" </);
      expect(s!.from).not.toContain("getpaid.in");
    }
    expect(await status({}, null)).toMatchObject({ branded: true, sesReady: false, look: "Get Paid", linkHost: "crm.asrmediapro.com" });
    expect((await status({ is_platform: true }))!.reason).toContain("platform's own agency");
    expect((await status({ app_domain: null }))!.reason).toContain("your name, logo and colour");
  });
  it("an archived agency: fully ASR Media Pro's", async () => {
    const s = await status({ archived: true });
    expect(s).toMatchObject({ look: "ASR Media Pro", linkHost: "crm.asrmediapro.com" });
    expect(s!.from).toContain("ASR Media Pro");
    expect((await status({ app_domain: null }))!.whiteLabel).toBe(false);
  });
});

describe("sendAuthEmail", () => {
  it("sends from noreply@ the agency's domain through SES, without click tracking", async () => {
    const { ses, sent } = fakeSes();
    const sendPlatform = vi.fn();
    expect(await sendAuthEmail(email, "mail.getpaid.in", { ses, sendPlatform })).toEqual({ id: "ses-1", via: "ses", from: '"Get Paid" <noreply@mail.getpaid.in>' });
    expect(sent[0]).toMatchObject({ from: '"Get Paid" <noreply@mail.getpaid.in>', to: "me@example.com", subject: email.subject, html: "<p>h</p>" });
    expect(sent[0]!.configurationSet).toBeUndefined();
    expect(sendPlatform).not.toHaveBeenCalled();
  });
  it("falls back to the platform's address when SES refuses, isn't set up, or there's no domain", async () => {
    const sendPlatform = vi.fn(async () => "re-1");
    expect(await sendAuthEmail(email, "mail.getpaid.in", { ses: fakeSes(true).ses, sendPlatform })).toMatchObject({ id: "re-1", via: "resend" });
    expect(await sendAuthEmail(email, "mail.getpaid.in", { ses: null, sendPlatform })).toMatchObject({ id: "re-1", via: "resend" });
    expect(await sendAuthEmail(email, null, { ses: fakeSes().ses, sendPlatform })).toMatchObject({ id: "re-1", via: "resend" });
    expect(sendPlatform).toHaveBeenCalledTimes(3);
    expect(await sendAuthEmail(email, null, { sendPlatform: async () => null })).toEqual({ id: null, via: null, from: null });
  });
  it("when SES refuses, sends the fully ASR Media Pro fallback, not the branded email", async () => {
    const asr = { ...email, subject: "Your sign-in link for ASR Media Pro", fromName: "ASR Media Pro" };
    const sendPlatform = vi.fn(async (_e: unknown) => "re-2");
    const r = await sendAuthEmail(email, "mail.getpaid.in", { ses: fakeSes(true).ses, sendPlatform }, asr);
    expect(r).toMatchObject({ id: "re-2", via: "resend" });
    expect(r.from).toContain("ASR Media Pro");
    expect(sendPlatform).toHaveBeenCalledWith(asr);
  });
  it("cleans the display name", () => {
    expect(authEmailFrom('Evil "Co" <x@y>', "mail.a.in")).toBe('"Evil  Co   x y" <noreply@mail.a.in>'.replace(/\s+/g, " "));
    expect(authEmailFrom("", "mail.a.in")).toBe("noreply@mail.a.in");
  });
});

describe("sendAuthTestEmail", () => {
  it("sends a marked sample with the agency's look", async () => {
    const { ses, sent } = fakeSes();
    const r = await sendAuthTestEmail({ to: "me@example.com", kind: "recovery", agencyName: "Get Paid", brand: { name: "Get Paid", logoUrl: null, primaryColor: null }, domain: "mail.getpaid.in", origin: "https://crm.test" }, { ses });
    expect(r.via).toBe("ses");
    expect(sent[0]!.subject).toBe("[Test] Reset your Get Paid password");
    expect(sent[0]!.text).toContain("https://crm.test/auth/confirm?");
  });
});
