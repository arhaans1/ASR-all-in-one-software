import { contacts, withService, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  audienceSize,
  connectEmailChannel,
  connectWhatsAppChannel,
  createAgency,
  createBroadcast,
  createWorkflow,
  createContact,
  createSubAccount,
  deliverMessage,
  getBroadcast,
  getContact,
  getConversation,
  handleWhatsAppWebhook,
  listChannels,
  listContacts,
  listNotes,
  mergeContacts,
  openConversation,
  queueMessage,
  runBroadcasts,
  runDueWorkflows,
  saveBroadcast,
  saveWorkflow,
  setContactDnd,
  setWorkflowStatus,
  startBroadcast,
  workflowProgress,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

const sent: MailMessage[] = [];
const smtp: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (sent.push(m), { messageId: `<${sent.length}@t>` }) });
const waCalls: string[] = [];
const fakeWa = (async (url: string, init?: RequestInit) => {
  waCalls.push(String(init?.body ?? ""));
  if (url.includes("fields=display_phone_number")) return Response.json({ display_phone_number: "+91 90000 11111" });
  if (url.endsWith("/messages")) return Response.json({ messages: [{ id: `wamid.out${waCalls.length}` }] });
  return Response.json({ error: { message: "nope" } }, { status: 400 });
}) as unknown as typeof fetch;

let waId: string;
let n = 0;
/** An inbound WhatsApp text from +91 98222 33344 (signed like Meta does). */
async function inbound(text: string) {
  const body = JSON.stringify({ entry: [{ changes: [{ value: { contacts: [{ wa_id: "919822233344", profile: { name: "Kiran" } }], messages: [{ from: "919822233344", id: `wamid.in${++n}`, type: "text", text: { body: text } }] } }] }] });
  const sig = `sha256=${createHmac("sha256", "app_secret_123456").update(body).digest("hex")}`;
  expect(await server((tx) => handleWhatsAppWebhook(tx, waId, body, sig))).toBe(true);
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Clinic" }));
  await as(owner, (tx) => connectEmailChannel(tx, scope(), { address: "hi@clinic.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, smtp));
  await as(owner, (tx) => connectWhatsAppChannel(tx, scope(), { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "app_secret_123456" }, fakeWa));
  waId = (await as(owner, (tx) => listChannels(tx, subAccountId))).find((c) => c.kind === "whatsapp")!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Do not disturb", () => {
  let kiran: string;
  let conv: string;

  it("STOP turns it on for WhatsApp; START turns it off; each leaves a note", async () => {
    kiran = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Kiran", email: "kiran@example.com", phone: "+919822233344", tags: ["news"] }))).id;
    await inbound("Is Saturday open?");
    expect((await as(owner, (tx) => getContact(tx, subAccountId, kiran)))!.dndChannels).toEqual([]);

    await inbound("  Stop \n");
    expect((await as(owner, (tx) => getContact(tx, subAccountId, kiran)))!.dndChannels).toEqual(["whatsapp"]);
    await inbound("STOP"); // again: no change, no second note
    expect((await as(owner, (tx) => listNotes(tx, subAccountId, kiran))).filter((x) => x.body.includes("STOP"))).toHaveLength(1);
    // A sentence that merely contains "stop" doesn't count.
    await inbound("Please don't stop the reminders");
    expect((await as(owner, (tx) => listContacts(tx, subAccountId, { dnd: ["whatsapp"] }))).rows.map((c) => c.id)).toEqual([kiran]);

    conv = await as(owner, (tx) => openConversation(tx, { agencyId, subAccountId }, kiran));
    expect((await as(owner, (tx) => getConversation(tx, subAccountId, conv)))!.dndChannels).toEqual(["whatsapp"]);
    await expect(as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp", body: "Yes, 11am?" }))).rejects.toThrow("Do not disturb is on for WhatsApp");
    // Email isn't affected.
    const q = await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Hi", body: "See you" }));
    expect(await server((tx) => deliverMessage(tx, q!, { transport: smtp }))).toBe("sent");

    await inbound("Start");
    expect((await as(owner, (tx) => getContact(tx, subAccountId, kiran)))!.dndChannels).toEqual([]);
    const notes = (await as(owner, (tx) => listNotes(tx, subAccountId, kiran))).map((x) => x.body);
    expect(notes).toContain("Replied STOP by WhatsApp: Do not disturb is now on for WhatsApp.");
    expect(notes.some((b) => b.startsWith("Replied START by WhatsApp"))).toBe(true);
    await expect(as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp", body: "Welcome back" }))).resolves.toMatchObject({ channel: "whatsapp" });
  });

  it("set by hand; a message queued before it was turned on isn't sent; requested messages still go", async () => {
    const q = await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "Later", body: "Queued earlier" }));
    expect(await as(owner, (tx) => setContactDnd(tx, scope(), kiran, ["email"]))).toEqual(["email"]);
    expect(await as(owner, (tx) => setContactDnd(tx, scope(), kiran, ["email"]))).toEqual(["email"]); // no change, no note
    expect((await as(owner, (tx) => listNotes(tx, subAccountId, kiran))).filter((x) => x.body === "Do not disturb turned on for email.")).toHaveLength(1);

    const before = sent.length;
    expect(await server((tx) => deliverMessage(tx, q!, { transport: smtp }))).toBe("failed");
    expect(sent.length).toBe(before);
    const msg = (await as(owner, (tx) => getConversation(tx, subAccountId, conv)))!.messages.find((m) => m.id === q!.messageId)!;
    expect(msg).toMatchObject({ status: "failed", error: "Not sent: Do not disturb is on for email" });
    await expect(as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", body: "x" }))).rejects.toThrow("Do not disturb is on for email");

    // A sign-in link the person just asked for is still sent.
    const q2 = await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "note", body: "n" }));
    expect(q2).toBeNull();
    expect(await server((tx) => deliverMessage(tx, { ...q!, requested: true }, { transport: smtp }))).toBe("sent");
    expect(sent.length).toBe(before + 1);

    await expect(as(owner, (tx) => setContactDnd(tx, scope(), kiran, ["sms" as never]))).rejects.toThrow();
    await expect(t.admin.update(contacts).set({ dndChannels: ["sms"] }).where(eq(contacts.id, kiran))).rejects.toThrow();
  });

  it("broadcasts skip contacts with Do not disturb, and the audience count leaves them out", async () => {
    const asha = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", email: "asha@example.com", tags: ["news"] }))).id;
    const audience = { tags: ["news"], excludeTags: [] };
    expect(await as(owner, (tx) => audienceSize(tx, subAccountId, audience))).toBe(1); // Kiran has email DND
    expect((await as(owner, (tx) => listContacts(tx, subAccountId, { emailable: true }))).rows.map((c) => c.id)).toEqual([asha]);

    const id = await as(owner, (tx) => createBroadcast(tx, scope(), "News"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: "News", subject: "News", body: "Hello", audience }));
    await as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://app.test", null));
    const before = sent.length;
    expect(await runBroadcasts(server, { transport: smtp })).toMatchObject({ sent: 1, skipped: 1 });
    expect(sent.slice(before).map((m) => m.to)).toEqual(["asha@example.com"]);
    expect(await as(owner, (tx) => getBroadcast(tx, subAccountId, id))).toMatchObject({ sentCount: 1 });
  });

  it("automation messages are skipped (not failed) with Do not disturb", async () => {
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Promo"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Promo", trigger: { type: "tag_added", tag: "promo" }, steps: [{ id: "a", type: "send_email", subject: "Promo", body: "Hi" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    await t.admin.update(contacts).set({ tags: ["news", "promo"] }).where(eq(contacts.id, kiran));
    const before = sent.length;
    await runDueWorkflows(server, { transport: smtp });
    expect(sent.length).toBe(before);
    const recent = (await as(owner, (tx) => workflowProgress(tx, wf))).recent;
    expect(recent.some((r) => r.detail?.includes("Do not disturb is on for email"))).toBe(true);
  });

  it("merging keeps Do not disturb from both contacts", async () => {
    const a = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@example.com" }))).id;
    const b = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Ravi K", phone: "+919811100000" }))).id;
    await as(owner, (tx) => setContactDnd(tx, scope(), b, ["whatsapp"]));
    await as(owner, (tx) => mergeContacts(tx, a, [b]));
    expect((await as(owner, (tx) => getContact(tx, subAccountId, a)))!.dndChannels).toEqual(["whatsapp"]);
  });
});
