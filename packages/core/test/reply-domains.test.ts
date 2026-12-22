import { conversations, messages, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addAgencySendingDomain,
  addSendingDomain,
  checkReplyDomain,
  checkSendingDomain,
  createAgency,
  createContact,
  createSubAccount,
  deliverEmail,
  emailSendingOverview,
  handleSesInbound,
  listAgencySendingDomains,
  listSendingDomains,
  parseSignedReplyAddress,
  removeSendingDomain,
  replyAddress,
  replyDnsRecords,
  runSendingDomainChecks,
  saveEmailInbound,
  setAgencyDefaultSendingDomain,
  setSendingDomainReplies,
  snsStringToSign,
  verifyAgencySendingDomainNow,
  verifySendingDomainNow,
  type SesApi,
  type SesIdentity,
  type SesMessage,
  type SnsMessage,
} from "../src";

// Replies at reply.<domain> on an account's or agency's own sending domain (docs/AMAZON_SES.md): the SES identity and
// its records, the checks (DKIM in SES and the MX in DNS), the signed Reply-To on that domain once verified, and
// receiving only for the account (or agency) that owns the domain.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";
process.env.AWS_SES_ACCESS_KEY_ID = "AKIATEST";
process.env.AWS_SES_SECRET_ACCESS_KEY = "secret";
process.env.AWS_SES_REGION = "ap-south-1";
process.env.AWS_SES_CONFIGURATION_SET = "asr-crm";
process.env.EMAIL_SHARED_DOMAIN = "mail.asrmediapro.com";
const PLATFORM = "reply.mail.asrmediapro.com";
process.env.SES_INBOUND_DOMAIN = PLATFORM;
process.env.AWS_SES_INBOUND_REGION = "us-east-1";
const TOPIC = "arn:aws:sns:us-east-1:123456789012:inbound";
const SES_MX = [{ exchange: "inbound-smtp.us-east-1.amazonaws.com.", priority: 10 }];

let t: TestDb;
let owner: string;
let agencyId: string;
let smile: string; // its own domain smile.in
let client2: string; // no domain: uses the agency's
let stranger: string; // another agency's account
let others: { user: string; agency: string };
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const sent: SesMessage[] = [];
const verified: SesIdentity = { verified: true, dkimStatus: "SUCCESS", dkimTokens: ["k1", "k2", "k3"], mailFromDomain: null, mailFromStatus: "SUCCESS" };
const ses: SesApi = {
  createDomain: async () => ({ dkimTokens: ["k1", "k2", "k3"] }),
  setMailFrom: async () => {},
  getDomain: async () => verified,
  deleteDomain: async () => {},
  send: async (m) => (sent.push(m), { messageId: `ses-${sent.length}` }),
};
// SES in the receiving region, where the reply.<domain> identities live.
let replyIdentity: SesIdentity | null;
const created: string[] = [];
const deleted: string[] = [];
const replySes: SesApi = {
  ...ses,
  createDomain: async (d) => (created.push(d), { dkimTokens: ["r1", "r2", "r3"] }),
  getDomain: async () => replyIdentity,
  deleteDomain: async (d) => void deleted.push(d),
};

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
function received(to: string, body: string) {
  const email = [`From: someone@example.com`, `To: ${to}`, "Subject: Re: Hello", `Message-ID: <${randomBytes(6).toString("hex")}@example.com>`, "Content-Type: text/plain; charset=utf-8", "", body].join("\r\n");
  const PASS = { status: "PASS" };
  const m: SnsMessage = {
    Type: "Notification",
    MessageId: randomBytes(8).toString("hex"),
    TopicArn: TOPIC,
    Message: JSON.stringify({
      notificationType: "Received",
      mail: { messageId: randomBytes(6).toString("hex") },
      receipt: { recipients: [to], spamVerdict: PASS, virusVerdict: PASS, spfVerdict: PASS, dkimVerdict: PASS, dmarcVerdict: PASS, action: { type: "SNS", encoding: "BASE64" } },
      content: Buffer.from(email).toString("base64"),
    }),
    Timestamp: new Date().toISOString(),
    SignatureVersion: "2",
    Signature: "",
    SigningCertURL: "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem",
  };
  m.Signature = createSign("RSA-SHA256").update(snsStringToSign(m)).sign(privateKey, "base64");
  return JSON.stringify(m);
}
const inbound = (raw: string) => handleSesInbound(run, raw, { topicArns: [TOPIC], getCert: async () => pem, domain: PLATFORM, ses, upload: async () => {} });
const replyToOf = (m: SesMessage) => /<(.+)>/.exec(m.replyTo!)![1]!;
const threadOf = async (contactId: string) => {
  const [c] = await t.admin.select().from(conversations).where(eq(conversations.contactId, contactId));
  return c ? (await t.admin.select().from(messages).where(eq(messages.conversationId, c.id))).map((m) => m.body) : [];
};
const contact = (sub: string, userId: string, a: string, email: string) => as(userId, (tx) => createContact(tx, { agencyId: a, subAccountId: sub, userId }, { firstName: email.split("@")[0]!, email })).then((c) => c.id);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  smile = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile" }));
  client2 = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Client Two" }));
  const other = await t.createUser("other@example.com");
  const otherAgency = await as(other, (tx) => createAgency(tx, { name: "Other", slug: "other" }));
  stranger = await as(other, (tx) => createSubAccount(tx, { agencyId: otherAgency, name: "Stranger" }));
  others = { user: other, agency: otherAgency };
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(() => {
  replyIdentity = { verified: false, dkimStatus: "PENDING", dkimTokens: ["r1", "r2", "r3"], mailFromDomain: null, mailFromStatus: null };
});

describe("replies at reply.<domain>", () => {
  it("records for the reply subdomain: an MX to SES receiving and the DKIM CNAMEs", () => {
    expect(replyDnsRecords("smile.in", ["r1", "r2", "r3"], "us-east-1")).toEqual([
      { purpose: "Replies (MX)", type: "MX", name: "reply.smile.in", priority: 10, value: "inbound-smtp.us-east-1.amazonaws.com", required: true },
      { purpose: "Replies (DKIM)", type: "CNAME", name: "r1._domainkey.reply.smile.in", value: "r1.dkim.amazonses.com", required: true },
      { purpose: "Replies (DKIM)", type: "CNAME", name: "r2._domainkey.reply.smile.in", value: "r2.dkim.amazonses.com", required: true },
      { purpose: "Replies (DKIM)", type: "CNAME", name: "r3._domainkey.reply.smile.in", value: "r3.dkim.amazonses.com", required: true },
    ]);
  });

  it("an account's own domain: on, checked, used for the Reply-To, and only its replies are taken", async () => {
    const scope = { agencyId, subAccountId: smile, userId: owner };
    // reply.<domain> is kept for replies: it can't be added as a sending domain.
    await expect(as(owner, (tx) => addSendingDomain(tx, scope, "reply.smile.in", ses))).rejects.toThrow("kept for replies");
    const { id } = await as(owner, (tx) => addSendingDomain(tx, scope, "smile.in", ses));
    await run((tx) => checkSendingDomain(tx, id, "smile.in", ses));
    const asha = await contact(smile, owner, agencyId, "asha@example.com");
    await as(owner, (tx) => saveEmailInbound(tx, smile, { enabled: true, forwardTo: "", createContacts: false }));

    // Off: replies come back to the platform's receiving domain.
    await run((tx) => deliverEmail(tx, { messageId: null, subAccountId: smile, to: "asha@example.com", subject: "Hi", body: "Hello" }, { ses }));
    expect(sent.at(-1)!.from).toContain("@smile.in>");
    expect(parseSignedReplyAddress(replyToOf(sent.at(-1)!))).toEqual({ target: { kind: "contact", contactId: asha }, domain: PLATFORM });
    expect((await as(owner, (tx) => emailSendingOverview(tx, smile))).replyDomainsAvailable).toBe(true);

    // Someone outside the account can't turn it on.
    const other = others.user;
    await expect(as(other, (tx) => setSendingDomainReplies(tx, "account", id, true, replySes))).rejects.toThrow("Domain not found");

    // On: the identity in the receiving region and its records.
    expect(await as(owner, (tx) => setSendingDomainReplies(tx, "account", id, true, replySes))).toEqual({ on: true, replyDomain: "reply.smile.in" });
    expect(created).toEqual(["reply.smile.in"]);
    await as(owner, (tx) => setSendingDomainReplies(tx, "account", id, true, replySes)); // idempotent
    expect(created).toHaveLength(1);
    let [d] = await as(owner, (tx) => listSendingDomains(tx, smile));
    expect(d!.reply).toMatchObject({ domain: "reply.smile.in", status: "pending", error: null });
    expect(d!.reply!.dnsRecords.map((r) => [r.type, r.name])).toEqual([
      ["MX", "reply.smile.in"],
      ["CNAME", "r1._domainkey.reply.smile.in"],
      ["CNAME", "r2._domainkey.reply.smile.in"],
      ["CNAME", "r3._domainkey.reply.smile.in"],
    ]);

    // Still pending: the platform's address stays on outgoing emails.
    await run((tx) => deliverEmail(tx, { messageId: null, subAccountId: smile, to: "asha@example.com", subject: "Hi", body: "Hello" }, { ses }));
    expect(parseSignedReplyAddress(replyToOf(sent.at(-1)!))!.domain).toBe(PLATFORM);

    // DKIM verified in SES but no MX yet: still pending, saying what's missing.
    replyIdentity = { ...replyIdentity!, verified: true, dkimStatus: "SUCCESS" };
    expect(await run((tx) => checkReplyDomain(tx, "account", id, "smile.in", replySes, { resolveMx: async () => [{ exchange: "mx.zoho.in", priority: 10 }] }))).toMatchObject({
      status: "pending",
      error: expect.stringContaining("MX record for reply.smile.in"),
    });
    // "Verify now" with the MX in place: verified.
    const lookups: string[] = [];
    await verifySendingDomainNow((fn) => as(owner, fn), run, smile, id, ses, replySes, { resolveMx: async (h) => (lookups.push(h), SES_MX) });
    expect(lookups).toEqual(["reply.smile.in"]);
    [d] = await as(owner, (tx) => listSendingDomains(tx, smile));
    expect(d!.reply).toMatchObject({ status: "verified", error: null });
    expect((await as(owner, (tx) => emailSendingOverview(tx, smile))).domains[0]!.replies).toMatchObject({ domain: "reply.smile.in", status: "verified" });

    // Verified: replies come back to reply.smile.in, signed for the contact.
    await run((tx) => deliverEmail(tx, { messageId: null, subAccountId: smile, to: "asha@example.com", subject: "Hi", body: "Hello" }, { ses }));
    const to = replyToOf(sent.at(-1)!);
    expect(to).toMatch(/@reply\.smile\.in$/);
    expect(parseSignedReplyAddress(to)).toEqual({ target: { kind: "contact", contactId: asha }, domain: "reply.smile.in" });

    // A reply to it lands in Smile's Conversations.
    expect(await inbound(received(to, "Thanks, see you!"))).toBe("stored");
    expect(await threadOf(asha)).toContain("Thanks, see you!");
    // Unsigned or tampered addresses on that domain, and another agency's contact on it: not taken.
    expect(await inbound(received("hello@reply.smile.in", "Spam"))).toBe("unknown");
    expect(await inbound(received(to.replace(/\.[0-9a-f]{12}@/, ".abcdefabcdef@"), "Forged"))).toBe("unknown");
    const { user: otherUser, agency: otherAgency } = others;
    const outsider = await contact(stranger, otherUser, otherAgency, "outsider@example.com");
    const theirs = replyAddress({ kind: "contact", contactId: outsider }, "reply.smile.in")!;
    expect(await inbound(received(theirs, "Not yours"))).toBe("unknown");
    expect(await threadOf(outsider)).toEqual([]);
    // Nor an account address for another account.
    expect(await inbound(received(replyAddress({ kind: "account", subAccountId: stranger }, "reply.smile.in")!, "Not yours either"))).toBe("unknown");
    // The platform's address still works too.
    expect(await inbound(received(replyAddress({ kind: "contact", contactId: asha }, PLATFORM)!, "Via the platform"))).toBe("stored");

    // Off: the identity goes from SES and the platform's address is back.
    await as(owner, (tx) => setSendingDomainReplies(tx, "account", id, false, replySes));
    expect(deleted).toEqual(["reply.smile.in"]);
    [d] = await as(owner, (tx) => listSendingDomains(tx, smile));
    expect(d!.reply).toBeNull();
    await run((tx) => deliverEmail(tx, { messageId: null, subAccountId: smile, to: "asha@example.com", subject: "Hi", body: "Hello" }, { ses }));
    expect(parseSignedReplyAddress(replyToOf(sent.at(-1)!))!.domain).toBe(PLATFORM);
    expect(await inbound(received(to, "Too late"))).toBe("unknown");

    // Removing the domain removes its reply identity too.
    await as(owner, (tx) => setSendingDomainReplies(tx, "account", id, true, replySes));
    await as(owner, (tx) => removeSendingDomain(tx, smile, id, ses, replySes));
    expect(deleted).toEqual(["reply.smile.in", "reply.smile.in"]);
  });

  it("a failed check, and SES receiving not set up on the platform", async () => {
    const scope = { agencyId, subAccountId: smile, userId: owner };
    const { id } = await as(owner, (tx) => addSendingDomain(tx, scope, "clinic.in", ses));
    await as(owner, (tx) => setSendingDomainReplies(tx, "account", id, true, replySes));
    replyIdentity = { ...replyIdentity!, dkimStatus: "FAILED" };
    expect((await run((tx) => checkReplyDomain(tx, "account", id, "clinic.in", replySes))).status).toBe("failed");
    // Turning it on again after a failure starts over in SES.
    const before = created.length;
    await as(owner, (tx) => setSendingDomainReplies(tx, "account", id, true, replySes));
    expect(created.length).toBe(before + 1);
    expect((await as(owner, (tx) => listSendingDomains(tx, smile))).find((d) => d.id === id)!.reply).toMatchObject({ status: "pending" });

    const saved = process.env.SES_INBOUND_DOMAIN;
    delete process.env.SES_INBOUND_DOMAIN;
    try {
      await as(owner, (tx) => setSendingDomainReplies(tx, "account", id, false, replySes));
      await expect(as(owner, (tx) => setSendingDomainReplies(tx, "account", id, true, replySes))).rejects.toThrow("aren't set up");
      expect((await as(owner, (tx) => emailSendingOverview(tx, smile))).replyDomainsAvailable).toBe(false);
    } finally {
      process.env.SES_INBOUND_DOMAIN = saved;
    }
  });

  it("an agency's domain: its client accounts' replies come back on it, checked by the jobs tick", async () => {
    const { id } = await as(owner, (tx) => addAgencySendingDomain(tx, { agencyId, userId: owner }, "mail.asrclients.in", ses));
    await run((tx) => checkSendingDomain(tx, id, "mail.asrclients.in", ses, "agency"));
    await as(owner, (tx) => setAgencyDefaultSendingDomain(tx, agencyId, id));
    await as(owner, (tx) => setSendingDomainReplies(tx, "agency", id, true, replySes));
    expect(created.at(-1)).toBe("reply.mail.asrclients.in");

    // The tick checks pending reply domains.
    replyIdentity = { ...replyIdentity!, verified: true, dkimStatus: "SUCCESS" };
    expect(await runSendingDomainChecks(run, ses, replySes, { resolveMx: async () => SES_MX })).toBeGreaterThanOrEqual(1);
    const [d] = await as(owner, (tx) => listAgencySendingDomains(tx, agencyId));
    expect(d!.reply).toMatchObject({ domain: "reply.mail.asrclients.in", status: "verified" });
    // And "Verify now" on the agency page reports both.
    const v = await verifyAgencySendingDomainNow((fn) => as(owner, fn), run, agencyId, id, ses, replySes, { resolveMx: async () => SES_MX });
    expect(v).toMatchObject({ result: { status: "verified" }, reply: { status: "verified" } });

    const ravi = await contact(client2, owner, agencyId, "ravi@example.com");
    await run((tx) => deliverEmail(tx, { messageId: null, subAccountId: client2, to: "ravi@example.com", subject: "Hi", body: "Hello" }, { ses }));
    expect(sent.at(-1)!.from).toContain("@mail.asrclients.in>");
    const to = replyToOf(sent.at(-1)!);
    expect(parseSignedReplyAddress(to)).toEqual({ target: { kind: "contact", contactId: ravi }, domain: "reply.mail.asrclients.in" });
    expect(await inbound(received(to, "Got it"))).toBe("stored");
    expect(await threadOf(ravi)).toEqual(["Got it"]);

    // Another agency's contact on this agency's reply domain: not taken.
    const { user: otherUser, agency: otherAgency } = others;
    const outsider = await contact(stranger, otherUser, otherAgency, "outsider2@example.com");
    expect(await inbound(received(replyAddress({ kind: "contact", contactId: outsider }, "reply.mail.asrclients.in")!, "Not yours"))).toBe("unknown");
  });
});
