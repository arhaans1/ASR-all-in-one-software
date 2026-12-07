import { contacts, conversations, messages, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  chatAwayState,
  chatEmbedCode,
  chatMessages,
  chatScript,
  chatToken,
  createAgency,
  createSubAccount,
  getChatWidget,
  publicChatWidget,
  queueMessage,
  readChatToken,
  saveChatWidget,
  sendChatMessage,
  startChat,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let channelId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const visitor = <T>(fn: (tx: UserTx) => Promise<T>) => withAnon(t.admin, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Yoga Studio" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("website chat widget", () => {
  it("is set up by the team; visitors see its look only while it's on", async () => {
    expect(await visitor((tx) => publicChatWidget(tx, "00000000-0000-0000-0000-000000000000"))).toBeNull();
    channelId = await as((tx) => saveChatWidget(tx, scope(), { title: "Talk to us", greeting: "Hi! How can we help?", color: "#16a34a", askPhone: true }));
    expect(await as((tx) => getChatWidget(tx, subAccountId))).toEqual({ id: channelId, settings: expect.objectContaining({ enabled: true, title: "Talk to us", greeting: "Hi! How can we help?", color: "#16a34a", askPhone: true, position: "right", awayMessage: "" }) });
    expect(await visitor((tx) => publicChatWidget(tx, channelId))).toEqual({
      title: "Talk to us",
      greeting: "Hi! How can we help?",
      color: "#16a34a",
      askPhone: true,
      business: "Yoga Studio",
      position: "right",
      hoursText: null,
      away: false,
      backAt: null,
      awayMessage: null,
    });
    await expect(as((tx) => saveChatWidget(tx, scope(), { color: "green" }))).rejects.toThrow("colour");
    expect(chatEmbedCode("https://crm.example.com", channelId)).toBe(`<script src="https://crm.example.com/chat.js" data-chat="${channelId}" async></script>`);
    expect(chatScript("https://crm.example.com")).toContain('"https://crm.example.com"');
  });

  it("office hours: says when the team is away and when they're back, in the account's time zone (docs/CONVERSATIONS.md \"Office hours\")", async () => {
    const hours = { on: true, days: ["mon", "tue", "wed", "thu", "fri", "sat"], from: "10:00", to: "19:00" };
    const ist = (iso: string) => new Date(`${iso}+05:30`);
    // Monday 3 pm in India: open.
    expect(chatAwayState(hours, "Asia/Kolkata", "", ist("2026-12-07T15:00:00"))).toEqual({ hoursText: "Mon–Sat, 10:00 am – 7:00 pm (IST)", away: false, backAt: null, awayMessage: null });
    // Monday 8 pm: away until tomorrow.
    expect(chatAwayState(hours, "Asia/Kolkata", "", ist("2026-12-07T20:00:00"))).toMatchObject({ away: true, backAt: "tomorrow at 10:00 am", awayMessage: "We're away right now. Leave a message and we'll reply when we're back, tomorrow at 10:00 am." });
    // Monday 7 am: back today. Saturday night: back Monday. The account's own message wins.
    expect(chatAwayState(hours, "Asia/Kolkata", "", ist("2026-12-07T07:00:00")).backAt).toBe("today at 10:00 am");
    expect(chatAwayState(hours, "Asia/Kolkata", "  Closed. Call +91 90000 11111 for emergencies. ", ist("2026-12-12T21:00:00"))).toMatchObject({ backAt: "Mon at 10:00 am", awayMessage: "Closed. Call +91 90000 11111 for emergencies." });
    // Off, broken or unknown zone: never away / falls back to India.
    expect(chatAwayState({ ...hours, on: false }, "Asia/Kolkata", "", ist("2026-12-07T23:00:00")).away).toBe(false);
    expect(chatAwayState({ on: true, days: "mon" }, "Asia/Kolkata", "", ist("2026-12-07T23:00:00")).away).toBe(false);
    expect(chatAwayState(hours, "Mars/Olympus", "", ist("2026-12-07T20:00:00")).away).toBe(true);

    await expect(as((tx) => saveChatWidget(tx, scope(), { hours: { on: true, days: [], from: "10:00", to: "19:00" } }))).rejects.toThrow("Pick the days");
    await expect(as((tx) => saveChatWidget(tx, scope(), { hours: { on: true, days: ["mon"], from: "19:00", to: "10:00" } }))).rejects.toThrow("end after they start");
    // Saved and read back by signed-out visitors (open every day 00:00–00:01 here, so they're away almost always).
    await as((tx) => saveChatWidget(tx, scope(), { title: "Talk to us", greeting: "Hi! How can we help?", color: "#16a34a", askPhone: true, position: "left", awayMessage: "Back soon!", hours: { on: true, days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], from: "00:00", to: "00:01" } }));
    const w = await visitor((tx) => publicChatWidget(tx, channelId, ist("2026-12-07T12:00:00")));
    expect(w).toMatchObject({ position: "left", away: true, backAt: "tomorrow at 12:00 am", awayMessage: "Back soon!", hoursText: "Every day, 12:00 am – 12:01 am (IST)" });
    expect((await as((tx) => getChatWidget(tx, subAccountId)))!.settings.hours).toEqual({ on: true, days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], from: "00:00", to: "00:01" });
    await as((tx) => saveChatWidget(tx, scope(), { title: "Talk to us", greeting: "Hi! How can we help?", color: "#16a34a", askPhone: true }));
    expect(await visitor((tx) => publicChatWidget(tx, channelId))).toMatchObject({ position: "right", away: false });
  });

  it("a visitor starts a chat, the team replies on the chat channel and the visitor sees it", async () => {
    await expect(visitor((tx) => startChat(tx, channelId, { name: "Asha", email: "", phone: "", message: "Hi" }))).rejects.toThrow("email or phone");
    await expect(visitor((tx) => startChat(tx, channelId, { name: "Asha", email: "nope", message: "Hi" }))).rejects.toThrow("valid email");
    const token = await visitor((tx) => startChat(tx, channelId, { name: "Asha Rao", email: "Asha@Example.com", message: "Do you have evening batches?" }));

    const [contact] = await t.admin.select().from(contacts).where(eq(contacts.email, "asha@example.com"));
    expect(contact).toMatchObject({ firstName: "Asha", lastName: "Rao", source: "Chat widget" });
    const [conv] = await t.admin.select().from(conversations).where(eq(conversations.contactId, contact!.id));
    expect(conv).toMatchObject({ unreadCount: 1, status: "open", lastMessagePreview: "Do you have evening batches?" });

    let seen = (await server((tx) => chatMessages(tx, channelId, token)))!;
    expect(seen.map((m) => [m.direction, m.body])).toEqual([["inbound", "Do you have evening batches?"]]);

    // The team's chat reply (and not their internal note or an email) reaches the widget, with their first name.
    await t.admin.execute(sql`update public.profiles set full_name = 'Priya Sharma' where id = ${owner}`);
    expect(await as((tx) => queueMessage(tx, scope(), conv!.id, { channel: "chat", body: "Yes, 6 pm and 7 pm." }))).toBeNull();
    await as((tx) => queueMessage(tx, scope(), conv!.id, { channel: "note", body: "Hot lead" }));
    await expect(as((tx) => queueMessage(tx, scope(), conv!.id, { channel: "chat", body: "Later", sendAt: new Date(Date.now() + 3_600_000).toISOString() }))).rejects.toThrow("straight away");
    seen = (await server((tx) => chatMessages(tx, channelId, token, seen.at(-1)!.cursor)))!;
    expect(seen.map((m) => [m.direction, m.body, m.sender])).toEqual([["outbound", "Yes, 6 pm and 7 pm.", "Priya"]]);

    await server((tx) => sendChatMessage(tx, channelId, token, "Great, thanks!"));
    expect((await server((tx) => chatMessages(tx, channelId, token)))!.map((m) => m.body)).toEqual(["Do you have evening batches?", "Yes, 6 pm and 7 pm.", "Great, thanks!"]);
  });

  it("a session only shows its own chat: someone typing the same email doesn't see earlier messages, and tokens can't be forged", async () => {
    const other = await visitor((tx) => startChat(tx, channelId, { name: "Not Asha", email: "asha@example.com", message: "Who is this?" }));
    expect((await server((tx) => chatMessages(tx, channelId, other)))!.map((m) => m.body)).toEqual(["Who is this?"]);

    const s = readChatToken(channelId, other)!;
    expect(readChatToken(channelId, chatToken(channelId, s.conversationId, new Date(1_700_000_000_000)))).not.toBeNull();
    // Changing the start time or the conversation, or using another widget's id, breaks the signature.
    const [conv, , sig] = other.split(".");
    expect(readChatToken(channelId, `${conv}.1000000000000.${sig}`)).toBeNull();
    expect(readChatToken(channelId, `${randomUUIDish()}.${s.since.getTime()}.${sig}`)).toBeNull();
    expect(await server((tx) => chatMessages(tx, randomUUIDish(), other))).toBeNull();
    await expect(server((tx) => sendChatMessage(tx, channelId, "bad.token.here", "Hi"))).rejects.toThrow("expired");
  });

  it("limits how fast a visitor can send, and stops when the widget is off", async () => {
    const token = await visitor((tx) => startChat(tx, channelId, { name: "Flood", phone: "+91 98765 43210", message: "1" }));
    for (let i = 2; i <= 20; i++) await server((tx) => sendChatMessage(tx, channelId, token, String(i)));
    await expect(server((tx) => sendChatMessage(tx, channelId, token, "21"))).rejects.toThrow("Too many messages");

    await as((tx) => saveChatWidget(tx, scope(), { enabled: false }));
    expect(await visitor((tx) => publicChatWidget(tx, channelId))).toBeNull();
    await expect(visitor((tx) => startChat(tx, channelId, { name: "Late", email: "late@example.com", message: "Hello?" }))).rejects.toThrow("isn't available");
    const [first] = await t.admin.select({ id: messages.id }).from(messages).where(eq(messages.channel, "chat")).limit(1);
    expect(first).toBeTruthy();
  });

  it("visitor-only functions aren't open to the public", async () => {
    const r = await t.admin.execute<{ a: boolean; b: boolean; c: boolean; d: boolean; e: boolean }>(sql`select
      has_function_privilege('anon', 'app.chat_visitor_messages(uuid, uuid, timestamptz, timestamptz)', 'execute') as a,
      has_function_privilege('anon', 'app.chat_visitor_send(uuid, uuid, text)', 'execute') as b,
      has_function_privilege('authenticated', 'app.chat_visitor_send(uuid, uuid, text)', 'execute') as c,
      has_function_privilege('anon', 'app.chat_start(uuid, jsonb, text)', 'execute') as d,
      has_function_privilege('app_service', 'app.chat_visitor_messages(uuid, uuid, timestamptz, timestamptz)', 'execute') as e`);
    expect(r[0]).toEqual({ a: false, b: false, c: false, d: true, e: true });
  });
});

function randomUUIDish() {
  return "11111111-2222-4333-8444-555555555555";
}
