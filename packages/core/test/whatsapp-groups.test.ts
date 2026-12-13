import { contacts, conversations, messages, subAccountMembers, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  audienceSize,
  createAgency,
  createContact,
  createSubAccount,
  createWhatsAppQrChannel,
  createWorkflow,
  deliverMessage,
  findDuplicateGroups,
  getConversation,
  listWhatsAppGroups,
  mergeContacts,
  openConversation,
  queueMessage,
  runDueWorkflows,
  runScheduledMessages,
  saveWhatsAppGroups,
  saveWorkflow,
  setWorkflowStatus,
  turnOffWhatsAppGroup,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const ZUMBA = "120363000000000001@g.us";
const ALUMNI = "919000000002-1600000000@g.us";

let t: TestDb;
let owner: string;
let sam: string;
let priya: string;
let agencyId: string;
let subAccountId: string;
let shared: string;
let samQr: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });
const link = (id: string, phone: string) => run((tx) => tx.execute(sql`select app.wa_qr_set_state(${id}::uuid, 'connected', ${phone}, null)`));
const groupIn = (channel: string, jid: string, from: string | null, name: string | null, body: string, id: string) =>
  run(async (tx) => (await tx.execute<{ id: string | null }>(sql`select app.wa_group_inbound(${channel}::uuid, ${jid}, ${from}, ${name}, ${body}, ${id}) as id`))[0]!.id);

// The worker: lists Sam's groups; records sends; numbers in `down` answer 503.
const sends: { channel: string; to: string; text: string }[] = [];
const down = new Set<string>();
const worker = (async (url: string, init?: RequestInit) => {
  if (url.endsWith("/groups")) {
    return Response.json({
      groups: [
        { jid: ZUMBA, name: "Zumba batch", size: 31 },
        { jid: ALUMNI, name: "Alumni", size: 120 },
        { jid: "not-a-group", name: "x", size: 1 },
      ],
    });
  }
  const m = url.match(/\/sessions\/([0-9a-f-]{36})\/send$/);
  if (!m) return new Response("not found", { status: 404 });
  if (down.has(m[1]!)) return Response.json({ error: "Not connected" }, { status: 503 });
  const body = JSON.parse(String(init?.body)) as { to: string; text: string };
  sends.push({ channel: m[1]!, to: body.to, text: body.text });
  return Response.json({ id: `3EB0G${sends.length}` });
}) as unknown as typeof fetch;

const groupContact = async (jid: string) => (await t.admin.select().from(contacts).where(and(eq(contacts.subAccountId, subAccountId), eq(contacts.waGroupJid, jid))))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  sam = await t.createUser("sam@example.com");
  priya = await t.createUser("priya@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Studio" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: sam, role: "user", modules: ["conversations", "contacts", "automations"] },
    { subAccountId, agencyId, userId: priya, role: "user", modules: ["conversations", "contacts"] },
  ]);
  Object.assign(process.env, { WHATSAPP_WORKER_URL: "http://worker.test", WHATSAPP_WORKER_SECRET: "s".repeat(32) });
  shared = (await as(owner, (tx) => createWhatsAppQrChannel(tx, scope())))!;
  samQr = (await as(sam, (tx) => createWhatsAppQrChannel(tx, scope(sam), { ownerUserId: sam })))!;
});

afterAll(async () => {
  delete process.env.WHATSAPP_WORKER_URL;
  delete process.env.WHATSAPP_WORKER_SECRET;
  await t?.cleanup();
});

describe("WhatsApp groups", () => {
  it("syncs a number's groups; its owner (or an admin) turns them on as contacts", async () => {
    await expect(as(sam, (tx) => listWhatsAppGroups(tx, scope(sam), samQr, { fetch: worker }))).rejects.toThrow("Link this number first");
    await link(shared, "+919000000001");
    await link(samQr, "+919000000002");
    const groups = await as(sam, (tx) => listWhatsAppGroups(tx, scope(sam), samQr, { fetch: worker }));
    expect(groups).toEqual([
      { jid: ALUMNI, name: "Alumni", size: 120, contactId: null, on: false, onOtherNumber: false },
      { jid: ZUMBA, name: "Zumba batch", size: 31, contactId: null, on: false, onOtherNumber: false },
    ]);
    // Someone else's number: not for Priya (not an admin); the owner (admin) can.
    await expect(as(priya, (tx) => listWhatsAppGroups(tx, scope(priya), samQr, { fetch: worker }))).rejects.toThrow("owner or an admin");
    await expect(as(priya, (tx) => saveWhatsAppGroups(tx, scope(priya), samQr, [{ jid: ZUMBA, name: "Zumba batch" }]))).rejects.toThrow("owner or an admin");
    expect(await as(owner, (tx) => listWhatsAppGroups(tx, scope(), samQr, { fetch: worker }))).toHaveLength(2);
    await expect(as(sam, (tx) => saveWhatsAppGroups(tx, scope(sam), samQr, [{ jid: "123@s.whatsapp.net", name: "x" }]))).rejects.toThrow();

    expect(await as(sam, (tx) => saveWhatsAppGroups(tx, scope(sam), samQr, [{ jid: ZUMBA, name: "Zumba batch" }, { jid: ALUMNI, name: "Alumni" }]))).toEqual({ on: 2, off: 0 });
    const zumba = await groupContact(ZUMBA);
    expect(zumba).toMatchObject({ firstName: "Zumba batch", phone: null, email: null, tags: ["wa group"], source: "WhatsApp group", ownerUserId: sam, waGroupChannelId: samQr });
    // Unticking a group turns it off; the contact stays. Ticking it again (renamed) turns it back on.
    expect(await as(sam, (tx) => saveWhatsAppGroups(tx, scope(sam), samQr, [{ jid: ZUMBA, name: "Zumba batch" }]))).toEqual({ on: 1, off: 1 });
    expect((await groupContact(ALUMNI)).waGroupChannelId).toBeNull();
    const again = await as(sam, (tx) => listWhatsAppGroups(tx, scope(sam), samQr, { fetch: worker }));
    expect(again.map((g) => [g.name, g.on, !!g.contactId])).toEqual([["Zumba batch", true, true], ["Alumni", false, true]]);

    // A group contact can't have a phone or email, and isn't a duplicate of (or merged with) anyone.
    await expect(t.admin.update(contacts).set({ phone: "+919811122233" }).where(eq(contacts.id, zumba.id))).rejects.toThrow();
    await as(owner, (tx) => createContact(tx, scope(), { firstName: "Zumba batch" }));
    expect((await as(owner, (tx) => findDuplicateGroups(tx, subAccountId))).some((g) => g.contacts.some((c) => c.id === zumba.id))).toBe(false);
    const person = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", phone: "+919811100001" }))).id;
    await expect(as(owner, (tx) => mergeContacts(tx, person, [zumba.id]))).rejects.toThrow("can't be merged");
  });

  it("sends to a group only from the number in it, from the inbox and later", async () => {
    const zumba = await groupContact(ZUMBA);
    const conv = await as(sam, (tx) => openConversation(tx, scope(sam), zumba.id));
    // Picking another number doesn't matter: it goes from Sam's (the one in the group).
    const q = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp_qr", body: "Class at 6 today", qrChannelId: shared })))!;
    expect(q.to).toBe(ZUMBA);
    expect(await run((tx) => deliverMessage(tx, q, { fetch: worker }))).toBe("sent");
    expect(sends.at(-1)).toEqual({ channel: samQr, to: ZUMBA, text: "Class at 6 today" });
    expect((await as(owner, (tx) => getConversation(tx, subAccountId, conv)))!.messages.at(-1)!.messagingChannelId).toBe(samQr);
    await expect(as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp", body: "x" }))).rejects.toThrow("Pick WhatsApp (QR)");
    await expect(as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "email", subject: "x", body: "x" }))).rejects.toThrow("Pick WhatsApp (QR)");

    // Sam's number is down: the default number never posts in the group instead.
    down.add(samQr);
    const before = sends.length;
    const q2 = (await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp_qr", body: "Still on?" })))!;
    expect(await run((tx) => deliverMessage(tx, q2, { fetch: worker }))).toBe("failed");
    expect(sends.length).toBe(before);
    down.delete(samQr);

    // "Send later": the tick sends it to the group.
    const at = new Date(Date.now() + 5 * 60_000).toISOString();
    await as(owner, (tx) => queueMessage(tx, scope(), conv, { channel: "whatsapp_qr", body: "Reminder: class tomorrow", sendAt: at }));
    await t.admin.update(messages).set({ scheduledFor: new Date(Date.now() - 1000) }).where(eq(messages.body, "Reminder: class tomorrow"));
    expect(await runScheduledMessages(run, { deps: { fetch: worker } })).toMatchObject({ sent: 1 });
    expect(sends.at(-1)).toEqual({ channel: samQr, to: ZUMBA, text: "Reminder: class tomorrow" });

    // A group that's turned off: nothing is sent.
    const alumni = await groupContact(ALUMNI);
    const off = await as(owner, (tx) => openConversation(tx, scope(), alumni.id));
    await expect(as(owner, (tx) => queueMessage(tx, scope(), off, { channel: "whatsapp_qr", body: "Hello" }))).rejects.toThrow("turned off");
  });

  it("records what members write in a group that's on, and starts \"WhatsApp group message\" automations", async () => {
    const zumba = await groupContact(ZUMBA);
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Group auto-reply"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, { name: "Group auto-reply", trigger: { type: "whatsapp_group_message" }, steps: [{ id: "a", type: "send_whatsapp", channel: "qr", body: "Thanks {{contact.first_name}}!", qrFrom: "auto" }] }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    const replied = await as(owner, (tx) => createWorkflow(tx, scope(), "Replied"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, replied, { name: "Replied", trigger: { type: "customer_replied", channel: null, keywords: [], match: "contains" }, steps: [{ id: "a", type: "add_tag", tag: "replied" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, replied, "active"));

    expect(await groupIn(samQr, ZUMBA, "+919822233344", "Ravi", "Is class on today?", "GIN1")).toEqual(expect.any(String));
    expect(await groupIn(samQr, ZUMBA, "+919822233344", "Ravi", "Is class on today?", "GIN1")).toBeNull(); // the same message again
    expect(await groupIn(samQr, ZUMBA, null, null, "hidden number", "GIN2")).toEqual(expect.any(String));
    // Not recorded: a group that's off, or a number that isn't the group's.
    expect(await groupIn(samQr, ALUMNI, "+919822233344", "Ravi", "hi", "GIN3")).toBeNull();
    expect(await groupIn(shared, ZUMBA, "+919822233344", "Ravi", "hi", "GIN4")).toBeNull();

    const [conv] = await t.admin.select().from(conversations).where(eq(conversations.contactId, zumba.id));
    const thread = (await as(owner, (tx) => getConversation(tx, subAccountId, conv!.id)))!.messages.filter((m) => m.direction === "inbound");
    expect(thread.map((m) => m.body)).toEqual(["Ravi (+919822233344): Is class on today?", "hidden number"]);
    expect(thread.every((m) => m.messagingChannelId === samQr)).toBe(true);

    const runs = await t.admin.select({ workflowId: workflowEnrollments.workflowId }).from(workflowEnrollments).where(eq(workflowEnrollments.contactId, zumba.id));
    expect(runs.map((r) => r.workflowId)).toEqual([wf]); // not "Customer replied"
    expect(await runDueWorkflows(run, { fetch: worker })).toMatchObject({ completed: 1 });
    expect(sends.at(-1)).toEqual({ channel: samQr, to: ZUMBA, text: "Thanks Zumba batch!" });
  });

  it("a group starts only group-message workflows and tag workflows that include groups; never broadcasts", async () => {
    const active = async (name: string, trigger: Parameters<typeof saveWorkflow>[3]["trigger"]) => {
      const id = await as(owner, (tx) => createWorkflow(tx, scope(), name));
      await as(owner, (tx) => saveWorkflow(tx, subAccountId, id, { name, trigger, steps: [{ id: "a", type: "add_tag", tag: name }] }));
      await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, id, "active"));
      return id;
    };
    const welcome = await active("welcome", { type: "contact_created" });
    const tagged = await active("tagged", { type: "tag_added", tag: "wa group" });
    const groupSeq = await active("group-seq", { type: "tag_added", tag: "WA Group", includeGroups: true });
    const vip = await active("vip", { type: "tag_added", tag: "vip" });
    const enrolled = async (contactId: string) =>
      (await t.admin.select({ w: workflowEnrollments.workflowId }).from(workflowEnrollments).where(eq(workflowEnrollments.contactId, contactId))).map((r) => r.w);

    // Turning a group on adds a contact tagged "wa group": only the workflow that opted in starts.
    const YOGA = "120363000000000009@g.us";
    await as(owner, (tx) => saveWhatsAppGroups(tx, scope(), shared, [{ jid: YOGA, name: "Yoga club" }]));
    const yoga = await groupContact(YOGA);
    expect(await enrolled(yoga.id)).toEqual([groupSeq]);
    // A tag added later (e.g. a bulk "Tag contacts") doesn't start that tag's workflow for a group.
    await t.admin.update(contacts).set({ tags: ["wa group", "vip"] }).where(eq(contacts.id, yoga.id));
    expect(await enrolled(yoga.id)).toEqual([groupSeq]);

    // People still start all of them.
    const asha = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", phone: "+919811100009", tags: ["wa group", "vip"] }))).id;
    expect((await enrolled(asha)).sort()).toEqual([welcome, tagged, groupSeq, vip].sort());

    // Broadcasts never include a group, even when the audience is its tag.
    expect(await as(owner, (tx) => audienceSize(tx, subAccountId, { tags: ["yoga only"], excludeTags: [] }, "whatsapp"))).toBe(0);
    await t.admin.update(contacts).set({ tags: ["yoga only"] }).where(eq(contacts.id, yoga.id));
    expect(await as(owner, (tx) => audienceSize(tx, subAccountId, { tags: ["yoga only"], excludeTags: [] }, "whatsapp"))).toBe(0);
    await as(owner, (tx) => saveWhatsAppGroups(tx, scope(), shared, []));
  });

  it("turning a group off from its contact page", async () => {
    const zumba = await groupContact(ZUMBA);
    await expect(as(priya, (tx) => turnOffWhatsAppGroup(tx, scope(priya), zumba.id))).rejects.toThrow("owner or an admin");
    await as(sam, (tx) => turnOffWhatsAppGroup(tx, scope(sam), zumba.id));
    expect((await groupContact(ZUMBA)).waGroupChannelId).toBeNull();
    expect(await groupIn(samQr, ZUMBA, "+919822233344", "Ravi", "anyone?", "GIN5")).toBeNull();
    // Removing a number turns its groups off.
    await as(sam, (tx) => saveWhatsAppGroups(tx, scope(sam), samQr, [{ jid: ZUMBA, name: "Zumba batch" }]));
    await t.admin.execute(sql`delete from public.messaging_channels where id = ${samQr}`);
    expect((await groupContact(ZUMBA)).waGroupChannelId).toBeNull();
  });
});
