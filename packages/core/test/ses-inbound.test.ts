import { contacts, conversations, messages, withService, withUser, type UserTx } from "@asr/db";
import { and, eq } from "drizzle-orm";
import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  builtinReplyTo,
  createAgency,
  createContact,
  createSubAccount,
  deliverEmail,
  getEmailSettings,
  handleSesInbound,
  inboundThreadRefs,
  inboundVerdictProblem,
  parseReplyAddress,
  replyAddress,
  saveEmailInbound,
  snsStringToSign,
  type SesApi,
  type SesMessage,
  type SnsMessage,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
const DOMAIN = "reply.mail.test";
const TOPIC = "arn:aws:sns:us-east-1:123456789012:inbound";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

const sent: SesMessage[] = [];
const ses: SesApi = {
  createDomain: async () => ({ dkimTokens: [] }),
  setMailFrom: async () => {},
  getDomain: async () => null,
  deleteDomain: async () => {},
  send: async (m) => (sent.push(m), { messageId: `ses-${sent.length}` }),
};

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
const getCert = async () => pem;
function sns(type: SnsMessage["Type"], message: unknown, extra: Partial<SnsMessage> = {}): string {
  const m: SnsMessage = {
    Type: type,
    MessageId: randomBytes(8).toString("hex"),
    TopicArn: TOPIC,
    Message: typeof message === "string" ? message : JSON.stringify(message),
    Timestamp: new Date().toISOString(),
    SignatureVersion: "2",
    Signature: "",
    SigningCertURL: "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-abc.pem",
    ...extra,
  };
  m.Signature = createSign("RSA-SHA256").update(snsStringToSign(m)).sign(privateKey, "base64");
  return JSON.stringify(m);
}

const PASS = { status: "PASS" };
/** An SES "Received" notification with the email inside (SNS action, base64). */
function received(email: string, recipients: string[], verdicts: Record<string, unknown> = {}) {
  return sns("Notification", {
    notificationType: "Received",
    mail: { messageId: randomBytes(6).toString("hex") },
    receipt: { recipients, spamVerdict: PASS, virusVerdict: PASS, spfVerdict: PASS, dkimVerdict: PASS, dmarcVerdict: PASS, action: { type: "SNS", encoding: "BASE64" }, ...verdicts },
    content: Buffer.from(email).toString("base64"),
  });
}
const mail = (o: { from: string; to: string; body: string; id: string; subject?: string; headers?: string[]; extra?: string[] }) =>
  [
    `From: ${o.from}`,
    `To: ${o.to}`,
    `Subject: ${o.subject ?? "Re: Your visit"}`,
    `Message-ID: <${o.id}@mail.test>`,
    "Date: Thu, 03 Dec 2026 10:00:00 +0530",
    ...(o.headers ?? []),
    ...(o.extra ?? ["Content-Type: text/plain; charset=utf-8", "", o.body]),
  ].join("\r\n");

const uploads: string[] = [];
const deps = { topicArns: [TOPIC], getCert, domain: DOMAIN, ses, upload: async (p: string) => void uploads.push(p) };
const inbound = (raw: string, extra: Partial<Parameters<typeof handleSesInbound>[2]> = {}) => handleSesInbound(run, raw, { ...deps, ...extra });
const threadOf = async (contactId: string) => {
  const [c] = await t.admin.select().from(conversations).where(eq(conversations.contactId, contactId));
  return c ? t.admin.select().from(messages).where(eq(messages.conversationId, c.id)).orderBy(messages.createdAt) : [];
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other Clinic" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("reply addresses", () => {
  it("names the contact or account, signed, and only reads back our own", () => {
    const contactId = "0b9f3c1e-6a3e-4d55-9b0a-1f2e3d4c5b6a";
    const a = replyAddress({ kind: "contact", contactId }, DOMAIN)!;
    expect(a).toMatch(/^c0b9f3c1e6a3e4d559b0a1f2e3d4c5b6a\.[0-9a-f]{12}@reply\.mail\.test$/);
    expect(a.split("@")[0]!.length).toBeLessThanOrEqual(64);
    expect(parseReplyAddress(a, DOMAIN)).toEqual({ kind: "contact", contactId });
    expect(parseReplyAddress(a.toUpperCase(), DOMAIN)).toEqual({ kind: "contact", contactId });
    expect(parseReplyAddress(replyAddress({ kind: "account", subAccountId: contactId }, DOMAIN)!, DOMAIN)).toEqual({ kind: "account", subAccountId: contactId });
    // A made-up address for another contact, the wrong domain, or no receiving domain: not ours.
    expect(parseReplyAddress(a.replace(/^c0/, "c1"), DOMAIN)).toBeNull();
    expect(parseReplyAddress(a.replace(/\.[0-9a-f]{12}@/, ".000000000000@"), DOMAIN)).toBeNull();
    expect(parseReplyAddress(a, "other.test")).toBeNull();
    expect(replyAddress({ kind: "contact", contactId }, null)).toBeNull();
  });

  it("drops viruses, spam and DMARC failures, and threads by SES message ids", () => {
    expect(inboundVerdictProblem({ virusVerdict: { status: "FAIL" } })).toBe("virus");
    expect(inboundVerdictProblem({ spamVerdict: { status: "FAIL" } })).toBe("spam");
    expect(inboundVerdictProblem({ dmarcVerdict: { status: "FAIL" }, dmarcPolicy: "REJECT" })).toBe("dmarc");
    expect(inboundVerdictProblem({ dmarcVerdict: { status: "FAIL" }, dmarcPolicy: "none" })).toBeNull();
    expect(inboundVerdictProblem({ spamVerdict: { status: "GRAY" }, virusVerdict: PASS })).toBeNull();
    expect(inboundThreadRefs(["<abc@mail.test>", "<0109-xyz-000000@ap-south-1.amazonses.com>", "<0200@email.amazonses.com>"])).toEqual([
      "<abc@mail.test>",
      "<0109-xyz-000000@ap-south-1.amazonses.com>",
      "0109-xyz-000000",
      "<0200@email.amazonses.com>",
      "0200",
    ]);
  });
});

describe("built-in emails carry the reply address", () => {
  it("uses the contact's address when replies come into Conversations, else the reply-to", async () => {
    const s = { reply_to: "desk@smile.in", contact_id: "0b9f3c1e-6a3e-4d55-9b0a-1f2e3d4c5b6a", inbound_replies: true, from_name: null, business_name: "Smile Dental" };
    expect(builtinReplyTo(s, subAccountId, DOMAIN)).toMatch(/^"Smile Dental" <c0b9f3c1e6a3e4d559b0a1f2e3d4c5b6a\.[0-9a-f]{12}@reply\.mail\.test>$/);
    expect(builtinReplyTo({ ...s, contact_id: null }, subAccountId, DOMAIN)).toContain(`<a${subAccountId.replace(/-/g, "")}.`);
    expect(builtinReplyTo({ ...s, inbound_replies: false }, subAccountId, DOMAIN)).toBe("desk@smile.in");
    expect(builtinReplyTo(s, subAccountId, null)).toBe("desk@smile.in");

    process.env.SES_INBOUND_DOMAIN = DOMAIN;
    try {
      const asha = (await as(owner, (tx) => createContact(tx, { agencyId, subAccountId, userId: owner }, { firstName: "Asha", email: "asha@example.com" }))).id;
      const r = await run((tx) => deliverEmail(tx, { messageId: null, subAccountId, to: "Asha@example.com", subject: "Hi", body: "Hello" }, { ses }));
      expect(r.ok).toBe(true);
      expect(parseReplyAddress(/<(.+)>/.exec(sent.at(-1)!.replyTo!)![1]!, DOMAIN)).toEqual({ kind: "contact", contactId: asha });
      const settings = await as(owner, (tx) => getEmailSettings(tx, subAccountId));
      expect(settings.inbound).toMatchObject({ available: true, enabled: true, forwardTo: null, createContacts: false });
      expect(parseReplyAddress(settings.inbound.accountAddress!, DOMAIN)).toEqual({ kind: "account", subAccountId });
    } finally {
      delete process.env.SES_INBOUND_DOMAIN;
    }
  });
});

describe("receiving replies (SES → SNS → webhook)", () => {
  it("accepts only signed messages from the receiving topic, and confirms the subscription", async () => {
    const confirmUrl = "https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=x";
    const fetched: string[] = [];
    const fetchFake = (async (u: string) => (fetched.push(u), new Response("ok"))) as unknown as typeof fetch;
    expect(await inbound(sns("SubscriptionConfirmation", "confirm", { SubscribeURL: confirmUrl, Token: "x" }), { fetch: fetchFake })).toBe("confirmed");
    expect(fetched).toEqual([confirmUrl]);
    expect(await inbound(sns("Notification", { notificationType: "Received" }, { TopicArn: "arn:aws:sns:us-east-1:1:other" }))).toBe("invalid");
    const tampered = JSON.parse(received(mail({ from: "x@example.com", to: "y@reply.mail.test", body: "hi", id: "t1" }), []));
    tampered.Message = tampered.Message.replace("Received", "Received ");
    expect(await inbound(JSON.stringify(tampered))).toBe("invalid");
  });

  it("stores a contact's reply in their thread once, with files, and forwards a copy", async () => {
    const asha = (await t.admin.select().from(contacts).where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.firstName, "Asha"))))[0]!.id;
    const to = replyAddress({ kind: "contact", contactId: asha }, DOMAIN)!;
    // Spam, a made-up address, an auto-reply: nothing stored.
    expect(await inbound(received(mail({ from: "asha@example.com", to, body: "Buy now", id: "s1" }), [to], { spamVerdict: { status: "FAIL" } }))).toBe("rejected");
    expect(await inbound(received(mail({ from: "asha@example.com", to, body: "hi", id: "s2" }), [to.replace(/\.[0-9a-f]{12}@/, ".abcdefabcdef@")]))).toBe("unknown");
    expect(await inbound(received(mail({ from: "asha@example.com", to, body: "Away", id: "s3", headers: ["Auto-Submitted: auto-replied"] }), [to]))).toBe("ignored");
    expect(await threadOf(asha)).toHaveLength(0);

    await as(owner, (tx) => saveEmailInbound(tx, subAccountId, { enabled: true, forwardTo: "Desk@Smile.in", createContacts: false }));
    const withFile = mail({
      from: '"Asha" <asha@example.com>',
      to,
      body: "",
      id: "r1",
      extra: [
        'Content-Type: multipart/mixed; boundary="b"',
        "",
        "--b",
        "Content-Type: text/plain; charset=utf-8",
        "",
        "6pm works!",
        "",
        "On Wed, Smile Dental wrote:",
        "> See you at 5?",
        "--b",
        'Content-Type: application/pdf; name="report.pdf"',
        'Content-Disposition: attachment; filename="report.pdf"',
        "Content-Transfer-Encoding: base64",
        "",
        "JVBERi0xLjQK",
        "--b--",
      ],
    });
    const before = sent.length;
    expect(await inbound(received(withFile, ["someone@else.test", to]))).toBe("stored");
    expect(await inbound(received(withFile, [to]))).toBe("ignored"); // SNS delivered it twice
    const thread = await threadOf(asha);
    expect(thread.map((m) => ({ d: m.direction, s: m.status, b: m.body, n: m.attachments.map((a) => a.name) }))).toEqual([{ d: "inbound", s: "received", b: "6pm works!", n: ["report.pdf"] }]);
    expect(uploads).toHaveLength(1);
    const [conv] = await t.admin.select().from(conversations).where(eq(conversations.contactId, asha));
    expect(conv).toMatchObject({ unreadCount: 1, status: "open" });
    // The forwarded copy.
    expect(sent.length).toBe(before + 1);
    expect(sent.at(-1)).toMatchObject({ to: "desk@smile.in", replyTo: "asha@example.com", subject: "Fwd: Re: Your visit", attachments: [expect.objectContaining({ filename: "report.pdf" })] });
    expect(sent.at(-1)!.text).toContain("6pm works!");
  });

  it("threads replies to the account address, matches senders, and creates contacts only when allowed", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await as(owner, (tx) => saveEmailInbound(tx, subAccountId, { enabled: true, forwardTo: "", createContacts: false }));
    const bala = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Bala", email: "bala@example.com" }))).id;
    const [conv] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: bala }).returning();
    // A built-in email sent to Bala (SES message id stored as the provider id).
    await t.admin.insert(messages).values({ agencyId, subAccountId, conversationId: conv!.id, direction: "outbound", channel: "email", subject: "Offer", body: "Hi", status: "sent", providerMessageId: "0109-abc-000000" });
    const account = replyAddress({ kind: "account", subAccountId }, DOMAIN)!;

    // From another address of Bala's, replying to the built-in email: threads by In-Reply-To.
    const reply = mail({ from: "bala.work@example.org", to: account, body: "Interested", id: "a1", headers: ["In-Reply-To: <0109-abc-000000@ap-south-1.amazonses.com>"] });
    expect(await inbound(received(reply, [account]))).toBe("stored");
    expect((await threadOf(bala)).map((m) => m.body)).toEqual(["Hi", "Interested"]);

    // An unknown sender: skipped, until the account allows new contacts.
    const stranger = mail({ from: '"Neha Gupta" <neha@example.com>', to: account, body: "Do you do braces?", id: "a2" });
    expect(await inbound(received(stranger, [account]))).toBe("ignored");
    expect(await t.admin.select().from(contacts).where(eq(contacts.email, "neha@example.com"))).toEqual([]);
    await as(owner, (tx) => saveEmailInbound(tx, subAccountId, { enabled: true, forwardTo: "", createContacts: true }));
    expect(await inbound(received(mail({ ...{ from: '"Neha Gupta" <neha@example.com>', to: account, body: "Do you do braces?", id: "a3" } }), [account]))).toBe("stored");
    const [neha] = await t.admin.select().from(contacts).where(eq(contacts.email, "neha@example.com"));
    expect(neha).toMatchObject({ subAccountId, firstName: "Neha", lastName: "Gupta", source: "Email" });

    // The other account's address never lands here.
    const other = replyAddress({ kind: "account", subAccountId: otherSub }, DOMAIN)!;
    expect(await inbound(received(mail({ from: "bala@example.com", to: other, body: "Wrong place?", id: "a4" }), [other]))).toBe("ignored");
    expect((await threadOf(bala)).map((m) => m.body)).toEqual(["Hi", "Interested"]);
  });

  it("reads larger emails from S3 when the receipt rule stores them there", async () => {
    const bala = (await t.admin.select().from(contacts).where(eq(contacts.email, "bala@example.com")))[0]!.id;
    const to = replyAddress({ kind: "contact", contactId: bala }, DOMAIN)!;
    const reads: string[] = [];
    const s3 = async (bucket: string, key: string) => (reads.push(`${bucket}/${key}`), Buffer.from(mail({ from: "bala@example.com", to, body: "From S3", id: "big1" })));
    const raw = sns("Notification", {
      notificationType: "Received",
      mail: { messageId: "m-big" },
      receipt: { recipients: [to], spamVerdict: PASS, virusVerdict: PASS, action: { type: "S3", bucketName: "asr-inbound", objectKey: "replies/m-big" } },
    });
    expect(await inbound(raw, { s3 })).toBe("stored");
    expect(reads).toEqual(["asr-inbound/replies/m-big"]);
    expect((await threadOf(bala)).at(-1)!.body).toBe("From S3");
  });
});
