import { createHmac } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { agencyEmailBrand, authEmails, authLinkTarget, invitationEmail, platformFrom, verifyAuthHook, type AuthHookPayload } from "../src";

const KEY = Buffer.from("a-test-key-that-is-only-for-tests").toString("base64");
const SECRET = `v1,whsec_${KEY}`;
const sign = (id: string, ts: string, body: string, key = KEY) => `v1,${createHmac("sha256", Buffer.from(key, "base64")).update(`${id}.${ts}.${body}`).digest("base64")}`;

describe("verifyAuthHook", () => {
  const body = JSON.stringify({ hello: "world" });
  const now = 1_800_000_000;
  const ts = String(now);
  it("accepts a good signature, also among several", () => {
    expect(verifyAuthHook(SECRET, { id: "msg_1", timestamp: ts, signature: sign("msg_1", ts, body) }, body, now)).toBe(true);
    expect(verifyAuthHook(SECRET, { id: "msg_1", timestamp: ts, signature: `v1,AAAA ${sign("msg_1", ts, body)}` }, body, now)).toBe(true);
  });
  it("refuses a changed body, another key, an old timestamp or missing headers", () => {
    expect(verifyAuthHook(SECRET, { id: "msg_1", timestamp: ts, signature: sign("msg_1", ts, body) }, body + " ", now)).toBe(false);
    const other = Buffer.from("another-key").toString("base64");
    expect(verifyAuthHook(SECRET, { id: "msg_1", timestamp: ts, signature: sign("msg_1", ts, body, other) }, body, now)).toBe(false);
    const old = String(now - 600);
    expect(verifyAuthHook(SECRET, { id: "msg_1", timestamp: old, signature: sign("msg_1", old, body) }, body, now)).toBe(false);
    expect(verifyAuthHook(SECRET, { id: null, timestamp: ts, signature: sign("msg_1", ts, body) }, body, now)).toBe(false);
  });
});

describe("authLinkTarget", () => {
  const trusted = ["crm.asrmediapro.com", "app.acme.in"];
  it("opens on the agency's domain and keeps next", () => {
    expect(authLinkTarget("https://app.acme.in/auth/confirm?next=%2Fagency%2F1", "https://crm.asrmediapro.com", trusted)).toEqual({ origin: "https://app.acme.in", next: "/agency/1" });
  });
  it("falls back to the main address for unknown or bad redirects", () => {
    expect(authLinkTarget("https://evil.example/auth/confirm?next=/x", "https://crm.asrmediapro.com", trusted)).toEqual({ origin: "https://crm.asrmediapro.com", next: "/" });
    expect(authLinkTarget(undefined, "https://crm.asrmediapro.com", trusted).origin).toBe("https://crm.asrmediapro.com");
    expect(authLinkTarget("https://app.acme.in/auth/confirm?next=//evil.example", "https://crm.asrmediapro.com", trusted).next).toBe("/");
  });
});

const payload = (type: string, extra: Partial<AuthHookPayload["email_data"]> = {}, user: AuthHookPayload["user"] = { email: "asha@example.com" }): AuthHookPayload => ({
  user,
  email_data: { token: "123456", token_hash: "hash-a", redirect_to: "https://app.acme.in/auth/confirm?next=/", email_action_type: type, site_url: "https://x.supabase.co/auth/v1", token_new: "", token_hash_new: "", ...extra },
});
const target = { origin: "https://app.acme.in", next: "/" };
const brand = { name: "Acme Growth", logoUrl: "https://cdn.acme.in/logo.png", primaryColor: "#0f766e" };

describe("authEmails", () => {
  it("signup: branded, link to our confirm page on the agency's domain", () => {
    const [e] = authEmails(payload("signup"), target, brand);
    expect(e!.to).toBe("asha@example.com");
    expect(e!.subject).toBe("Confirm your email for Acme Growth");
    expect(e!.fromName).toBe("Acme Growth");
    expect(e!.text).toContain("https://app.acme.in/auth/confirm?token_hash=hash-a&type=signup&next=%2F");
    expect(e!.html).toContain("https://cdn.acme.in/logo.png");
    expect(e!.html).toContain("#0f766e");
    expect(e!.text).not.toContain("ASR");
  });
  it("recovery lands on set-password; ASR's look without a brand", () => {
    const [e] = authEmails(payload("recovery"), { origin: "https://crm.asrmediapro.com", next: "/" }, null);
    expect(e!.text).toContain("type=recovery&next=%2Fauth%2Fset-password");
    expect(e!.subject).toBe("Reset your ASR Media Pro password");
    expect(e!.fromName).toBe("ASR Media Pro");
  });
  it("magic link and invite", () => {
    expect(authEmails(payload("magiclink"), target, brand)[0]!.text).toContain("type=magiclink");
    expect(authEmails(payload("invite"), target, brand)[0]!.subject).toBe("You've been invited to Acme Growth");
  });
  it("email change, secure: two emails with Supabase's swapped hashes", () => {
    const emails = authEmails(payload("email_change", { token_hash: "for-new", token_hash_new: "for-current" }, { email: "old@example.com", new_email: "new@example.com" }), target, brand);
    expect(emails.map((e) => e.to)).toEqual(["old@example.com", "new@example.com"]);
    expect(emails[0]!.text).toContain("token_hash=for-current");
    expect(emails[1]!.text).toContain("token_hash=for-new");
  });
  it("email change, not secure: one email to the new address", () => {
    const emails = authEmails(payload("email_change", { token_hash: "only" }, { email: "old@example.com", new_email: "new@example.com" }), target, null);
    expect(emails).toHaveLength(1);
    expect(emails[0]!.to).toBe("new@example.com");
  });
  it("our own sign-in code (login_code): the code, how long it lasts, no link", () => {
    const [e] = authEmails(payload("login_code", { token: "042424", token_hash: "" }), target, brand);
    expect(e!.subject).toBe("Your Acme Growth sign-in code: 042424");
    expect(e!.text).toContain("042424");
    expect(e!.text).toContain("expires in 10 minutes");
    expect(e!.text).not.toContain("/auth/confirm");
    expect(authEmails(payload("login_code", { token: "" }), target, brand)).toEqual([]);
  });
  it("codes and security notices", () => {
    const [code] = authEmails(payload("reauthentication", { token_hash: "" }), target, brand);
    expect(code!.subject).toBe("Your Acme Growth code: 123456");
    expect(code!.text).not.toContain("/auth/confirm");
    const [note] = authEmails(payload("password_changed_notification"), target, brand);
    expect(note!.text).toContain("password changed");
  });
  it("sends nothing without an address or a token", () => {
    expect(authEmails(payload("signup", {}, {}), target, brand)).toEqual([]);
    expect(authEmails(payload("signup", { token_hash: "" }), target, brand)).toEqual([]);
  });
});

describe("platformFrom and branded invitations", () => {
  const before = process.env.EMAIL_FROM;
  afterEach(() => {
    if (before === undefined) delete process.env.EMAIL_FROM;
    else process.env.EMAIL_FROM = before;
  });
  it("swaps the display name but keeps our address, and cleans the name", () => {
    process.env.EMAIL_FROM = "ASR Media Pro <noreply@asrmediapro.com>";
    expect(platformFrom()).toBe("ASR Media Pro <noreply@asrmediapro.com>");
    expect(platformFrom("Acme Growth")).toBe('"Acme Growth" <noreply@asrmediapro.com>');
    expect(platformFrom('Evil" <x@y.z>\r\nBcc: a@b.c')).toBe('"Evil x y.z Bcc a b.c" <noreply@asrmediapro.com>');
    expect(platformFrom("<>")).toBe("ASR Media Pro <noreply@asrmediapro.com>");
  });
  it("agency brand whether or not it has its own app domain", () => {
    expect(agencyEmailBrand("Acme", {})).toEqual({ name: "Acme", logoUrl: null, primaryColor: null, logoDarkUrl: null });
    expect(agencyEmailBrand("Acme", { appDomain: "app.acme.in", appDomainStatus: "pending", logoUrl: "https://l.png" })?.logoUrl).toBe("https://l.png");
    expect(agencyEmailBrand("Acme", { appDomain: "app.acme.in", appDomainStatus: "active", logoUrl: "https://l.png", primaryColor: "#112233" })).toEqual({ name: "Acme", logoUrl: "https://l.png", primaryColor: "#112233", logoDarkUrl: null });
    expect(agencyEmailBrand("Acme", { logoUrlDark: "https://d.png" })?.logoDarkUrl).toBe("https://d.png");
    // Only https logos and #rrggbb colours; no name, no brand.
    expect(agencyEmailBrand("Acme", { logoUrl: "http://l.png", primaryColor: "red" })).toEqual({ name: "Acme", logoUrl: null, primaryColor: null, logoDarkUrl: null });
    expect(agencyEmailBrand("  ", { logoUrl: "https://l.png" })).toBeNull();
  });
  it("invitations name only the agency, never ASR All-in-One", () => {
    const account = invitationEmail({ to: "a@b.c", link: "https://crm.asrmediapro.com/invite/t", agencyName: "ASR Media Pro", accountName: "Yash Get Paid Clients", invitedBy: "Arhaan Srivastv", validDays: 7, brand: { ...brand, name: "ASR Media Pro" } });
    expect(account.subject).toBe("Arhaan Srivastv has invited you to join Yash Get Paid Clients at ASR Media Pro");
    expect(account.fromName).toBe("ASR Media Pro");
    expect(`${account.text}${account.html}`).toContain("You're receiving this because someone invited you to an account with ASR Media Pro.");
    expect(account.html).toContain(brand.logoUrl!);
    const team = invitationEmail({ to: "a@b.c", link: "l", agencyName: "Acme Growth", accountName: null, invitedBy: "Ravi", validDays: 7, brand });
    expect(team.subject).toBe("Ravi has invited you to join the Acme Growth team");
    expect(team.fromName).toBe("Acme Growth");
    expect(`${team.text}${team.html}`).not.toContain("ASR");
    // An account named like its agency reads as the agency's team.
    expect(invitationEmail({ to: "a@b.c", link: "l", agencyName: "Acme Growth", accountName: "acme growth", invitedBy: null, validDays: 7, brand }).subject).toBe("You've been invited to join the Acme Growth team");
    // No agency brand (super admin invites, a new agency's owner): ASR Media Pro.
    const plain = invitationEmail({ to: "a@b.c", link: "l", agencyName: "New Agency", accountName: null, invitedBy: null, validDays: 7 });
    expect(plain.subject).toBe("You've been invited to join the New Agency team");
    expect(plain.fromName).toBe("ASR Media Pro");
    expect(`${plain.subject}${plain.text}${plain.html}`).not.toContain("All-in-One");
    expect(plain.html).toContain("someone invited you to an account with ASR Media Pro");
  });
});
