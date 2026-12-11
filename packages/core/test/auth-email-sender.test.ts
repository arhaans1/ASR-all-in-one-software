import { describe, expect, it, vi } from "vitest";
import { authEmailFrom, authEmailSender, sendAuthEmail, sendAuthTestEmail } from "../src/auth-email-sender";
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
  const row = { agency_id: "a1", name: "Get Paid", logo_url: "https://cdn.test/logo.png", primary_color: "#112233", sending_domain: "mail.getpaid.in", logo_url_dark: "https://cdn.test/logo-dark.png" };
  it("brands with the agency's look and verified domain", async () => {
    expect(await authEmailSender(fakeTx(row), { userId: "11111111-1111-4111-8111-111111111111", email: "me@example.com" })).toEqual({
      agencyId: "a1",
      brand: { name: "Get Paid", logoUrl: "https://cdn.test/logo.png", primaryColor: "#112233", logoDarkUrl: "https://cdn.test/logo-dark.png" },
      domain: "mail.getpaid.in",
    });
  });
  it("leaves an agency without a logo or domain in ASR's look, unless its app domain was used; drops bad logo / colour values", async () => {
    const bare = { ...row, logo_url: "javascript:x", primary_color: "red", sending_domain: null, logo_url_dark: "http://x.test/d.png" };
    expect(await authEmailSender(fakeTx(bare), { email: "me@example.com" })).toEqual({ agencyId: "a1", brand: null, domain: null });
    expect(await authEmailSender(fakeTx(bare), { email: "me@example.com", agencyId: "a1" })).toEqual({ agencyId: "a1", brand: { name: "Get Paid", logoUrl: null, primaryColor: null, logoDarkUrl: null }, domain: null });
    expect(await authEmailSender(fakeTx(null), { email: "me@example.com" })).toBeNull();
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
