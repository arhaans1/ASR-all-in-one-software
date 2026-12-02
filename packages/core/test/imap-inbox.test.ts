import { contacts, messages, messagingChannels, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectImapChannel,
  createAgency,
  createContact,
  createSubAccount,
  createWorkflow,
  getConversation,
  listConversations,
  parseInboundEmail,
  runInboxSync,
  saveWorkflow,
  setWorkflowStatus,
  stripQuotedReply,
  type ImapFetcher,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const publicLookup = async () => ["93.184.216.34"];

const mail = (o: { from: string; subject?: string; body: string; id: string; headers?: string }) =>
  Buffer.from(
    [`From: ${o.from}`, "To: hello@smile.in", `Subject: ${o.subject ?? "Re: Your visit"}`, `Message-ID: <${o.id}@mail.test>`, "Date: Wed, 02 Dec 2026 10:00:00 +0530", "Content-Type: text/plain; charset=utf-8", ...(o.headers ? [o.headers] : []), "", o.body].join("\r\n"),
  );

// A fake mailbox: UID validity 7, new messages appended over time.
let inbox: Buffer[] = [];
let validity = "7";
const passwords: string[] = [];
const fetcher: ImapFetcher = async (_s, password, state, limit) => {
  passwords.push(password);
  if (password !== "app-pass") throw Object.assign(new Error("Command failed"), { responseText: "Invalid credentials (Failure)" });
  const top = inbox.length;
  if (state.uidValidity !== validity || state.lastUid === null) return { uidValidity: validity, lastUid: top, messages: [] };
  const fresh = inbox.slice(state.lastUid, state.lastUid + limit);
  return { uidValidity: validity, lastUid: state.lastUid + fresh.length, messages: fresh };
};

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("parsing replies", () => {
  it("keeps the new text and drops quoted history", async () => {
    expect(stripQuotedReply("Yes, 5pm works.\n\nOn Wed, 2 Dec 2026 at 10:00, Smile Dental <hello@smile.in> wrote:\n> See you at 5pm?")).toBe("Yes, 5pm works.");
    expect(stripQuotedReply("Thanks!\n\n-----Original Message-----\nFrom: x")).toBe("Thanks!");
    expect(stripQuotedReply("Ok\nOn Wed, 2 Dec 2026, Smile Dental\n<hello@smile.in> wrote:\n> hi")).toBe("Ok");
    expect(stripQuotedReply("> only quoted")).toBe("> only quoted"); // nothing else: keep it
    const parsed = await parseInboundEmail(mail({ from: '"Asha Rao" <Asha@Example.com>', body: "Can we move it?\r\n\r\nOn Tue, Smile wrote:\r\n> old", id: "a1" }));
    expect(parsed).toEqual({ from: "asha@example.com", name: "Asha Rao", subject: "Re: Your visit", text: "Can we move it?", messageId: "<a1@mail.test>", automated: false, files: [] });
    expect((await parseInboundEmail(mail({ from: "x@example.com", body: "Out of office", id: "a2", headers: "Auto-Submitted: auto-replied" })))!.automated).toBe(true);
    expect((await parseInboundEmail(mail({ from: "news@shop.com", body: "Sale", id: "a3", headers: "List-Id: <news.shop.com>" })))!.automated).toBe(true);
    expect((await parseInboundEmail(mail({ from: "MAILER-DAEMON@mx.test", body: "Undelivered", id: "a4" })))!.automated).toBe(true);
  });
});

describe("incoming email (IMAP)", () => {
  const scope = () => ({ agencyId, subAccountId, userId: owner });

  it("connects only public servers with a working login, then imports new replies from contacts once", async () => {
    const input = { address: "hello@smile.in", host: "imap.smile.in", port: 993, user: "hello@smile.in", password: "app-pass" };
    await expect(as(owner, (tx) => connectImapChannel(tx, scope(), input, { fetcher, lookup: async () => ["10.0.0.4"] }))).rejects.toThrow("isn't public");
    await expect(as(owner, (tx) => connectImapChannel(tx, scope(), { ...input, port: 25 }, { fetcher, lookup: publicLookup }))).rejects.toThrow("993");
    await expect(as(owner, (tx) => connectImapChannel(tx, scope(), { ...input, password: "wrong" }, { fetcher, lookup: publicLookup }))).rejects.toThrow("Invalid credentials");

    inbox = [mail({ from: "asha@example.com", body: "Old email before connecting", id: "old" })];
    await as(owner, (tx) => connectImapChannel(tx, scope(), input, { fetcher, lookup: publicLookup }));
    const [ch] = await t.admin.select().from(messagingChannels).where(eq(messagingChannels.kind, "imap"));
    expect(ch).toMatchObject({ address: "hello@smile.in", settings: expect.objectContaining({ host: "imap.smile.in", uidValidity: "7", lastUid: 1, createContacts: false }) });
    expect(ch!.encryptedSecret).not.toContain("app-pass");

    const asha = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "Asha@example.com" }))).id;
    inbox.push(
      mail({ from: '"Asha" <asha@example.com>', body: "Can we move it to 6pm?\r\n\r\nOn Tue, Smile wrote:\r\n> See you", id: "r1" }),
      mail({ from: "stranger@example.com", body: "Who is this?", id: "r2" }),
      mail({ from: "asha@example.com", body: "Away", id: "r3", headers: "Auto-Submitted: auto-replied" }),
      mail({ from: "hello@smile.in", body: "Our own copy", id: "r4" }),
    );
    // Not due yet (connected just now).
    expect(await runInboxSync(run, { fetcher, lookup: publicLookup })).toMatchObject({ mailboxes: 0 });
    await t.admin.execute(`update messaging_channels set settings = settings || '{"lastSyncAt": "2026-01-01T00:00:00Z"}' where kind = 'imap'` as never);
    expect(await runInboxSync(run, { fetcher, lookup: publicLookup })).toEqual({ mailboxes: 1, imported: 1, skipped: 3, failed: 0 });

    const [row] = await as(owner, (tx) => listConversations(tx, subAccountId, { status: "unread" }));
    expect(row).toMatchObject({ contactId: asha, unreadCount: 1, lastMessagePreview: "Re: Your visit: Can we move it to 6pm?" });
    const conv = (await as(owner, (tx) => getConversation(tx, subAccountId, row!.id)))!;
    expect(conv.messages.map((m) => ({ d: m.direction, ch: m.channel, s: m.subject, b: m.body }))).toEqual([{ d: "inbound", ch: "email", s: "Re: Your visit", b: "Can we move it to 6pm?" }]);
    expect(await t.admin.select().from(contacts).where(eq(contacts.email, "stranger@example.com"))).toEqual([]); // not a contact: skipped

    // Running again (or the same email seen again) adds nothing.
    await t.admin.execute(`update messaging_channels set settings = settings || '{"lastSyncAt": "2026-01-01T00:00:00Z", "lastUid": 1}' where kind = 'imap'` as never);
    expect(await runInboxSync(run, { fetcher, lookup: publicLookup })).toMatchObject({ imported: 0 });
    expect(await t.admin.select().from(messages).where(eq(messages.direction, "inbound"))).toHaveLength(1);
  });

  it("creates contacts when allowed, stops 'replied' goals, and records sync problems", async () => {
    // A workflow with a "they reply" goal is stopped by an email reply.
    const bala = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Bala", email: "bala@example.com", tags: ["nurture"] }))).id;
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Nurture"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Nurture", trigger: { type: "tag_added", tag: "nurture" }, exitOn: [{ type: "replied" }], steps: [{ id: "w", type: "wait", amount: 2, unit: "days" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await t.admin.execute(`select app.enroll_contact('${subAccountId}', '${bala}', 'tag_added', null, 'nurture')` as never);

    await as(owner, (tx) =>
      connectImapChannel(tx, scope(), { address: "hello@smile.in", host: "imap.smile.in", port: 993, user: "hello@smile.in", password: "app-pass", createContacts: true }, { fetcher, lookup: publicLookup }),
    );
    inbox.push(mail({ from: '"Neha Gupta" <neha@example.com>', body: "Do you do braces?", id: "n1", subject: "Question" }), mail({ from: "bala@example.com", body: "Yes please call me", id: "b1" }));
    await t.admin.execute(`update messaging_channels set settings = settings || '{"lastSyncAt": "2026-01-01T00:00:00Z"}' where kind = 'imap'` as never);
    expect(await runInboxSync(run, { fetcher, lookup: publicLookup })).toMatchObject({ imported: 2 });
    expect((await t.admin.select().from(contacts).where(eq(contacts.email, "neha@example.com")))[0]).toMatchObject({ firstName: "Neha", lastName: "Gupta", source: "Email" });
    const enr = await t.admin.execute<{ status: string }>(`select status from workflow_enrollments where contact_id = '${bala}'` as never);
    expect(enr[0]!.status).toBe("completed");

    // A changed password shows on the Channels page.
    await t.admin.execute(`update messaging_channels set settings = settings || '{"lastSyncAt": "2026-01-01T00:00:00Z"}', encrypted_secret = (select encrypted_secret from messaging_channels where kind = 'imap') where kind = 'imap'` as never);
    const wrong: ImapFetcher = async () => {
      throw Object.assign(new Error("Command failed"), { responseText: "Invalid credentials (Failure)" });
    };
    expect(await runInboxSync(run, { fetcher: wrong, lookup: publicLookup })).toMatchObject({ failed: 1 });
    const [ch] = await t.admin.select().from(messagingChannels).where(eq(messagingChannels.kind, "imap"));
    expect(ch!.lastError).toBe("Couldn't read the mailbox: Invalid credentials (Failure)");
    expect(ch!.settings).toMatchObject({ uidValidity: "7" });
    expect(passwords.every((p) => p === "app-pass" || p === "wrong")).toBe(true);
  });
});
