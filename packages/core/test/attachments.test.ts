import { messages, messagingChannels, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  checkUpload,
  connectEmailChannel,
  connectImapChannel,
  createAgency,
  createContact,
  createSubAccount,
  createWhatsAppQrChannel,
  deliverMessage,
  getConversation,
  newAttachmentPath,
  openConversation,
  queueMessage,
  runInboxSync,
  safeFileName,
  sendWhatsAppMedia,
  sesApi,
  type ImapFetcher,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("attachments", () => {
  const scope = () => ({ agencyId, subAccountId, userId: owner });
  const pdf = () => ({ path: newAttachmentPath(subAccountId, "Price list (2026).pdf"), name: "Price list (2026).pdf", size: 1234, type: "application/pdf" });

  it("checks uploads and names files safely", () => {
    expect(safeFileName("../../etc/passwd")).toBe("etcpasswd");
    expect(safeFileName("Price list (2026).pdf")).toBe("Price-list-2026.pdf");
    expect(newAttachmentPath(subAccountId, "a b.pdf")).toMatch(new RegExp(`^${subAccountId}/[0-9a-f-]{36}/a-b\\.pdf$`));
    expect(() => checkUpload({ name: "x.html", size: 10, type: "text/html" })).toThrow("can't be attached");
    expect(() => checkUpload({ name: "big.pdf", size: 11 * 1024 * 1024, type: "application/pdf" })).toThrow("10 MB");
    expect(() => checkUpload({ name: "ok.pdf", size: 10, type: "application/pdf" })).not.toThrow();
  });

  it("sends files by email (SMTP) and keeps them on the message; refuses other accounts' files", async () => {
    await as(owner, (tx) => connectEmailChannel(tx, scope(), { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
    const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com", phone: "+919800000001" }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope(), c));
    const foreign = { ...pdf(), path: newAttachmentPath(otherSub, "x.pdf") };
    await expect(as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", body: "Hi", attachments: [foreign] }))).rejects.toThrow("doesn't belong");
    await expect(as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", body: "Hi", attachments: [{ ...pdf(), type: "text/html" }] }))).rejects.toThrow();

    const file = pdf();
    const q = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Prices", body: "", attachments: [file] })))!;
    // Without the bytes the send fails clearly (nothing half-sent).
    expect(await run((tx) => deliverMessage(tx, q, { transport }))).toBe("failed");
    q.files = [{ filename: file.name, contentType: file.type, content: Buffer.from("%PDF-1.4 test") }];
    expect(await run((tx) => deliverMessage(tx, q, { transport }))).toBe("sent");
    expect(mails.at(-1)!.attachments).toEqual([{ filename: "Price list (2026).pdf", contentType: "application/pdf", content: Buffer.from("%PDF-1.4 test") }]);
    const thread = (await as(owner, (tx) => getConversation(tx, subAccountId, conv)))!;
    expect(thread.messages.at(-1)).toMatchObject({ subject: "Prices", status: "sent", attachments: [file] });

    // The database refuses a message pointing at another account's folder.
    await expect(
      as(owner, (tx) => tx.insert(messages).values({ agencyId, subAccountId, conversationId: conv, direction: "note", channel: "note", body: "x", status: "sent", sentBy: owner, attachments: [foreign] })),
    ).rejects.toThrow();
  });

  it("built-in email sends files as a raw MIME message; WhatsApp API sends documents and images by link", async () => {
    const calls: Request[] = [];
    const f = (async (req: Request) => (calls.push(req), Response.json({ MessageId: "raw-1" }))) as unknown as typeof fetch;
    const api = sesApi({ accessKeyId: "A", secretAccessKey: "s", region: "ap-south-1", configurationSet: "cs" }, f);
    await api.send({ from: '"Smile" <hi@smile.in>', to: "a@b.com", subject: "Prices", text: "See attached", attachments: [{ filename: "prices.pdf", contentType: "application/pdf", content: Buffer.from("%PDF") }], tags: { kind: "x" }, configurationSet: "cs" });
    const body = (await calls[0]!.json()) as { Content: { Raw: { Data: string } }; ConfigurationSetName: string };
    const raw = Buffer.from(body.Content.Raw.Data, "base64").toString();
    expect(body.ConfigurationSetName).toBe("cs");
    expect(raw).toContain("Subject: Prices");
    expect(raw).toMatch(/filename="?prices\.pdf/);
    expect(raw).toContain("Content-Type: application/pdf");

    const wa: { body: Record<string, unknown> }[] = [];
    const wf = (async (_u: string, init?: RequestInit) => (wa.push({ body: JSON.parse(String(init?.body)) }), Response.json({ messages: [{ id: `wamid.${wa.length}` }] }))) as unknown as typeof fetch;
    await sendWhatsAppMedia("123", "tok", "+91 98000 00001", { url: "https://x/doc.pdf?sig", filename: "doc.pdf", contentType: "application/pdf" }, "Here you go", wf);
    await sendWhatsAppMedia("123", "tok", "+919800000001", { url: "https://x/a.jpg?sig", filename: "a.jpg", contentType: "image/jpeg" }, "", wf);
    expect(wa[0]!.body).toMatchObject({ to: "919800000001", type: "document", document: { link: "https://x/doc.pdf?sig", filename: "doc.pdf", caption: "Here you go" } });
    expect(wa[1]!.body).toMatchObject({ type: "image", image: { link: "https://x/a.jpg?sig" } });
  });

  it("WhatsApp (QR) sends files through the worker by signed link, the text as the caption", async () => {
    const qrId = await as(owner, (tx) => createWhatsAppQrChannel(tx, scope()));
    await run((tx) => tx.execute(sql`select app.wa_qr_set_state(${qrId}::uuid, 'connected', '+919000000009', null)`));
    const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Ravi", phone: "+919800000077" }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope(), c));
    const calls: { url: string; body: Record<string, unknown> }[] = [];
    let reply: Response = Response.json({ id: "3EB0FILES" });
    const f = (async (url: string, init?: RequestInit) => (calls.push({ url, body: JSON.parse(String(init?.body)) }), reply.clone())) as unknown as typeof fetch;
    Object.assign(process.env, { WHATSAPP_WORKER_URL: "http://worker.test", WHATSAPP_WORKER_SECRET: "s".repeat(32) });
    try {
      const file = pdf();
      const q = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp_qr", body: "Here's the price list", attachments: [file] })))!;
      // Without the signed links it fails clearly, before calling the worker.
      expect(await run((tx) => deliverMessage(tx, q, { fetch: f }))).toBe("failed");
      expect(calls).toHaveLength(0);
      q.media = [{ url: "https://storage.test/sign/a.pdf?token=x", filename: file.name, contentType: file.type }];
      expect(await run((tx) => deliverMessage(tx, q, { fetch: f }))).toBe("sent");
      expect(calls).toEqual([{ url: `http://worker.test/sessions/${qrId}/send-files`, body: { to: "+919800000077", text: "Here's the price list", files: q.media } }]);
      const thread = (await as(owner, (tx) => getConversation(tx, subAccountId, conv)))!;
      expect(thread.messages.at(-1)).toMatchObject({ channel: "whatsapp_qr", status: "sent", attachments: [file] });

      // A worker from before file sending answers 404: the message says to update it.
      reply = Response.json({ error: "Not found" }, { status: 404 });
      const q2 = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp_qr", body: "", attachments: [file] })))!;
      q2.media = q.media;
      expect(await run((tx) => deliverMessage(tx, q2, { fetch: f }))).toBe("failed");
      expect((await as(owner, (tx) => getConversation(tx, subAccountId, conv)))!.messages.at(-1)!.error).toContain("needs an update");
    } finally {
      delete process.env.WHATSAPP_WORKER_URL;
      delete process.env.WHATSAPP_WORKER_SECRET;
    }
  });

  it("incoming email: saves allowed files when the server can store them, lists the rest by name", async () => {
    const mime = (id: string) =>
      Buffer.from(
        [
          "From: asha@example.com",
          "To: hello@smile.in",
          "Subject: Docs",
          `Message-ID: <${id}@t>`,
          "MIME-Version: 1.0",
          'Content-Type: multipart/mixed; boundary="b"',
          "",
          "--b",
          "Content-Type: text/plain",
          "",
          "Here are my reports.",
          "--b",
          'Content-Type: application/pdf; name="report.pdf"',
          'Content-Disposition: attachment; filename="report.pdf"',
          "Content-Transfer-Encoding: base64",
          "",
          Buffer.from("%PDF-1.4 report").toString("base64"),
          "--b",
          'Content-Type: application/x-msdownload; name="setup.exe"',
          'Content-Disposition: attachment; filename="setup.exe"',
          "Content-Transfer-Encoding: base64",
          "",
          Buffer.from("MZ").toString("base64"),
          "--b--",
          "",
        ].join("\r\n"),
      );
    let inbox: Buffer[] = [];
    const fetcher: ImapFetcher = async (_s, _p, state) => (state.lastUid === null ? { uidValidity: "1", lastUid: inbox.length, messages: [] } : { uidValidity: "1", lastUid: inbox.length, messages: inbox.slice(state.lastUid) });
    await as(owner, (tx) => connectImapChannel(tx, scope(), { address: "hello@smile.in", host: "imap.smile.in", port: 993, user: "u", password: "p" }, { fetcher, lookup: async () => ["93.184.216.34"] }));
    inbox = [mime("m1")];
    const uploaded: { path: string; size: number; type: string }[] = [];
    const upload = async (path: string, content: Buffer, type: string) => void uploaded.push({ path, size: content.length, type });
    await t.admin.update(messagingChannels).set({ settings: { host: "imap.smile.in", port: 993, user: "u", uidValidity: "1", lastUid: 0, lastSyncAt: "2026-01-01T00:00:00Z" } }).where(eq(messagingChannels.kind, "imap"));
    expect(await runInboxSync(run, { fetcher, lookup: async () => ["93.184.216.34"], upload })).toMatchObject({ imported: 1 });
    expect(uploaded).toEqual([{ path: expect.stringMatching(new RegExp(`^${subAccountId}/[0-9a-f-]{36}/report\\.pdf$`)), size: 15, type: "application/pdf" }]);
    const [msg] = await t.admin.select().from(messages).where(eq(messages.direction, "inbound"));
    expect(msg).toMatchObject({ body: "Here are my reports.\n\n📎 setup.exe (1 KB) — open it in your mailbox", attachments: [{ path: uploaded[0]!.path, name: "report.pdf", size: 15, type: "application/pdf" }] });
  });
});
