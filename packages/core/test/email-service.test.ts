import { agencies, contacts, emailSettings, emailUsage, messages, taxProfiles, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { withinOneUtcDay } from "./utc-day";
import {
  addAgencySendingDomain,
  addSendingDomain,
  checkSendingDomain,
  connectEmailChannel,
  createAgency,
  createContact,
  createSubAccount,
  deliverEmail,
  deliverMessage,
  emailUsageCsv,
  parseUsageMonth,
  queueLimit,
  setEmailMonthlyCap,
  domainDnsRecords,
  emailUsageByAccount,
  getConversation,
  getEmailSettings,
  handleSesNotification,
  listAgencySendingDomains,
  listSendingDomains,
  removeAgencySendingDomain,
  runSendingDomainChecks,
  setAgencyDefaultSendingDomain,
  marketingCompliance,
  oneLine,
  normalizeDomain,
  openConversation,
  parseCopies,
  queueMessage,
  removeSendingDomain,
  resumeEmailSending,
  saveEmailSettings,
  sendTestEmail,
  sesApi,
  startOfUtcMonth,
  SesError,
  sesIdentityCandidates,
  sesTenantName,
  snsStringToSign,
  textToHtml,
  verifySnsMessage,
  type MailMessage,
  type SesApi,
  type SesIdentity,
  type SesMessage,
  type SnsMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";
process.env.AWS_SES_ACCESS_KEY_ID = "AKIATEST";
process.env.AWS_SES_SECRET_ACCESS_KEY = "secret";
process.env.AWS_SES_REGION = "ap-south-1";
process.env.AWS_SES_CONFIGURATION_SET = "asr-crm";
process.env.EMAIL_SHARED_DOMAIN = "mail.asrmediapro.com";
const TOPIC = "arn:aws:sns:ap-south-1:123456789012:ses-events";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

// A fake SES: records sends, and a domain identity whose state the test controls.
const sent: SesMessage[] = [];
const deleted: string[] = [];
let identity: SesIdentity | null = { verified: false, dkimStatus: "PENDING", dkimTokens: ["tok1", "tok2", "tok3"], mailFromDomain: null, mailFromStatus: null };
const ses: SesApi = {
  createDomain: async () => ({ dkimTokens: ["tok1", "tok2", "tok3"] }),
  setMailFrom: async () => {},
  getDomain: async () => identity,
  deleteDomain: async (d) => void deleted.push(d),
  send: async (m) => (sent.push(m), { messageId: `ses-${sent.length}` }),
};

// SNS signing with a test key (the real one comes from SNS's certificate URL).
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
    SigningCertURL: "https://sns.ap-south-1.amazonaws.com/SimpleNotificationService-abc.pem",
    ...extra,
  };
  m.Signature = createSign("RSA-SHA256").update(snsStringToSign(m)).sign(privateKey, "base64");
  return JSON.stringify(m);
}
const event = (raw: string, opts: Parameters<typeof handleSesNotification>[2] = {}) => run((tx) => handleSesNotification(tx, raw, { topicArns: [TOPIC], getCert, ...opts }));

// The send limits and usage counts use the database's day (email_usage.day, "this month"), so the file runs inside one
// UTC day and takes its dates from the database (test/utc-day.ts): a run that crossed midnight split the counts.
let today: string;
const dbNow = async () => new Date((await t.admin.execute<{ ms: number }>(sql`select (extract(epoch from now()) * 1000)::float8 as ms`))[0]!.ms);
const thisMonth = () => startOfUtcMonth(new Date(`${today}T00:00:00Z`));

beforeAll(async () => {
  t = await createTestDb();
  today = await withinOneUtcDay(dbNow);
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
}, 240_000); // up to 3 minutes' wait for the new UTC day

afterAll(async () => {
  if (today) expect((await dbNow()).toISOString().slice(0, 10), "the file ran past midnight UTC: raise withinOneUtcDay's budget").toBe(today);
  await t?.cleanup();
});

describe("SES API client", () => {
  it("signs requests and sends tags, headers, reply-to and the configuration set", async () => {
    const calls: Request[] = [];
    const f = (async (req: Request) => (calls.push(req), new Response(JSON.stringify({ MessageId: "abc" }), { status: 200 }))) as unknown as typeof fetch;
    const api = sesApi({ accessKeyId: "AKIA", secretAccessKey: "s", region: "ap-south-1", configurationSet: "cs" }, f);
    expect(await api.send({ from: '"Smile" <hi@smile.in>', to: "a@b.com", replyTo: "desk@smile.in", subject: "Hi", text: "Hello", html: "<p>Hello</p>", headers: { "List-Unsubscribe": "<https://x/u>" }, tags: { sub_account_id: "1111-2222" }, configurationSet: "cs" })).toEqual({ messageId: "abc" });
    const req = calls[0]!;
    expect(req.url).toBe("https://email.ap-south-1.amazonaws.com/v2/email/outbound-emails");
    expect(req.headers.get("authorization")).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIA\/\d{8}\/ap-south-1\/ses\/aws4_request/);
    const body = await req.json();
    expect(body).toMatchObject({
      FromEmailAddress: '"Smile" <hi@smile.in>',
      Destination: { ToAddresses: ["a@b.com"] },
      ReplyToAddresses: ["desk@smile.in"],
      Content: { Simple: { Subject: { Data: "Hi" }, Body: { Text: { Data: "Hello" }, Html: { Data: "<p>Hello</p>" } }, Headers: [{ Name: "List-Unsubscribe", Value: "<https://x/u>" }] } },
      EmailTags: [{ Name: "sub_account_id", Value: "1111-2222" }],
      ConfigurationSetName: "cs",
    });
    // Copies: Cc and Bcc go in the destination (SES writes the Cc header; Bcc stays hidden).
    await api.send({ from: "hi@smile.in", to: "a@b.com", cc: ["c@d.com"], bcc: ["e@f.com"], subject: "Hi", text: "Hello" });
    expect(((await calls[1]!.json()) as { Destination: unknown }).Destination).toEqual({ ToAddresses: ["a@b.com"], CcAddresses: ["c@d.com"], BccAddresses: ["e@f.com"] });
    // Errors carry SES's code; an identity that's gone reads as null.
    const notFound = (async () => new Response(JSON.stringify({ message: "nope" }), { status: 404, headers: { "x-amzn-ErrorType": "NotFoundException:http://x" } })) as unknown as typeof fetch;
    expect(await sesApi({ accessKeyId: "A", secretAccessKey: "s", region: "ap-south-1", configurationSet: null }, notFound).getDomain("x.com")).toBeNull();
  });

  it("sets up tenants: looks up the account id once, ignores what already exists, and sends with the tenant", async () => {
    const calls: { url: string; body: string }[] = [];
    const f = (async (req: Request) => {
      const body = await req.text();
      calls.push({ url: req.url, body });
      if (req.url.startsWith("https://sts.")) return new Response("<GetCallerIdentityResponse><GetCallerIdentityResult><Account>123456789012</Account></GetCallerIdentityResult></GetCallerIdentityResponse>");
      if (req.url.endsWith("/v2/email/tenants")) return new Response(JSON.stringify({ message: "exists" }), { status: 400, headers: { "x-amzn-ErrorType": "AlreadyExistsException:http://x" } });
      if (req.url.endsWith("/v2/email/tenants/resources") && body.includes("configuration-set")) return new Response(JSON.stringify({ message: "denied" }), { status: 403, headers: { "x-amzn-ErrorType": "AccessDeniedException:http://x" } });
      return new Response(JSON.stringify({ MessageId: "m1" }));
    }) as unknown as typeof fetch;
    const api = sesApi({ accessKeyId: "AKIA", secretAccessKey: "s", region: "ap-south-1", configurationSet: "cs" }, f);
    expect(await api.resourceArn!("identity", "smile.in")).toBe("arn:aws:ses:ap-south-1:123456789012:identity/smile.in");
    expect(await api.resourceArn!("configuration-set", "cs")).toBe("arn:aws:ses:ap-south-1:123456789012:configuration-set/cs");
    expect(calls.filter((c) => c.url.startsWith("https://sts.")).length).toBe(1);
    // Given in the environment: no lookup at all.
    expect(await sesApi({ accessKeyId: "A", secretAccessKey: "s", region: "us-east-1", configurationSet: null, accountId: "999999999999" }, f).resourceArn!("identity", "x.com")).toBe("arn:aws:ses:us-east-1:999999999999:identity/x.com");
    expect(calls.filter((c) => c.url.startsWith("https://sts.")).length).toBe(1);

    calls.length = 0;
    const name = sesTenantName("1111-2222");
    await api.ensureTenant!(name, ["arn:aws:ses:ap-south-1:123456789012:identity/smile.in"], { sub_account_id: "1111-2222" });
    expect(calls.map((c) => c.url.replace("https://email.ap-south-1.amazonaws.com/v2/email", ""))).toEqual(["/tenants", "/tenants/resources"]);
    expect(JSON.parse(calls[0]!.body)).toEqual({ TenantName: "sa-1111-2222", Tags: [{ Key: "sub_account_id", Value: "1111-2222" }] });
    expect(JSON.parse(calls[1]!.body)).toEqual({ TenantName: "sa-1111-2222", ResourceArn: "arn:aws:ses:ap-south-1:123456789012:identity/smile.in" });
    // Other errors (missing IAM permission) are not swallowed.
    await expect(api.ensureTenant!(name, ["arn:aws:ses:ap-south-1:123456789012:configuration-set/cs"])).rejects.toThrow(SesError);

    calls.length = 0;
    await api.send({ from: "a@smile.in", to: "b@c.com", subject: "Hi", text: "Hello", tenant: name });
    expect(JSON.parse(calls[0]!.body)).toMatchObject({ TenantName: "sa-1111-2222" });
    await api.send({ from: "a@smile.in", to: "b@c.com", subject: "Hi", text: "Hello" });
    expect(JSON.parse(calls[1]!.body).TenantName).toBeUndefined();
  });

  it("builds the DNS records and simple HTML", () => {
    expect(normalizeDomain(" https://WWW.Smile.in/path ")).toBe("www.smile.in");
    expect(normalizeDomain("hello@smile.in")).toBe("smile.in");
    const r = domainDnsRecords("smile.in", ["a1"], "ap-south-1", "bounce.smile.in");
    expect(r).toEqual([
      { purpose: "DKIM", type: "CNAME", name: "a1._domainkey.smile.in", value: "a1.dkim.amazonses.com", required: true },
      { purpose: "MAIL FROM", type: "MX", name: "bounce.smile.in", priority: 10, value: "feedback-smtp.ap-south-1.amazonses.com", required: false },
      { purpose: "SPF", type: "TXT", name: "bounce.smile.in", value: "v=spf1 include:amazonses.com ~all", required: false },
      { purpose: "DMARC", type: "TXT", name: "_dmarc.smile.in", value: "v=DMARC1; p=none;", required: false },
    ]);
    expect(textToHtml("Hi <b>\nSee https://x.com/a.")).toContain('Hi &lt;b&gt;<br>See <a href="https://x.com/a">https://x.com/a</a>.');
  });
});

describe("SNS signatures", () => {
  it("accepts SNS-signed messages only", async () => {
    const good = JSON.parse(sns("Notification", { a: 1 })) as SnsMessage;
    expect(await verifySnsMessage(good, { getCert })).toBe(true);
    expect(await verifySnsMessage({ ...good, Message: '{"a":2}' }, { getCert })).toBe(false); // tampered
    expect(await verifySnsMessage({ ...good, SigningCertURL: "https://evil.example.com/cert.pem" }, { getCert })).toBe(false);
    expect(await verifySnsMessage({ ...good, SigningCertURL: "http://sns.ap-south-1.amazonaws.com/x.pem" }, { getCert })).toBe(false);
    expect(await verifySnsMessage(good, { getCert, now: () => new Date(Date.now() + 2 * 86_400_000) })).toBe(false); // too old
  });
});

describe("built-in email", () => {
  const scope = () => ({ agencyId, subAccountId, userId: owner });

  it("sends from the shared alias with the client's reply-to, counts usage, and adds the marketing footer", async () => {
    const s = await as(owner, (tx) => getEmailSettings(tx, subAccountId));
    expect(s).toMatchObject({ provider: "builtin_ses", fallbackAddress: expect.stringMatching(/^smile-dental-[0-9a-f]{6}@mail\.asrmediapro\.com$/) });
    await as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "builtin_ses", fromName: "Smile Dental Clinic", replyTo: "desk@smile.in", physicalAddress: "12 MG Road\nBengaluru 560001" }));
    await expect(as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "custom_smtp" }))).rejects.toThrow("Connect your own email account");

    const contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope(), contactId));
    const q = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Your visit", body: "See you at 5pm." })))!;
    expect(await run((tx) => deliverMessage(tx, q, { ses }))).toBe("sent");
    const m = sent.at(-1)!;
    expect(m).toMatchObject({ from: `"Smile Dental Clinic" <${s.fallbackAddress}>`, to: "asha@example.com", replyTo: "desk@smile.in", subject: "Your visit", text: "See you at 5pm.", configurationSet: "asr-crm" });
    expect(m.tags).toMatchObject({ sub_account_id: subAccountId, agency_id: agencyId, kind: "transactional" });
    expect(m.headers).toEqual({});
    const [row] = await t.admin.select().from(messages).where(eq(messages.id, q.messageId));
    expect(row).toMatchObject({ status: "sent", providerMessageId: `ses-${sent.length}` });

    // Marketing: footer with the business name and postal address, and one-click unsubscribe headers.
    expect(await run((tx) => deliverMessage(tx, { ...q, marketing: { contactId } }, { ses }))).toBe("sent");
    const mk = sent.at(-1)!;
    expect(mk.text).toMatch(/See you at 5pm\.\n\n—\nSmile Dental\n12 MG Road, Bengaluru 560001\nDon't want these emails\?\nUnsubscribe: https:\/\/crm\.example\.test\/u\/\S+$/);
    expect(mk.headers).toEqual({ "List-Unsubscribe": expect.stringMatching(/^<https:\/\/crm\.example\.test\/api\/unsubscribe\/\S+>$/), "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    expect(mk.tags?.kind).toBe("marketing");
    expect(mk.html).toContain("Don't want these emails?");
    expect(mk.html).toMatch(/<a href="https:\/\/crm\.example\.test\/u\/[^"]+"[^>]*>Unsubscribe<\/a>/);
    expect(mk.html).toContain("font-size:12px");
    expect(mk.html).not.toMatch(/Unsubscribe: https:/);
    expect(mk.html).toContain("See you at 5pm.");
    const usage = await as(owner, (tx) => emailUsageByAccount(tx, { agencyId }, thisMonth()));
    expect(usage).toEqual([expect.objectContaining({ name: "Smile Dental", sent: 2, delivered: 0 })]);

    // The client's own working domain (docs/FUNNELS.md "Links in messages on the client's domain"): the unsubscribe links open there,
    // not before it works.
    const { domains } = await import("@asr/db");
    await t.admin.insert(domains).values({ agencyId, subAccountId, hostname: "www.smile.test", status: "pending" });
    const again = async () => {
      expect(await run((tx) => deliverMessage(tx, { ...q, marketing: { contactId } }, { ses }))).toBe("sent");
      return sent.at(-1)!;
    };
    expect((await again()).headers!["List-Unsubscribe"]).toContain("<https://crm.example.test/api/unsubscribe/");
    await t.admin.update(domains).set({ status: "active" }).where(eq(domains.hostname, "www.smile.test"));
    const onDomain = await again();
    expect(onDomain.headers!["List-Unsubscribe"]).toMatch(/^<https:\/\/www\.smile\.test\/api\/unsubscribe\/\S+>$/);
    expect(`${onDomain.text} ${onDomain.html}`).not.toContain("crm.example.test");
    expect(onDomain.html).toMatch(/<a href="https:\/\/www\.smile\.test\/u\/[^"]+"/);
    await t.admin.delete(domains).where(eq(domains.hostname, "www.smile.test"));

    // A test email from the settings page.
    await run((tx) => tx.execute(sql`select 1`));
    const r = await sendTestEmail(run, subAccountId, "me@example.com", { ses });
    expect(r).toMatchObject({ ok: true, via: "builtin_ses" });
    expect(sent.at(-1)!.tags?.kind).toBe("test");
    expect(marketingCompliance("x", { origin: null, contactId, postalAddress: null, businessName: "B" })).toEqual({ body: "x", headers: {} });
  });

  it("uses the sub-account logo on marketing mail, and the company name when that logo is missing", async () => {
    await as(owner, (tx) => tx.update(agencies).set({ branding: { logoUrl: "https://cdn.example.com/agency.png" } }).where(eq(agencies.id, agencyId)));
    await as(owner, (tx) =>
      tx.insert(taxProfiles).values({ subAccountId, agencyId, invoicePrefix: "SMI", logoUrl: "https://cdn.example.com/smile.png" }).onConflictDoUpdate({ target: taxProfiles.subAccountId, set: { logoUrl: "https://cdn.example.com/smile.png" } }),
    );
    const [logo] = await run((tx) => tx.execute<{ logo: string | null }>(sql`select app.sub_account_email_logo(${subAccountId}::uuid) as logo`));
    expect(logo?.logo).toBe("https://cdn.example.com/smile.png");
    const [agencyLogo] = await run((tx) => tx.execute<{ logo: string | null }>(sql`select app.agency_email_logo(${agencyId}::uuid) as logo`));
    expect(agencyLogo?.logo).toBe("https://cdn.example.com/agency.png");
    await expect(as(owner, (tx) => tx.execute(sql`select app.sub_account_email_logo(${subAccountId}::uuid)`))).rejects.toSatisfy((error: { cause?: { code?: string } }) => error.cause?.code === "42501");

    const contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Meera", email: "meera-logo@example.com" }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope(), contactId));
    const q = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Your visit", body: "See you at 5pm." })))!;
    expect(await run((tx) => deliverMessage(tx, { ...q, marketing: { contactId } }, { ses }))).toBe("sent");
    const mk = sent.at(-1)!;
    expect(mk.html).toContain('src="https://cdn.example.com/smile.png"');
    expect(mk.html).toContain('alt="Smile Dental"');
    expect(mk.html).not.toContain("agency.png");
    expect(mk.html).toContain("Unsubscribe</a>");

    await as(owner, (tx) => tx.update(taxProfiles).set({ logoUrl: null }).where(eq(taxProfiles.subAccountId, subAccountId)));
    const [none] = await run((tx) => tx.execute<{ logo: string | null }>(sql`select app.sub_account_email_logo(${subAccountId}::uuid) as logo`));
    expect(none?.logo).toBeNull();
    expect(await run((tx) => deliverMessage(tx, { ...q, marketing: { contactId } }, { ses }))).toBe("sent");
    const plain = sent.at(-1)!.html!;
    expect(plain).not.toContain("<img");
    expect(plain).not.toContain("agency.png");
    expect(plain).toContain("font-weight:700");
    expect(plain).toContain("Smile Dental");
  });

  it("verifies a domain with SES and sends from it once verified", async () => {
    await expect(as(owner, (tx) => addSendingDomain(tx, scope(), "asrmediapro.com", ses))).rejects.toThrow("belongs to the platform");
    await expect(as(owner, (tx) => addSendingDomain(tx, scope(), "not a domain", ses))).rejects.toThrow("Enter a domain");
    const { id } = await as(owner, (tx) => addSendingDomain(tx, scope(), "https://Smile.in/", ses));
    await expect(as(owner, (tx) => addSendingDomain(tx, scope(), "smile.in", ses))).rejects.toThrow("already been added");
    let [d] = await as(owner, (tx) => listSendingDomains(tx, subAccountId));
    expect(d).toMatchObject({ domain: "smile.in", status: "pending", dkimTokens: ["tok1", "tok2", "tok3"], mailFromDomain: "bounce.smile.in" });
    expect(d!.records.map((r) => r.name)).toEqual(["tok1._domainkey.smile.in", "tok2._domainkey.smile.in", "tok3._domainkey.smile.in", "bounce.smile.in", "bounce.smile.in", "_dmarc.smile.in"]);
    await expect(as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "builtin_ses", domainId: id, fromLocal: "hello" }))).rejects.toThrow("isn't verified yet");

    expect(await run((tx) => checkSendingDomain(tx, id, "smile.in", ses))).toMatchObject({ status: "pending" });
    identity = { ...identity!, verified: true, dkimStatus: "SUCCESS", mailFromStatus: "SUCCESS" };
    expect(await run((tx) => checkSendingDomain(tx, id, "smile.in", ses))).toMatchObject({ status: "verified" });
    [d] = await as(owner, (tx) => listSendingDomains(tx, subAccountId));
    expect(d).toMatchObject({ status: "verified", mailFromStatus: "SUCCESS", verifiedAt: expect.any(Date) });
    await expect(as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "builtin_ses", domainId: id }))).rejects.toThrow("part before the @");
    await as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "builtin_ses", domainId: id, fromLocal: "Hello", fromName: "Smile", replyTo: "", physicalAddress: "12 MG Road" }));
    await sendTestEmail(run, subAccountId, "me@example.com", { ses });
    expect(sent.at(-1)).toMatchObject({ from: '"Smile" <hello@smile.in>', replyTo: null });

    // If SES later says it's no longer verified, sending falls back to the shared alias.
    identity = { ...identity!, verified: false, dkimStatus: "FAILED" };
    expect(await run((tx) => checkSendingDomain(tx, id, "smile.in", ses))).toMatchObject({ status: "failed" });
    await sendTestEmail(run, subAccountId, "me@example.com", { ses });
    expect(sent.at(-1)!.from).toMatch(/<smile-dental-[0-9a-f]{6}@mail\.asrmediapro\.com>$/);
    await as(owner, (tx) => removeSendingDomain(tx, subAccountId, id, ses));
    expect(deleted).toEqual(["smile.in"]);
    expect(await as(owner, (tx) => listSendingDomains(tx, subAccountId))).toEqual([]);
  });

  it("refuses only the platform's own domain, not every domain with the same ending (.co.in)", async () => {
    const before = process.env.EMAIL_SHARED_DOMAIN;
    process.env.EMAIL_SHARED_DOMAIN = "mail.asrpro.co.in";
    try {
      await expect(as(owner, (tx) => addSendingDomain(tx, scope(), "news.asrpro.co.in", ses))).rejects.toThrow("belongs to the platform");
      // Another .co.in domain gets past the check (SES refusing it here, so nothing is left behind).
      const down = { ...ses, createDomain: async () => Promise.reject(new Error("SES is down")) } as SesApi;
      await expect(as(owner, (tx) => addSendingDomain(tx, scope(), "smileclinic.co.in", down))).rejects.toThrow("couldn't add the domain: SES is down");
    } finally {
      if (before === undefined) delete process.env.EMAIL_SHARED_DOMAIN;
      else process.env.EMAIL_SHARED_DOMAIN = before;
    }
  });

  it("an agency domain, once verified and chosen, is shared by client accounts without their own", async () => {
    identity = { verified: false, dkimStatus: "PENDING", dkimTokens: ["tok1", "tok2", "tok3"], mailFromDomain: null, mailFromStatus: null };
    const { id } = await as(owner, (tx) => addAgencySendingDomain(tx, { agencyId, userId: owner }, "Mail.ASRclients.in", ses));
    // One SES identity, one place: a client account can't claim the agency's domain (or the reverse).
    await expect(as(owner, (tx) => addSendingDomain(tx, scope(), "mail.asrclients.in", ses))).rejects.toThrow("already been added");
    await expect(as(owner, (tx) => addAgencySendingDomain(tx, { agencyId, userId: owner }, "mail.asrclients.in", ses))).rejects.toThrow("already been added");
    let [d] = await as(owner, (tx) => listAgencySendingDomains(tx, agencyId));
    expect(d).toMatchObject({ domain: "mail.asrclients.in", status: "pending", isDefault: false, mailFromDomain: "bounce.mail.asrclients.in" });
    // Only a verified domain can be chosen.
    await expect(as(owner, (tx) => setAgencyDefaultSendingDomain(tx, agencyId, id))).rejects.toThrow("verified domain");

    // The background check verifies it.
    identity = { ...identity!, verified: true, dkimStatus: "SUCCESS", mailFromStatus: "SUCCESS" };
    expect(await runSendingDomainChecks(run, ses)).toBeGreaterThanOrEqual(1);
    [d] = await as(owner, (tx) => listAgencySendingDomains(tx, agencyId));
    expect(d).toMatchObject({ status: "verified", verifiedAt: expect.any(Date) });
    await as(owner, (tx) => setAgencyDefaultSendingDomain(tx, agencyId, id));
    const s = await as(owner, (tx) => getEmailSettings(tx, subAccountId));
    expect(s).toMatchObject({ agencyDomain: "mail.asrclients.in", fallbackAddress: expect.stringMatching(/^smile-dental-[0-9a-f]{6}@mail\.asrclients\.in$/) });
    await sendTestEmail(run, subAccountId, "me@example.com", { ses });
    expect(sent.at(-1)!.from).toBe(`"Smile" <${s.fallbackAddress}>`);

    // Not verified any more: back to the platform's domain until it is.
    identity = { ...identity!, verified: false, dkimStatus: "FAILED" };
    await run((tx) => checkSendingDomain(tx, id, "mail.asrclients.in", ses, "agency"));
    await sendTestEmail(run, subAccountId, "me@example.com", { ses });
    expect(sent.at(-1)!.from).toMatch(/<smile-dental-[0-9a-f]{6}@mail\.asrmediapro\.com>$/);
    await as(owner, (tx) => removeAgencySendingDomain(tx, agencyId, id, ses));
    expect(deleted.at(-1)).toBe("mail.asrclients.in");
    expect(await as(owner, (tx) => listAgencySendingDomains(tx, agencyId))).toEqual([]);
  });

  it("with tenants on, each account sends through its own SES tenant, set up once per identity", async () => {
    const tenantCalls: { name: string; arns: string[]; tags?: Record<string, string> }[] = [];
    let refuseTenant = false;
    const tses: SesApi = {
      ...ses,
      send: async (m) => {
        if (refuseTenant && m.tenant) throw new SesError("The resource is not associated with tenant sa-x", 400, "BadRequestException");
        return ses.send(m);
      },
      resourceArn: async (kind, name) => `arn:aws:ses:ap-south-1:123456789012:${kind}/${name}`,
      ensureTenant: async (name, arns, tags) => void tenantCalls.push({ name, arns, tags }),
    };
    const deps = { ses: tses, tenants: true };
    const name = sesTenantName(subAccountId);
    const state = () => run((tx) => tx.execute<{ tenant: string | null; resources: string[] }>(sql`select * from app.email_tenant_state(${subAccountId}::uuid)`)).then((r) => r[0]);

    // Off (the default): no tenant.
    await sendTestEmail(run, subAccountId, "me@example.com", { ses: tses });
    expect(sent.at(-1)!.tenant).toBeFalsy();
    expect(tenantCalls).toEqual([]);

    // First send: tenant created with the shared domain's identity and the configuration set.
    await sendTestEmail(run, subAccountId, "me@example.com", deps);
    expect(sent.at(-1)!.tenant).toBe(name);
    expect(tenantCalls).toEqual([
      {
        name,
        arns: ["arn:aws:ses:ap-south-1:123456789012:identity/mail.asrmediapro.com", "arn:aws:ses:ap-south-1:123456789012:configuration-set/asr-crm"],
        tags: { sub_account_id: subAccountId, agency_id: agencyId },
      },
    ]);
    expect(await state()).toEqual({ tenant: name, resources: ["arn:aws:ses:ap-south-1:123456789012:configuration-set/asr-crm", "arn:aws:ses:ap-south-1:123456789012:identity/mail.asrmediapro.com"] });

    // Next send: nothing new to set up.
    await sendTestEmail(run, subAccountId, "me@example.com", deps);
    expect(sent.at(-1)!.tenant).toBe(name);
    expect(tenantCalls.length).toBe(1);

    // Its own verified domain: only that identity is added.
    identity = { verified: true, dkimStatus: "SUCCESS", dkimTokens: ["tok1", "tok2", "tok3"], mailFromDomain: "bounce.smile.in", mailFromStatus: "SUCCESS" };
    const { id } = await as(owner, (tx) => addSendingDomain(tx, scope(), "smile.in", tses));
    await run((tx) => checkSendingDomain(tx, id, "smile.in", tses));
    await as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "builtin_ses", domainId: id, fromLocal: "hello" }));
    await sendTestEmail(run, subAccountId, "me@example.com", deps);
    expect(tenantCalls.at(-1)!.arns).toEqual(["arn:aws:ses:ap-south-1:123456789012:identity/smile.in"]);
    expect((await state())!.resources).toHaveLength(3);

    // SES refuses the tenant (changed in AWS): the email still goes out, without it, and the state is reset.
    refuseTenant = true;
    await sendTestEmail(run, subAccountId, "me@example.com", deps);
    expect(sent.at(-1)!.tenant).toBeFalsy();
    expect(await state()).toEqual({ tenant: null, resources: [] });
    refuseTenant = false;

    // Tenant setup failing (e.g. missing IAM permission) never blocks sending.
    await sendTestEmail(run, subAccountId, "me@example.com", { ...deps, ses: { ...tses, ensureTenant: async () => Promise.reject(new SesError("not authorized", 403, "AccessDeniedException")) } });
    expect(sent.at(-1)!.tenant).toBeFalsy();
    expect((await state())!.tenant).toBeNull();

    await as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "builtin_ses" }));
    await as(owner, (tx) => removeSendingDomain(tx, subAccountId, id, tses));
  });

  it("with tenants on, a sending subdomain without its own SES identity is associated through its verified parent", async () => {
    // Production: mail.asrmediapro.com sends with the asrmediapro.com identity; "Identity <mail.asrmediapro.com> does not exist".
    expect(sesIdentityCandidates("mail.asrmediapro.com")).toEqual(["mail.asrmediapro.com", "asrmediapro.com"]);
    expect(sesIdentityCandidates("smile.in")).toEqual(["smile.in"]);
    const tenantCalls: string[][] = [];
    const looked: string[] = [];
    const verified: SesIdentity = { verified: true, dkimStatus: "SUCCESS", dkimTokens: [], mailFromDomain: null, mailFromStatus: null };
    const tses: SesApi = {
      ...ses,
      getDomain: async (d) => (looked.push(d), d === "asrmediapro.com" ? verified : null),
      resourceArn: async (kind, n) => `arn:aws:ses:ap-south-1:123456789012:${kind}/${n}`,
      ensureTenant: async (_name, arns) => {
        if (arns.some((a) => a.endsWith("identity/mail.asrmediapro.com"))) throw new SesError("Identity <mail.asrmediapro.com> does not exist", 404, "NotFoundException");
        tenantCalls.push(arns);
      },
    };
    await run((tx) => tx.execute(sql`select app.email_tenant_record(${subAccountId}::uuid, null, null)`));
    await sendTestEmail(run, subAccountId, "me@example.com", { ses: tses, tenants: true });
    expect(sent.at(-1)!.tenant).toBe(sesTenantName(subAccountId));
    expect(looked).toEqual(["mail.asrmediapro.com", "asrmediapro.com"]);
    expect(tenantCalls).toEqual([["arn:aws:ses:ap-south-1:123456789012:identity/asrmediapro.com", "arn:aws:ses:ap-south-1:123456789012:configuration-set/asr-crm"]]);

    // Next send: the parent's association is recognised without asking SES again.
    await sendTestEmail(run, subAccountId, "me@example.com", { ses: tses, tenants: true });
    expect(sent.at(-1)!.tenant).toBe(sesTenantName(subAccountId));
    expect(looked).toHaveLength(2);
    expect(tenantCalls).toHaveLength(1);
    await run((tx) => tx.execute(sql`select app.email_tenant_record(${subAccountId}::uuid, null, null)`));
  });

  it("the plan's allowance counts built-in sends this month; agencies cap accounts; test emails still go out", async () => {
    const setSent = (n: number) =>
      t.admin.execute(sql`insert into public.email_usage (agency_id, sub_account_id, day, sent) values (${agencyId}, ${subAccountId}, ${today}::date, ${n})
        on conflict (sub_account_id, day) do update set sent = excluded.sent`);
    const [orig] = await t.admin.execute<{ sent: number }>(sql`select coalesce(sum(sent), 0)::int as sent from public.email_usage where sub_account_id = ${subAccountId} and day = ${today}::date`);
    const send = () => run((tx) => deliverEmail(tx, { messageId: null, subAccountId, to: "lead@example.com", subject: "Hi", body: "Hello" }, { ses }));

    // Email is checked at send time from email_usage; WhatsApp still at queue time.
    expect(queueLimit("free", "email")).toBeNull();
    expect(queueLimit("starter", "whatsapp")).toBe(2_000);

    // Free plan: 1,000 built-in emails a month across the agency (test agencies default to unlimited).
    await t.admin.execute(sql`update public.agencies set plan = 'free' where id = ${agencyId}`);
    await setSent(999);
    expect(await send()).toMatchObject({ ok: true });
    expect(await send()).toEqual({ ok: false, error: expect.stringContaining("built-in email allowance (1,000 on the Free plan) is used up") });
    await sendTestEmail(run, subAccountId, "me@example.com", { ses }); // test emails still go out

    // The agency caps this account lower than the plan.
    await setSent(10);
    await expect(as(owner, (tx) => setEmailMonthlyCap(tx, subAccountId, 0))).rejects.toThrow("above 0");
    await as(owner, (tx) => setEmailMonthlyCap(tx, subAccountId, 10));
    expect(await send()).toEqual({ ok: false, error: expect.stringContaining("monthly email limit (10), set by your agency") });
    await as(owner, (tx) => setEmailMonthlyCap(tx, subAccountId, 11));
    expect(await send()).toMatchObject({ ok: true });

    // Usage per account, for a month, and as CSV.
    const rows = await as(owner, (tx) => emailUsageByAccount(tx, { agencyId }, thisMonth()));
    expect(rows.find((r) => r.subAccountId === subAccountId)).toMatchObject({ sent: 11, monthlyCap: 11 });
    const lastYear = await as(owner, (tx) => emailUsageByAccount(tx, { agencyId }, new Date(Date.UTC(2025, 0, 1))));
    expect(lastYear.find((r) => r.subAccountId === subAccountId)!.sent).toBe(0);
    const csv = emailUsageCsv(rows, parseUsageMonth(today.slice(0, 7)));
    expect(csv.split("\r\n")[0]).toBe("month,client_account,sent,delivered,bounced,complained,opened,clicked,monthly_limit");
    expect(csv).toContain(`${today.slice(0, 7)},Smile Dental,11,`);
    expect(csv).toContain(`${today.slice(0, 7)},Total,11`);
    expect(parseUsageMonth("2025-11").toISOString()).toBe("2025-11-01T00:00:00.000Z");
    expect(parseUsageMonth("nope").getTime()).toBe(parseUsageMonth("2999-01").getTime());

    await as(owner, (tx) => setEmailMonthlyCap(tx, subAccountId, null));
    await setSent(orig?.sent ?? 0);
    await t.admin.execute(sql`update public.agencies set plan = 'unlimited' where id = ${agencyId}`);
  });

  it("applies SES events: delivery, opens and clicks, hard bounces and complaints suppress the address", async () => {
    const mk = async (email: string) => {
      const contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: email.split("@")[0], email }))).id;
      const conv = await as(owner, (tx) => openConversation(tx, scope(), contactId));
      const q = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Hi", body: "Hello" })))!;
      await run((tx) => deliverMessage(tx, q, { ses }));
      const [row] = await t.admin.select().from(messages).where(eq(messages.id, q.messageId));
      return { contactId, q, providerId: row!.providerMessageId! };
    };
    const usage = async () => (await t.admin.select().from(emailUsage).where(eq(emailUsage.subAccountId, subAccountId)))[0]!;

    // Untrusted messages are refused.
    expect(await event(sns("Notification", {}, { TopicArn: "arn:aws:sns:ap-south-1:999:other" }))).toBe("invalid");
    expect(await event(JSON.stringify({ ...JSON.parse(sns("Notification", { eventType: "Delivery" })), Signature: "AAAA" }))).toBe("invalid");
    // The subscription is confirmed by visiting SNS's link.
    const visited: string[] = [];
    const f = (async (u: string) => (visited.push(u), new Response("ok"))) as unknown as typeof fetch;
    expect(await event(sns("SubscriptionConfirmation", "confirm", { SubscribeURL: "https://sns.ap-south-1.amazonaws.com/?Action=ConfirmSubscription&Token=x", Token: "x" }), { fetch: f })).toBe("confirmed");
    expect(visited).toHaveLength(1);
    expect(await event(sns("SubscriptionConfirmation", "confirm", { SubscribeURL: "https://evil.example.com/", Token: "x" }), { fetch: f })).toBe("invalid");

    const a = await mk("ok@example.com");
    const before = await usage();
    const delivery = sns("Notification", { eventType: "Delivery", mail: { messageId: a.providerId, destination: ["ok@example.com"] } });
    expect(await event(delivery)).toBe("processed");
    expect(await event(delivery)).toBe("processed"); // SNS may deliver twice: counted once
    expect((await t.admin.select().from(messages).where(eq(messages.id, a.q.messageId)))[0]!.status).toBe("delivered");
    await event(sns("Notification", { eventType: "Open", mail: { messageId: a.providerId } }));
    await event(sns("Notification", { eventType: "Click", mail: { messageId: a.providerId } }));
    expect(await usage()).toMatchObject({ delivered: before.delivered + 1, opened: before.opened + 1, clicked: before.clicked + 1 });
    expect((await t.admin.select().from(messages).where(eq(messages.id, a.q.messageId)))[0]!.status).toBe("read");

    // Hard bounce: the message fails, the contact is suppressed and later sends to them are refused.
    const b = await mk("gone@example.com");
    await event(sns("Notification", { eventType: "Bounce", mail: { messageId: b.providerId }, bounce: { bounceType: "Permanent", bounceSubType: "General", bouncedRecipients: [{ emailAddress: "Gone@example.com", diagnosticCode: "550 5.1.1 user unknown" }] } }));
    expect((await t.admin.select().from(messages).where(eq(messages.id, b.q.messageId)))[0]).toMatchObject({ status: "failed", error: "Bounced: General — 550 5.1.1 user unknown" });
    expect((await t.admin.select().from(contacts).where(eq(contacts.id, b.contactId)))[0]).toMatchObject({ emailStatus: "bounced" });
    const count = sent.length;
    expect(await run((tx) => deliverMessage(tx, b.q, { ses }))).toBe("failed");
    expect(sent.length).toBe(count);
    expect((await t.admin.select().from(messages).where(eq(messages.id, b.q.messageId)))[0]!.error).toContain("bounced before");
    // A soft bounce is only noted.
    const soft = await mk("full@example.com");
    await event(sns("Notification", { eventType: "Bounce", mail: { messageId: soft.providerId }, bounce: { bounceType: "Transient", bounceSubType: "MailboxFull", bouncedRecipients: [{ emailAddress: "full@example.com" }] } }));
    expect((await t.admin.select().from(contacts).where(eq(contacts.id, soft.contactId)))[0]).toMatchObject({ emailStatus: "ok" });

    // Complaint: suppressed and unsubscribed.
    const c = await mk("angry@example.com");
    await event(sns("Notification", { eventType: "Complaint", mail: { messageId: c.providerId }, complaint: { complainedRecipients: [{ emailAddress: "angry@example.com" }], complaintFeedbackType: "abuse" } }));
    expect((await t.admin.select().from(contacts).where(eq(contacts.id, c.contactId)))[0]).toMatchObject({ emailStatus: "complained", unsubscribedAt: expect.any(Date) });
    expect(await usage()).toMatchObject({ bounced: before.bounced + 1, complained: before.complained + 1 });
    // Unknown messages and other event types are ignored.
    expect(await event(sns("Notification", { eventType: "Send", mail: { messageId: "x" } }))).toBe("ignored");
    expect(await event(sns("Notification", { eventType: "Delivery", mail: { messageId: "not-ours" } }))).toBe("processed");
  });

  it("pauses built-in sending when the bounce rate passes 2% and tells the agency owner; the agency resumes it", async () => {
    // 200+ sends this month with a bounce rate just at the limit, then one more hard bounce.
    await t.admin.update(emailUsage).set({ sent: 250, bounced: 5, complained: 0 }).where(eq(emailUsage.subAccountId, subAccountId));
    const contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "X", email: "x@example.com" }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope(), contactId));
    const q = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Hi", body: "Hello" })))!;
    await run((tx) => deliverMessage(tx, q, { ses }));
    const [row] = await t.admin.select().from(messages).where(eq(messages.id, q.messageId));
    const notices: { to: string; subject: string; text: string }[] = [];
    const notify = async (m: { to: string; subject: string; text: string }) => (notices.push(m), "id");
    await event(sns("Notification", { eventType: "Bounce", mail: { messageId: row!.providerMessageId }, bounce: { bounceType: "Permanent", bouncedRecipients: [{ emailAddress: "x@example.com" }] } }), { notify });
    const [st] = await t.admin.select().from(emailSettings).where(eq(emailSettings.subAccountId, subAccountId));
    expect(st!.pausedAt).toBeInstanceOf(Date);
    expect(st!.pauseReason).toBe("Bounce rate 2.39% over the last 251 sends (limit 2%)");
    expect(notices).toEqual([expect.objectContaining({ to: "owner@example.com", subject: "Email sending paused for Smile Dental" })]);

    // Paused: built-in sends are refused (with the reason), and so are test emails.
    await expect(sendTestEmail(run, subAccountId, "me@example.com", { ses })).rejects.toThrow("Built-in email is paused (Bounce rate 2.39%");
    // Your own SMTP still works while built-in is paused.
    const mails: MailMessage[] = [];
    const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: "<smtp-1@t>" }) });
    await as(owner, (tx) => connectEmailChannel(tx, scope(), { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
    expect((await as(owner, (tx) => getEmailSettings(tx, subAccountId))).provider).toBe("custom_smtp");
    expect(await run((tx) => deliverMessage(tx, q, { ses, transport }))).toBe("failed"); // x@ bounced: suppressed on every service
    const y = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Y", email: "y@example.com" }))).id;
    const qy = (await as(owner, async (tx) => queueMessage(tx, scope(), await openConversation(tx, scope(), y), { channel: "email", subject: "Hi", body: "Hello" })))!;
    expect(await run((tx) => deliverMessage(tx, qy, { ses, transport }))).toBe("sent");
    expect(mails.at(-1)).toMatchObject({ from: '"Smile" <hi@smile.in>', to: "y@example.com" });

    await as(owner, (tx) => resumeEmailSending(tx, subAccountId));
    expect((await as(owner, (tx) => getEmailSettings(tx, subAccountId))).pausedAt).toBeNull();
  });
});

describe("Cc and Bcc on inbox emails", () => {
  const scope = () => ({ agencyId, subAccountId, userId: owner });

  it("shows names on one line: a stored double space or line break in the business name reads as one space", () => {
    expect(oneLine("Yash  Get Paid Clients")).toBe("Yash Get Paid Clients");
    expect(oneLine(" Smile\n\tDental ")).toBe("Smile Dental");
  });

  it("reads typed addresses: commas, semicolons or spaces, any case, repeats dropped; bad ones are named", () => {
    expect(parseCopies(" A@x.com, b@y.in;c@z.co  <D@w.org>,a@x.com ", "Cc")).toEqual(["a@x.com", "b@y.in", "c@z.co", "d@w.org"]);
    expect(parseCopies("", "Bcc")).toEqual([]);
    expect(parseCopies(undefined, "Bcc")).toEqual([]);
    expect(() => parseCopies("ok@x.com, nope", "Bcc")).toThrow('Bcc: "nope" isn\'t a valid email address.');
  });

  it("sends copies, stores them on the message, counts every recipient and leaves out suppressed addresses", async () => {
    await as(owner, (tx) => saveEmailSettings(tx, subAccountId, { provider: "builtin_ses" }));
    const contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@example.com" }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope(), contactId));
    const usage = async () => (await t.admin.select().from(emailUsage).where(eq(emailUsage.subAccountId, subAccountId)))[0]?.sent ?? 0;
    const before = await usage();
    // gone@example.com hard-bounced above: it is left out; the Bcc repeat of a Cc address is dropped.
    const q = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Quote", body: "Attached.", cc: "Partner@Example.com, gone@example.com", bcc: "boss@example.com; partner@example.com" })))!;
    expect(q).toMatchObject({ cc: ["partner@example.com", "gone@example.com"], bcc: ["boss@example.com"] });
    expect(await run((tx) => deliverMessage(tx, q, { ses }))).toBe("sent");
    expect(sent.at(-1)).toMatchObject({ to: "ravi@example.com", cc: ["partner@example.com"], bcc: ["boss@example.com"] });
    const [row] = await t.admin.select().from(messages).where(eq(messages.id, q.messageId));
    expect(row).toMatchObject({ status: "sent", cc: ["partner@example.com", "gone@example.com"], bcc: ["boss@example.com"] });
    expect(await usage()).toBe(before + 3);

    // The thread shows them.
    const c = await as(owner, (tx) => getConversation(tx, subAccountId, conv));
    expect(c!.messages.find((m) => m.id === q.messageId)).toMatchObject({ cc: ["partner@example.com", "gone@example.com"], bcc: ["boss@example.com"] });

    // Plain emails carry none.
    const plain = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Hi", body: "Hello" })))!;
    expect(plain.cc).toBeUndefined();
    await run((tx) => deliverMessage(tx, plain, { ses }));
    expect(sent.at(-1)!.cc).toBeUndefined();
    expect(sent.at(-1)!.bcc).toBeUndefined();
  });

  it("refuses bad, too many, scheduled or self copies; other channels ignore them", async () => {
    const contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Meena", email: "meena@example.com", phone: "+919812345678" }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope(), contactId));
    const send = (d: Parameters<typeof queueMessage>[3]) => as(owner, (tx) => queueMessage(tx, scope(), conv, d));
    await expect(send({ channel: "email", body: "x", cc: "not-an-address" })).rejects.toThrow('Cc: "not-an-address" isn\'t a valid email address.');
    const eleven = Array.from({ length: 11 }, (_, i) => `p${i}@example.com`).join(", ");
    await expect(send({ channel: "email", body: "x", cc: eleven })).rejects.toThrow("Add up to 10 Cc and Bcc addresses in all.");
    await expect(send({ channel: "email", body: "x", bcc: "MEENA@example.com" })).rejects.toThrow("The contact already gets this email");
    await expect(send({ channel: "email", body: "x", cc: "a@example.com", sendAt: new Date(Date.now() + 3_600_000).toISOString() })).rejects.toThrow("can't be scheduled yet");
    await send({ channel: "note", body: "internal", cc: "a@example.com" });
    const [note] = await t.admin.select().from(messages).where(eq(messages.body, "internal"));
    expect(note!.cc).toBeNull();
  });
});

