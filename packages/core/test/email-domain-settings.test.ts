import { emailSettings, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addSendingDomain,
  checkSendingDomain,
  connectEmailChannel,
  createAgency,
  createSubAccount,
  emailSendingOverview,
  getEmailSettings,
  messagingChannelsOverview,
  removeSendingDomain,
  saveEmailSettings,
  sendTestEmail,
  updateEmailSettings,
  verifySendingDomainNow,
  type SesApi,
  type SesIdentity,
  type SesMessage,
  type TransportFactory,
} from "../src";

// A client account's own sending domain: DNS records from SES, used automatically once first verified (keeping
// a chosen from address), partial updates for AI tools, "Verify now", and the channels overview without secrets.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";
process.env.AWS_SES_ACCESS_KEY_ID = "AKIATEST";
process.env.AWS_SES_SECRET_ACCESS_KEY = "secret";
process.env.AWS_SES_REGION = "ap-south-1";
process.env.AWS_SES_CONFIGURATION_SET = "asr-crm";
process.env.EMAIL_SHARED_DOMAIN = "mail.asrmediapro.com";

let t: TestDb;
let owner: string;
let agencyId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const sent: SesMessage[] = [];
let identity: SesIdentity | null;
const ses: SesApi = {
  createDomain: async () => ({ dkimTokens: ["k1", "k2", "k3"] }),
  setMailFrom: async () => {},
  getDomain: async () => identity,
  deleteDomain: async () => {},
  send: async (m) => (sent.push(m), { messageId: `ses-${sent.length}` }),
};
const pending: SesIdentity = { verified: false, dkimStatus: "PENDING", dkimTokens: ["k1", "k2", "k3"], mailFromDomain: "bounce.email.getpaid.in", mailFromStatus: "PENDING" };
const verified: SesIdentity = { ...pending, verified: true, dkimStatus: "SUCCESS", mailFromStatus: "SUCCESS" };

async function account(name: string) {
  const subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name }));
  return { subAccountId, scope: { agencyId, subAccountId, userId: owner } };
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(() => {
  identity = pending;
});

describe("client account sending domains", () => {
  it("returns the DNS records, keeps the shared address until verified, then sends from the domain with the chosen address", async () => {
    const { subAccountId, scope } = await account("Get Paid Clients");
    // The from address can be chosen before there's a domain.
    await as((tx) => updateEmailSettings(tx, subAccountId, { fromLocal: "Yash", fromName: "Yash Patvekar" }));
    const { id } = await as((tx) => addSendingDomain(tx, scope, "Email.GetPaid.in", ses));
    let o = await as((tx) => emailSendingOverview(tx, subAccountId));
    expect(o).toMatchObject({ provider: "builtin_ses", usingOwnDomain: false, fromLocal: "yash", fromName: "Yash Patvekar" });
    expect(o.sendingFrom).toMatch(/^get-paid-clients-[0-9a-f]{6}@mail\.asrmediapro\.com$/);
    expect(o.sendingFrom).toBe(o.fallbackAddress);
    const [d] = o.domains;
    expect(d).toMatchObject({ id, domain: "email.getpaid.in", status: "pending", inUse: false, nextStep: expect.stringContaining("DNS records") });
    expect(d!.dnsRecords.map((r) => [r.purpose, r.type, r.name, r.value, ...(r.priority != null ? [r.priority] : [])])).toEqual([
      ["DKIM", "CNAME", "k1._domainkey.email.getpaid.in", "k1.dkim.amazonses.com"],
      ["DKIM", "CNAME", "k2._domainkey.email.getpaid.in", "k2.dkim.amazonses.com"],
      ["DKIM", "CNAME", "k3._domainkey.email.getpaid.in", "k3.dkim.amazonses.com"],
      ["MAIL FROM", "MX", "bounce.email.getpaid.in", "feedback-smtp.ap-south-1.amazonses.com", 10],
      ["SPF", "TXT", "bounce.email.getpaid.in", "v=spf1 include:amazonses.com ~all"],
      ["DMARC", "TXT", "_dmarc.email.getpaid.in", "v=DMARC1; p=none;"],
    ]);
    await sendTestEmail(run, subAccountId, "me@example.com", { ses });
    expect(sent.at(-1)!.from).toBe(`"Yash Patvekar" <${o.fallbackAddress}>`);

    // "Verify now" while DNS isn't there yet: still pending, still the shared address.
    let v = await verifySendingDomainNow(as, run, subAccountId, id, ses);
    expect(v.result.status).toBe("pending");
    expect(v.overview.usingOwnDomain).toBe(false);

    identity = verified;
    v = await verifySendingDomainNow(as, run, subAccountId, id, ses);
    expect(v.result.status).toBe("verified");
    expect(v.domain).toMatchObject({ status: "verified", inUse: true, mailFromStatus: "SUCCESS", nextStep: null });
    expect(v.overview).toMatchObject({ usingOwnDomain: true, sendingFrom: "yash@email.getpaid.in", domainId: id });
    await sendTestEmail(run, subAccountId, "me@example.com", { ses });
    expect(sent.at(-1)!.from).toBe('"Yash Patvekar" <yash@email.getpaid.in>');

    // Removing the domain goes back to the shared address.
    await as((tx) => removeSendingDomain(tx, subAccountId, id, ses));
    o = await as((tx) => emailSendingOverview(tx, subAccountId));
    expect(o).toMatchObject({ usingOwnDomain: false, domainId: null, domains: [] });
    expect(o.sendingFrom).toBe(o.fallbackAddress);
  });

  it("uses hello@ when no address was chosen, and later checks don't undo a switch back to the shared address", async () => {
    const { subAccountId, scope } = await account("Smile Dental");
    const { id } = await as((tx) => addSendingDomain(tx, scope, "smile.in", ses));
    identity = { ...verified, mailFromDomain: "bounce.smile.in" };
    await run((tx) => checkSendingDomain(tx, id, "smile.in", ses));
    expect((await as((tx) => emailSendingOverview(tx, subAccountId))).sendingFrom).toBe("hello@smile.in");

    await as((tx) => updateEmailSettings(tx, subAccountId, { domainId: null }));
    await run((tx) => checkSendingDomain(tx, id, "smile.in", ses)); // the daily re-check
    const o = await as((tx) => emailSendingOverview(tx, subAccountId));
    expect(o.usingOwnDomain).toBe(false);
    expect(o.domains[0]).toMatchObject({ status: "verified", inUse: false });
    // And choosing it again works.
    await as((tx) => updateEmailSettings(tx, subAccountId, { domainId: id }));
    expect((await as((tx) => emailSendingOverview(tx, subAccountId))).sendingFrom).toBe("hello@smile.in");
  });

  it("an account already sending from a verified domain keeps it when a second domain verifies", async () => {
    const { subAccountId, scope } = await account("Two Domains");
    const first = await as((tx) => addSendingDomain(tx, scope, "one.example.org", ses));
    identity = verified;
    await run((tx) => checkSendingDomain(tx, first.id, "one.example.org", ses));
    identity = pending;
    const second = await as((tx) => addSendingDomain(tx, scope, "two.example.org", ses));
    identity = verified;
    await run((tx) => checkSendingDomain(tx, second.id, "two.example.org", ses));
    expect((await as((tx) => emailSendingOverview(tx, subAccountId))).sendingFrom).toBe("hello@one.example.org");
  });

  it("partial updates change only what's passed, clear with null, and check like the settings page", async () => {
    const { subAccountId, scope } = await account("Partial");
    await as((tx) => saveEmailSettings(tx, subAccountId, { provider: "builtin_ses", fromName: "Partial Co", replyTo: "desk@partial.in", physicalAddress: "12 MG Road" }));
    await as((tx) => updateEmailSettings(tx, subAccountId, { replyTo: "help@partial.in" }));
    let s = await as((tx) => getEmailSettings(tx, subAccountId));
    expect(s).toMatchObject({ fromName: "Partial Co", replyTo: "help@partial.in", physicalAddress: "12 MG Road" });
    await as((tx) => updateEmailSettings(tx, subAccountId, { fromName: null, physicalAddress: "" }));
    s = await as((tx) => getEmailSettings(tx, subAccountId));
    expect(s).toMatchObject({ fromName: null, replyTo: "help@partial.in", physicalAddress: null });
    await expect(as((tx) => updateEmailSettings(tx, subAccountId, { replyTo: "not-an-email" }))).rejects.toThrow("valid reply-to");
    await expect(as((tx) => updateEmailSettings(tx, subAccountId, { fromLocal: "no spaces" }))).rejects.toThrow("before the @");
    await expect(as((tx) => updateEmailSettings(tx, subAccountId, { provider: "custom_smtp" }))).rejects.toThrow("Connect your own email account");
    const { id } = await as((tx) => addSendingDomain(tx, scope, "partial.in", ses));
    await expect(as((tx) => updateEmailSettings(tx, subAccountId, { domainId: id }))).rejects.toThrow("isn't verified yet");

    // A domain that stopped being verified doesn't block an unrelated change.
    identity = verified;
    await run((tx) => checkSendingDomain(tx, id, "partial.in", ses));
    identity = { ...verified, verified: false, dkimStatus: "FAILED" };
    await run((tx) => checkSendingDomain(tx, id, "partial.in", ses));
    await as((tx) => updateEmailSettings(tx, subAccountId, { fromName: "Back" }));
    const o = await as((tx) => emailSendingOverview(tx, subAccountId));
    expect(o).toMatchObject({ fromName: "Back", domainId: null, usingOwnDomain: false });
    expect(o.domains[0]).toMatchObject({ status: "failed", nextStep: expect.stringContaining("remove the domain") });
  });

  it("only admins of the account change settings", async () => {
    const { subAccountId } = await account("Locked");
    const stranger = await t.createUser("stranger@example.com");
    await expect(withUser(t.admin, { sub: stranger }, (tx) => updateEmailSettings(tx, subAccountId, { fromName: "x" }))).rejects.toThrow();
    const [row] = await t.admin.select().from(emailSettings).where(eq(emailSettings.subAccountId, subAccountId));
    expect(row?.fromName ?? null).toBeNull();
  });

  it("lists messaging channels with their status and no secrets", async () => {
    const { subAccountId, scope } = await account("Channels");
    let c = await as((tx) => messagingChannelsOverview(tx, subAccountId));
    expect(c).toMatchObject({ email: { provider: "builtin_ses", status: "connected", usingOwnDomain: false, smtp: null }, whatsapp: { status: "not_connected" }, whatsappQr: [], mailbox: { status: "not_connected" }, chatWidget: { status: "not_connected" } });

    const transport: TransportFactory = () => ({ verify: async () => true, sendMail: async () => ({ messageId: "m" }) }) as never;
    await as((tx) => connectEmailChannel(tx, scope, { address: "hi@channels.in", displayName: "Channels", host: "smtp.test", port: 465, user: "u", password: "s3cret-pass" }, transport));
    c = await as((tx) => messagingChannelsOverview(tx, subAccountId));
    expect(c.email).toMatchObject({ provider: "custom_smtp", status: "connected", sendingFrom: "hi@channels.in", smtp: { address: "hi@channels.in", status: "connected", problem: null } });
    const json = JSON.stringify(c);
    expect(json).not.toContain("s3cret-pass");
    expect(json).not.toMatch(/encrypted|verifyToken|secret/i);
  });
});
