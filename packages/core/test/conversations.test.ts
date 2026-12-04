import { agencies, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  assignConversation,
  connectEmailChannel,
  connectWhatsAppChannel,
  createAgency,
  createContact,
  createSubAccount,
  deliverMessage,
  getConversation,
  handleWhatsAppWebhook,
  listChannels,
  listConversations,
  markConversationRead,
  openConversation,
  queueMessage,
  whatsappChallenge,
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

const sent: MailMessage[] = [];
const fakeSmtp: TransportFactory = (s, password) => ({
  verify: async () => {
    if (password !== "app-password") throw new Error("Invalid login: 535 Authentication failed");
  },
  sendMail: async (m) => {
    sent.push(m);
    return { messageId: `<${sent.length}@mail.test>` };
  },
});
const waCalls: { url: string; body: string }[] = [];
const fakeWa = (async (url: string, init?: RequestInit) => {
  waCalls.push({ url, body: String(init?.body ?? "") });
  if (url.includes("fields=display_phone_number")) return Response.json({ display_phone_number: "+91 90000 11111" });
  if (url.endsWith("/messages")) return Response.json({ messages: [{ id: `wamid.out${waCalls.length}` }] });
  return Response.json({ error: { message: "nope" } }, { status: 400 });
}) as unknown as typeof fetch;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts", "conversations"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("conversations", () => {
  const scope = () => ({ agencyId, subAccountId, userId: owner });

  it("connects email (credentials checked) and WhatsApp (verified with Meta)", async () => {
    const email = { address: "Hello@SmileDental.in", displayName: "Smile Dental", host: "smtp.gmail.com", port: 465, user: "hello@smiledental.in" };
    await expect(as(owner, (tx) => connectEmailChannel(tx, scope(), { ...email, password: "wrong" }, fakeSmtp))).rejects.toThrow("535");
    await expect(as(staff, (tx) => connectEmailChannel(tx, { ...scope(), userId: staff }, { ...email, password: "app-password" }, fakeSmtp))).rejects.toThrow("Only admins");
    await as(owner, (tx) => connectEmailChannel(tx, scope(), { ...email, password: "app-password" }, fakeSmtp));
    await as(owner, (tx) => connectWhatsAppChannel(tx, scope(), { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "app_secret_123456" }, fakeWa));
    const channels = await as(staff, (tx) => listChannels(tx, subAccountId));
    expect(channels.map((c) => [c.kind, c.address]).sort()).toEqual([["email", "hello@smiledental.in"], ["whatsapp", "+91 90000 11111"]]);
  });

  it("sends email and notes; counts usage; respects the plan", async () => {
    const contactId = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com" }))).id;
    const convId = await as(staff, (tx) => openConversation(tx, { agencyId, subAccountId }, contactId));
    expect(await as(staff, (tx) => openConversation(tx, { agencyId, subAccountId }, contactId))).toBe(convId);
    const q = await as(staff, (tx) => queueMessage(tx, { ...scope(), userId: staff }, convId, { channel: "email", subject: "Your appointment", body: "See you at 11." }));
    expect(await server((tx) => deliverMessage(tx, q!, { transport: fakeSmtp }))).toBe("sent");
    expect(sent.at(-1)).toMatchObject({ from: '"Smile Dental" <hello@smiledental.in>', to: "asha@example.com", subject: "Your appointment" });
    expect(await as(staff, (tx) => queueMessage(tx, { ...scope(), userId: staff }, convId, { channel: "note", body: "Prefers mornings" }))).toBeNull();
    const conv = (await as(staff, (tx) => getConversation(tx, subAccountId, convId)))!;
    expect(conv.messages.map((m) => [m.direction, m.status])).toEqual([["outbound", "sent"], ["note", "sent"]]);
    await expect(as(staff, (tx) => queueMessage(tx, { ...scope(), userId: staff }, convId, { channel: "whatsapp", body: "hi" }))).rejects.toThrow("phone number");

    await t.admin.update(agencies).set({ plan: "free" }).where(eq(agencies.id, agencyId));
    const { usageEvents } = await import("@asr/db");
    await t.admin.insert(usageEvents).values({ agencyId, meter: "email", quantity: 999 });
    // Email through the account's own mailbox isn't counted; the built-in allowance is checked when sending (email-service).
    await expect(as(staff, (tx) => queueMessage(tx, { ...scope(), userId: staff }, convId, { channel: "email", body: "again" }))).resolves.toMatchObject({ channel: "email" });
    await t.admin.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, agencyId));
  });

  it("receives WhatsApp (signed webhooks only), replies within 24 hours, tracks receipts", async () => {
    const [wa] = (await as(owner, (tx) => listChannels(tx, subAccountId))).filter((c) => c.kind === "whatsapp");
    expect(await server((tx) => whatsappChallenge(tx, wa!.id, "subscribe", wa!.verifyToken))).toBe(true);
    expect(await server((tx) => whatsappChallenge(tx, wa!.id, "subscribe", "guess"))).toBe(false);

    const body = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: "919822233344", profile: { name: "Kiran Rao" } }], messages: [{ from: "919822233344", id: "wamid.in1", type: "text", text: { body: "Is Saturday open?" } }] } }] }] });
    const sig = (secret: string) => `sha256=${createHmac("sha256", secret).update(body).digest("hex")}`;
    expect(await server((tx) => handleWhatsAppWebhook(tx, wa!.id, body, sig("wrong")))).toBe(false);
    expect(await server((tx) => handleWhatsAppWebhook(tx, wa!.id, body, sig("app_secret_123456")))).toBe(true);
    await server((tx) => handleWhatsAppWebhook(tx, wa!.id, body, sig("app_secret_123456"))); // Meta retries

    const [inboxRow] = await as(staff, (tx) => listConversations(tx, subAccountId, { status: "unread" }));
    expect(inboxRow).toMatchObject({ name: "Kiran Rao", unreadCount: 1, lastMessagePreview: "Is Saturday open?" });
    await as(staff, (tx) => markConversationRead(tx, subAccountId, inboxRow!.id));
    expect(await as(staff, (tx) => listConversations(tx, subAccountId, { status: "unread" }))).toEqual([]);

    const q = await as(staff, (tx) => queueMessage(tx, { ...scope(), userId: staff }, inboxRow!.id, { channel: "whatsapp", body: "Yes! 11am?" }));
    expect(await server((tx) => deliverMessage(tx, q!, { fetch: fakeWa }))).toBe("sent");
    expect(JSON.parse(waCalls.at(-1)!.body)).toMatchObject({ to: "919822233344", text: { body: "Yes! 11am?" } });
    const outId = (await as(staff, (tx) => getConversation(tx, subAccountId, inboxRow!.id)))!.messages.at(-1)!;
    const receipt = JSON.stringify({ entry: [{ changes: [{ value: { statuses: [{ id: `wamid.out${waCalls.length}`, status: "read" }] } }] }] });
    await server((tx) => handleWhatsAppWebhook(tx, wa!.id, receipt, `sha256=${createHmac("sha256", "app_secret_123456").update(receipt).digest("hex")}`));
    const after = (await as(staff, (tx) => getConversation(tx, subAccountId, inboxRow!.id)))!;
    expect(after.messages.find((m) => m.id === outId.id)!.status).toBe("read");
    expect(after.messages.filter((m) => m.direction === "inbound")).toHaveLength(1);

    // Outside the 24-hour window, free-form replies are refused.
    await t.admin.execute(`update conversations set last_inbound_whatsapp_at = now() - interval '25 hours'` as never);
    await expect(as(staff, (tx) => queueMessage(tx, { ...scope(), userId: staff }, inboxRow!.id, { channel: "whatsapp", body: "Still there?" }))).rejects.toThrow("24 hours");
  });

  it("assigns threads to team members; Mine and Unassigned filters; outsiders can't be assigned", async () => {
    const outsider = await t.createUser("outsider@example.com");
    const c1 = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Mina", email: "mina@example.com" }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope(), c1));
    const ids = async (userId: string, status: "mine" | "unassigned") => (await as(userId, (tx) => listConversations(tx, subAccountId, { status, userId }))).map((r) => r.id);
    expect(await ids(staff, "unassigned")).toContain(conv);
    expect(await ids(staff, "mine")).not.toContain(conv);

    await as(owner, (tx) => assignConversation(tx, subAccountId, conv, staff));
    expect(await ids(staff, "mine")).toContain(conv);
    expect(await ids(staff, "unassigned")).not.toContain(conv);
    expect(await ids(owner, "mine")).not.toContain(conv);
    expect(await as(staff, (tx) => getConversation(tx, subAccountId, conv))).toMatchObject({ assignedUserId: staff, assignedName: "staff" });
    expect((await as(owner, (tx) => listConversations(tx, subAccountId, { status: "open" }))).find((r) => r.id === conv)).toMatchObject({ assignedUserId: staff, assignedName: "staff" });

    // Staff (with Conversations) can reassign, including to the agency owner; nobody outside the account.
    await as(staff, (tx) => assignConversation(tx, subAccountId, conv, owner));
    expect(await ids(owner, "mine")).toContain(conv);
    await expect(as(owner, (tx) => assignConversation(tx, subAccountId, conv, outsider))).rejects.toThrow("doesn't work in this account");
    await expect(as(outsider, (tx) => assignConversation(tx, subAccountId, conv, outsider))).rejects.toThrow("not found");
    await as(owner, (tx) => assignConversation(tx, subAccountId, conv, null));
    expect(await ids(staff, "unassigned")).toContain(conv);
  });
});
