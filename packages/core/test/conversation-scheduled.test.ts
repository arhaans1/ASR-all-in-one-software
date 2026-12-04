import { messages, subAccountMembers, usageEvents, whatsappTemplates, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  cancelScheduledMessage,
  connectEmailChannel,
  connectWhatsAppChannel,
  createAgency,
  createContact,
  createSubAccount,
  getConversation,
  handleWhatsAppWebhook,
  listChannels,
  listConversations,
  openConversation,
  parseSendAt,
  queueMessage,
  runScheduledMessages,
  setContactDnd,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });

const sent: MailMessage[] = [];
const smtp: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (sent.push(m), { messageId: `<${sent.length}@t>` }) });
const waCalls: Record<string, unknown>[] = [];
const fakeWa = (async (url: string, init?: RequestInit) => {
  if (url.includes("fields=display_phone_number")) return Response.json({ display_phone_number: "+91 90000 11111" });
  if (url.endsWith("/messages")) {
    waCalls.push(JSON.parse(String(init?.body ?? "{}")));
    return Response.json({ messages: [{ id: `wamid.out${waCalls.length}` }] });
  }
  return Response.json({ error: { message: "nope" } }, { status: 400 });
}) as unknown as typeof fetch;
const inMinutes = (n: number) => new Date(Date.now() + n * 60_000).toISOString();
/** Makes every scheduled message due now. */
const makeDue = () => t.admin.execute(sql`update messages set scheduled_for = now() - interval '1 second' where status = 'scheduled'`);
const status = async (id: string) => (await t.admin.select({ s: messages.status, e: messages.error }).from(messages).where(eq(messages.id, id)))[0]!;

let conv: string;
let contactId: string;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts", "conversations"] });
  await as(owner, (tx) => connectEmailChannel(tx, scope(), { address: "hi@clinic.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, smtp));
  await as(owner, (tx) => connectWhatsAppChannel(tx, scope(), { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "app_secret_123456" }, fakeWa));
  contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com", phone: "+919822233344" }))).id;
  conv = await as(owner, (tx) => openConversation(tx, { agencyId, subAccountId }, contactId));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("send later", () => {
  it("reads times in the account's time zone, or with an offset", () => {
    expect(parseSendAt("2099-01-15T10:00", "Asia/Kolkata")!.toISOString()).toBe("2099-01-15T04:30:00.000Z");
    expect(parseSendAt("2099-01-15T10:00:00+05:30")!.toISOString()).toBe("2099-01-15T04:30:00.000Z");
    expect(parseSendAt("2099-02-30T10:00", "Asia/Kolkata")).toBeNull();
    expect(parseSendAt("tomorrow")).toBeNull();
  });

  it("schedules an email, keeps it out of the inbox order, and sends it when due", async () => {
    const before = (await as(owner, (tx) => listConversations(tx, subAccountId, {}))).find((c) => c.id === conv)?.lastMessagePreview ?? null;
    expect(await as(staff, (tx) => queueMessage(tx, scope(staff), conv, { channel: "email", subject: "Reminder", body: "See you tomorrow", sendAt: inMinutes(30) }))).toBeNull();
    const [m] = (await as(staff, (tx) => getConversation(tx, subAccountId, conv)))!.messages.filter((x) => x.status === "scheduled");
    expect(m).toMatchObject({ subject: "Reminder", sentBy: staff });
    expect(m!.scheduledFor).toBeInstanceOf(Date);
    expect((await as(owner, (tx) => listConversations(tx, subAccountId, {}))).find((c) => c.id === conv)?.lastMessagePreview ?? null).toBe(before);

    expect(await runScheduledMessages(server, { deps: { transport: smtp } })).toMatchObject({ claimed: 0 });
    await makeDue();
    const usageBefore = (await t.admin.select().from(usageEvents).where(and(eq(usageEvents.agencyId, agencyId), eq(usageEvents.meter, "email")))).length;
    expect(await runScheduledMessages(server, { deps: { transport: smtp } })).toEqual({ claimed: 1, sent: 1, failed: 0 });
    expect(sent.at(-1)).toMatchObject({ to: "asha@example.com", subject: "Reminder" });
    expect((await status(m!.id)).s).toBe("sent");
    expect((await t.admin.select().from(usageEvents).where(and(eq(usageEvents.agencyId, agencyId), eq(usageEvents.meter, "email")))).length).toBe(usageBefore + 1);
    expect((await as(owner, (tx) => listConversations(tx, subAccountId, {}))).find((c) => c.id === conv)?.lastMessagePreview).toBe("Reminder: See you tomorrow");
    // Runs once only.
    expect(await runScheduledMessages(server, { deps: { transport: smtp } })).toMatchObject({ claimed: 0 });
  });

  it("refuses times in the past or too far ahead, notes and files", async () => {
    const q = (input: Parameters<typeof queueMessage>[3]) => as(owner, (tx) => queueMessage(tx, scope(), conv, input));
    await expect(q({ channel: "email", body: "x", sendAt: inMinutes(-5) })).rejects.toThrow("at least a minute");
    await expect(q({ channel: "email", body: "x", sendAt: inMinutes(91 * 24 * 60) })).rejects.toThrow("90 days");
    await expect(q({ channel: "email", body: "x", sendAt: "soon" })).rejects.toThrow("valid date");
    await expect(q({ channel: "note", body: "x", sendAt: inMinutes(10) })).rejects.toThrow("Notes are saved");
    await expect(q({ channel: "email", body: "x", sendAt: inMinutes(10), attachments: [{ path: `${subAccountId}/a/f.pdf`, name: "f.pdf", size: 10, type: "application/pdf" }] })).rejects.toThrow("files can't be scheduled");
    // The database refuses a scheduled message without a future time, or one saved as cancelled.
    const row = { agencyId, subAccountId, conversationId: conv, direction: "outbound", channel: "email", body: "x", sentBy: owner };
    await expect(as(owner, (tx) => tx.insert(messages).values({ ...row, status: "scheduled", scheduledFor: new Date(Date.now() - 60_000) }))).rejects.toThrow();
    await expect(as(owner, (tx) => tx.insert(messages).values({ ...row, status: "cancelled" }))).rejects.toThrow();
  });

  it("cancelling: the person who scheduled it or an admin; cancelled messages never go out", async () => {
    await as(staff, (tx) => queueMessage(tx, scope(staff), conv, { channel: "email", body: "Staff's", sendAt: inMinutes(20) }));
    await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", body: "Owner's", sendAt: inMinutes(20) }));
    const thread = (await as(owner, (tx) => getConversation(tx, subAccountId, conv)))!.messages;
    const staffMsg = thread.find((m) => m.body === "Staff's")!;
    const ownerMsg = thread.find((m) => m.body === "Owner's")!;
    await expect(as(staff, (tx) => cancelScheduledMessage(tx, ownerMsg.id))).rejects.toThrow("isn't yours");
    await as(staff, (tx) => cancelScheduledMessage(tx, staffMsg.id));
    await as(owner, (tx) => cancelScheduledMessage(tx, ownerMsg.id)); // admin, own anyway
    await expect(as(owner, (tx) => cancelScheduledMessage(tx, ownerMsg.id))).rejects.toThrow("already gone out, was cancelled");
    await makeDue();
    expect(await runScheduledMessages(server, { deps: { transport: smtp } })).toMatchObject({ claimed: 0 });
    expect((await status(staffMsg.id)).s).toBe("cancelled");

    // An admin can cancel someone else's.
    await as(staff, (tx) => queueMessage(tx, scope(staff), conv, { channel: "email", body: "Again", sendAt: inMinutes(20) }));
    const again = (await as(owner, (tx) => getConversation(tx, subAccountId, conv)))!.messages.find((m) => m.body === "Again")!;
    await as(owner, (tx) => cancelScheduledMessage(tx, again.id));
    expect((await status(again.id)).s).toBe("cancelled");
  });

  it("WhatsApp: free text only if the 24-hour window is still open then; templates any time; Do not disturb still applies", async () => {
    const [wa] = (await as(owner, (tx) => listChannels(tx, subAccountId))).filter((c) => c.kind === "whatsapp");
    const body = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: "919822233344", profile: { name: "Asha" } }], messages: [{ from: "919822233344", id: "wamid.in1", type: "text", text: { body: "Hi" } }] } }] }] });
    await server((tx) => handleWhatsAppWebhook(tx, wa!.id, body, `sha256=${createHmac("sha256", "app_secret_123456").update(body).digest("hex")}`));
    await expect(as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp", body: "Tomorrow?", sendAt: inMinutes(25 * 60) }))).rejects.toThrow("window will have closed");
    await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp", body: "In an hour", sendAt: inMinutes(60) }));

    const [tpl] = await t.admin.insert(whatsappTemplates).values({ agencyId, subAccountId, name: "reminder", language: "en", body: "Hi {{1}}, see you soon.", status: "approved" }).returning();
    await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp", template: { id: tpl!.id, params: ["Asha"] }, sendAt: inMinutes(3 * 24 * 60) }));
    await makeDue();
    expect(await runScheduledMessages(server, { deps: { fetch: fakeWa } })).toEqual({ claimed: 2, sent: 2, failed: 0 });
    expect(waCalls.map((c) => c.type).sort()).toEqual(["template", "text"]);
    expect(waCalls.find((c) => c.type === "template")).toMatchObject({ to: "919822233344", template: { name: "reminder", components: [{ type: "body", parameters: [{ text: "Asha" }] }] } });

    // The window closed in the meantime: marked failed with the reason.
    await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp", body: "Late", sendAt: inMinutes(60) }));
    await t.admin.execute(sql`update conversations set last_inbound_whatsapp_at = now() - interval '25 hours' where id = ${conv}`);
    await makeDue();
    expect(await runScheduledMessages(server, { deps: { fetch: fakeWa } })).toEqual({ claimed: 1, sent: 0, failed: 1 });
    const late = (await as(owner, (tx) => getConversation(tx, subAccountId, conv)))!.messages.find((m) => m.body === "Late")!;
    expect(late).toMatchObject({ status: "failed", error: expect.stringContaining("24-hour WhatsApp window had closed") });

    // Do not disturb turned on after scheduling: not sent.
    await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", body: "Quiet please", sendAt: inMinutes(10) }));
    await as(owner, (tx) => setContactDnd(tx, scope(), contactId, ["email"]));
    await makeDue();
    const n = sent.length;
    expect(await runScheduledMessages(server, { deps: { transport: smtp } })).toEqual({ claimed: 1, sent: 0, failed: 1 });
    expect(sent.length).toBe(n);
  });
});
