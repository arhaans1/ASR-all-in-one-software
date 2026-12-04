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
  parseSentEmail,
  pickSentFolder,
  runInboxSync,
  saveWorkflow,
  setWorkflowStatus,
  stripQuotedReply,
  type ImapFetcher,
} from "../src";
import { conversations } from "@asr/db";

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
    expect(parsed).toEqual({ from: "asha@example.com", name: "Asha Rao", subject: "Re: Your visit", text: "Can we move it?", messageId: "<a1@mail.test>", automated: false, files: [], refs: [] });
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
    expect(await runInboxSync(run, { fetcher, lookup: publicLookup })).toEqual({ mailboxes: 1, imported: 1, sent: 0, skipped: 3, failed: 0 });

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

describe("emails sent from the mailbox itself (Sent folder)", () => {
  const sentMail = (o: { to: string; cc?: string; subject?: string; body: string; id: string; replyTo?: string; refs?: string; extra?: string[] }) =>
    Buffer.from(
      [
        "From: Smile Dental <hello@smile.in>",
        `To: ${o.to}`,
        ...(o.cc ? [`Cc: ${o.cc}`] : []),
        `Subject: ${o.subject ?? "Re: Your visit"}`,
        `Message-ID: <${o.id}>`,
        ...(o.replyTo ? [`In-Reply-To: ${o.replyTo}`] : []),
        ...(o.refs ? [`References: ${o.refs}`] : []),
        "Date: Thu, 03 Dec 2026 10:00:00 +0530",
        ...(o.extra ?? ["Content-Type: text/plain; charset=utf-8", "", o.body]),
      ].join("\r\n"),
    );

  // A fake mailbox whose Sent folder is "[Gmail]/Sent Mail" (UID validity 3).
  let sentBox: Buffer[] = [];
  const sentFetcher: ImapFetcher = async (_s, _password, state, limit) => {
    const inboxPart = { uidValidity: state.uidValidity ?? "7", lastUid: state.lastUid ?? 0, messages: [] as Buffer[] };
    if (!state.sent) return inboxPart;
    const path = "[Gmail]/Sent Mail";
    if (state.sent.path !== path || state.sent.uidValidity !== "3" || state.sent.lastUid === null) return { ...inboxPart, sent: { path, uidValidity: "3", lastUid: sentBox.length, messages: [] } };
    const fresh = sentBox.slice(state.sent.lastUid, state.sent.lastUid + limit);
    return { ...inboxPart, sent: { path, uidValidity: "3", lastUid: state.sent.lastUid + fresh.length, messages: fresh } };
  };
  const due = () => t.admin.execute(`update messaging_channels set settings = settings || '{"lastSyncAt": "2026-01-01T00:00:00Z"}' where kind = 'imap'` as never);

  it("finds the Sent folder by its flag or a usual name, and reads recipients and threading headers", async () => {
    expect(pickSentFolder([{ path: "INBOX" }, { path: "Gesendet", specialUse: "\\Sent" }, { path: "Sent" }])).toBe("Gesendet");
    expect(pickSentFolder([{ path: "INBOX" }, { path: "Archive", flags: new Set(["\\Sent"]) }])).toBe("Archive");
    expect(pickSentFolder([{ path: "INBOX" }, { path: "[Gmail]/Sent Mail" }])).toBe("[Gmail]/Sent Mail");
    expect(pickSentFolder([{ path: "INBOX" }, { path: "sent items" }])).toBe("sent items");
    expect(pickSentFolder([{ path: "INBOX" }, { path: "Drafts" }])).toBeNull();

    const parsed = await parseSentEmail(sentMail({ to: '"Asha" <Asha@Example.com>, bala@example.com', cc: "neha@example.com", body: "Sure, 6pm.\r\n\r\nOn Wed, Asha wrote:\r\n> 6pm?", id: "s0@smile.in", replyTo: "<r1@mail.test>", refs: "<x@mail.test> <r1@mail.test>" }));
    expect(parsed).toEqual({ recipients: ["asha@example.com", "bala@example.com", "neha@example.com"], subject: "Re: Your visit", text: "Sure, 6pm.", messageId: "<s0@smile.in>", refs: ["<r1@mail.test>", "<x@mail.test>"], files: [] });
    expect(await parseSentEmail(Buffer.from("From: hello@smile.in\r\nSubject: Draft\r\n\r\nNo recipients"))).toBeNull();
  });

  it("adds replies sent from Gmail / Outlook to the contact's thread once, skipping the app's own emails", async () => {
    const [ch] = await t.admin.select().from(messagingChannels).where(eq(messagingChannels.kind, "imap"));
    const [asha] = await t.admin.select().from(contacts).where(eq(contacts.firstName, "Asha"));
    const [ashaConv] = await t.admin.select().from(conversations).where(eq(conversations.contactId, asha!.id));
    // An email the app itself sent through this mailbox's SMTP (the provider id is the Message-ID it set).
    await t.admin.insert(messages).values({ agencyId, subAccountId, conversationId: ashaConv!.id, direction: "outbound", channel: "email", subject: "Reminder", body: "See you at 6", status: "sent", providerMessageId: "<app1@smile.in>" });

    // First run finds the Sent folder and starts from now (older sent mail isn't imported).
    sentBox = [sentMail({ to: "asha@example.com", body: "Old sent email", id: "old@smile.in" })];
    await due();
    expect(await runInboxSync(run, { fetcher: sentFetcher, lookup: publicLookup })).toMatchObject({ mailboxes: 1, sent: 0, failed: 0 });
    const [after] = await t.admin.select().from(messagingChannels).where(eq(messagingChannels.kind, "imap"));
    expect(after!.settings).toMatchObject({ sentPath: "[Gmail]/Sent Mail", sentUidValidity: "3", sentLastUid: 1 });
    expect(after!.lastError).toBeNull();

    const uploads: string[] = [];
    const upload = async (path: string) => void uploads.push(path);
    sentBox.push(
      // A reply to Asha's email, with the quoted history.
      sentMail({ to: '"Asha" <asha@example.com>', body: "6pm works, see you!\r\n\r\nOn Wed, Asha wrote:\r\n> Can we move it to 6pm?", id: "s1@smile.in", replyTo: `<r1@mail.test>`, refs: "<r1@mail.test>" }),
      // The copy of the app's own email: already in the thread.
      sentMail({ to: "asha@example.com", subject: "Reminder", body: "See you at 6", id: "app1@smile.in" }),
      // Not a contact.
      sentMail({ to: "friend@gmail.com", subject: "Lunch?", body: "Free on Friday?", id: "s2@smile.in" }),
      // To Bala with Asha in Cc, replying in Asha's thread: it goes to Asha's thread.
      sentMail({ to: "bala@example.com", cc: "asha@example.com", body: "Looping in Bala.", id: "s3@smile.in", refs: "<r1@mail.test>" }),
      // To Bala with a file.
      sentMail({
        to: "bala@example.com",
        subject: "Your plan",
        body: "",
        id: "s4@smile.in",
        extra: [
          'Content-Type: multipart/mixed; boundary="b"',
          "",
          "--b",
          "Content-Type: text/plain; charset=utf-8",
          "",
          "Plan attached.",
          "--b",
          'Content-Type: application/pdf; name="plan.pdf"',
          'Content-Disposition: attachment; filename="plan.pdf"',
          "Content-Transfer-Encoding: base64",
          "",
          "JVBERi0xLjQK",
          "--b--",
        ],
      }),
    );
    await due();
    expect(await runInboxSync(run, { fetcher: sentFetcher, lookup: publicLookup, upload })).toMatchObject({ mailboxes: 1, sent: 3, skipped: 2, failed: 0 });

    const thread = (await as(owner, (tx) => getConversation(tx, subAccountId, ashaConv!.id)))!.messages;
    const fromMailbox = thread.filter((m) => m.origin === "mailbox").map((m) => ({ d: m.direction, s: m.status, b: m.body, by: m.sentByName }));
    expect(fromMailbox).toEqual([
      { d: "outbound", s: "sent", b: "6pm works, see you!", by: null },
      { d: "outbound", s: "sent", b: "Looping in Bala.", by: null },
    ]);
    expect(thread.filter((m) => m.body === "See you at 6")).toHaveLength(1); // the app's own email isn't doubled
    const [bala] = await t.admin.select().from(contacts).where(eq(contacts.email, "bala@example.com"));
    const [balaConv] = await t.admin.select().from(conversations).where(eq(conversations.contactId, bala!.id));
    const balaMsgs = (await as(owner, (tx) => getConversation(tx, subAccountId, balaConv!.id)))!.messages.filter((m) => m.origin === "mailbox");
    expect(balaMsgs).toHaveLength(1);
    expect(balaMsgs[0]).toMatchObject({ subject: "Your plan", body: "Plan attached.", attachments: [expect.objectContaining({ name: "plan.pdf", type: "application/pdf" })] });
    expect(uploads).toHaveLength(1);
    expect(await t.admin.select().from(contacts).where(eq(contacts.email, "friend@gmail.com"))).toEqual([]);
    // Sent mail doesn't mark a thread unread.
    expect((await t.admin.select().from(conversations).where(eq(conversations.id, ashaConv!.id)))[0]).toMatchObject({ lastMessagePreview: "Re: Your visit: Looping in Bala." });

    // Seeing the same emails again adds nothing.
    await t.admin.execute(`update messaging_channels set settings = settings || '{"lastSyncAt": "2026-01-01T00:00:00Z", "sentLastUid": 1}' where kind = 'imap'` as never);
    expect(await runInboxSync(run, { fetcher: sentFetcher, lookup: publicLookup, upload })).toMatchObject({ sent: 0, skipped: 5 });
    expect(uploads).toHaveLength(1);
    expect(ch).toBeTruthy();
  });
});
