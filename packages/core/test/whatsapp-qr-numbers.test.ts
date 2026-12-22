import { appointments, contacts, conversations, messages, messagingChannels, subAccountMembers, teamNotifications, withAnon, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  availableSlots,
  bookAppointment,
  createAgency,
  createCalendar,
  createContact,
  createSubAccount,
  createWhatsAppQrChannel,
  createWorkflow,
  deliverMessage,
  getBusyTimes,
  getCalendar,
  getConversation,
  getPublicCalendar,
  listTeamNotifications,
  listWhatsAppQrNumbers,
  markTeamNotificationRead,
  openConversation,
  qrRecipient,
  queueMessage,
  removeWhatsAppQrChannel,
  runAppointmentReminders,
  runDueWorkflows,
  runTeamAlerts,
  saveWorkflow,
  sendTeamWhatsApp,
  setContactOwner,
  setDefaultWhatsAppQr,
  setWhatsAppQrCountry,
  setWhatsAppQrCreateContacts,
  setWhatsAppQrOwner,
  setWorkflowStatus,
  updateCalendar,
  updateCalendarNotifications,
  whatsAppQrChannelId,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let sam: string;
let priya: string;
let agencyId: string;
let subAccountId: string;
let shared: string; // the account's first line (the default)
let samQr: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = (userId = owner) => ({ agencyId, subAccountId, userId });
const link = (id: string, phone: string) => run((tx) => tx.execute(sql`select app.wa_qr_set_state(${id}::uuid, 'connected', ${phone}, null)`));

// The worker: records which number sent what; numbers in `down` answer 503.
const sends: { channel: string; to: string; text: string }[] = [];
const down = new Set<string>();
const worker = (async (url: string, init?: RequestInit) => {
  const m = url.match(/\/sessions\/([0-9a-f-]{36})\/send$/);
  if (!m) return new Response("not found", { status: 404 });
  if (down.has(m[1]!)) return Response.json({ error: "Not connected" }, { status: 503 });
  const body = JSON.parse(String(init?.body)) as { to: string; text: string };
  sends.push({ channel: m[1]!, to: body.to, text: body.text });
  return Response.json({ id: `3EB0${sends.length}` });
}) as unknown as typeof fetch;
const lastSend = () => sends.at(-1)!;

async function contactWithThread(first: string, phone: string, ownerUserId: string | null) {
  const c = (await as(owner, (tx) => createContact(tx, scope(), { firstName: first, phone }))).id;
  await as(owner, (tx) => setContactOwner(tx, subAccountId, c, ownerUserId));
  const conv = await as(owner, (tx) => openConversation(tx, scope(), c));
  return { contactId: c, conv };
}
async function send(userId: string, conv: string, body: string, qrChannelId?: string) {
  const q = (await as(userId, (tx) => queueMessage(tx, scope(userId), conv, { channel: "whatsapp_qr", body, ...(qrChannelId ? { qrChannelId } : {}) })))!;
  return run((tx) => deliverMessage(tx, q, { fetch: worker }));
}
const usedChannel = async (conv: string) => (await as(owner, (tx) => getConversation(tx, subAccountId, conv)))!.messages.at(-1)!.messagingChannelId;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  sam = await t.createUser("sam@example.com");
  priya = await t.createUser("priya@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: sam, role: "user", modules: ["conversations", "contacts", "calendars"] },
    { subAccountId, agencyId, userId: priya, role: "user", modules: ["conversations", "contacts"] },
  ]);
  Object.assign(process.env, { WHATSAPP_WORKER_URL: "http://worker.test", WHATSAPP_WORKER_SECRET: "s".repeat(32) });
});

afterAll(async () => {
  delete process.env.WHATSAPP_WORKER_URL;
  delete process.env.WHATSAPP_WORKER_SECRET;
  await t?.cleanup();
});

describe("several WhatsApp (QR) numbers", () => {
  it("the first line is the default; team members link their own number; only admins choose the default", async () => {
    shared = (await as(owner, (tx) => createWhatsAppQrChannel(tx, scope())))!;
    // Without options it's the same default line again (older callers).
    expect(await as(owner, (tx) => createWhatsAppQrChannel(tx, scope()))).toBe(shared);
    samQr = (await as(sam, (tx) => createWhatsAppQrChannel(tx, scope(sam), { ownerUserId: sam })))!;
    expect(samQr).not.toBe(shared);
    // Linking again reuses Sam's number.
    expect(await as(sam, (tx) => createWhatsAppQrChannel(tx, scope(sam), { ownerUserId: sam }))).toBe(samQr);
    await link(shared, "+919000000001");
    await link(samQr, "+919000000002");

    const list = await as(sam, (tx) => listWhatsAppQrNumbers(tx, subAccountId));
    expect(list.map((n) => [n.id, n.ownerUserId, n.isDefault, n.status, n.phone])).toEqual([
      [shared, null, true, "connected", "+919000000001"],
      [samQr, sam, false, "connected", "+919000000002"],
    ]);
    expect(await as(owner, (tx) => whatsAppQrChannelId(tx, subAccountId))).toBe(shared);

    // A team member can't add a number for someone else, or the shared line.
    await expect(as(sam, (tx) => createWhatsAppQrChannel(tx, scope(sam), { ownerUserId: priya }))).rejects.toThrow("only your own");
    // Nor choose the default, give numbers away, or remove someone else's.
    await expect(as(sam, (tx) => setDefaultWhatsAppQr(tx, subAccountId, samQr))).rejects.toThrow("Only admins");
    await expect(as(sam, (tx) => setWhatsAppQrOwner(tx, subAccountId, shared, sam))).rejects.toThrow();
    await expect(as(sam, (tx) => removeWhatsAppQrChannel(tx, subAccountId, shared))).rejects.toThrow("only your own");
    // An owner must work in the account.
    const stranger = await t.createUser("stranger@example.com");
    await expect(as(owner, (tx) => setWhatsAppQrOwner(tx, subAccountId, shared, stranger))).rejects.toThrow("team");
    // Each person has one number.
    await expect(as(owner, (tx) => setWhatsAppQrOwner(tx, subAccountId, shared, sam))).rejects.toThrow("already has");
  });

  it("the same phone can't be linked twice in an account", async () => {
    const p = (await as(priya, (tx) => createWhatsAppQrChannel(tx, scope(priya), { ownerUserId: priya })))!;
    await link(p, "+91 90000 00002"); // Sam's phone
    const row = (await as(owner, (tx) => listWhatsAppQrNumbers(tx, subAccountId))).find((n) => n.id === p)!;
    expect(row.status).toBe("disconnected");
    expect(row.lastError).toMatch(/already linked/i);
    await as(priya, (tx) => removeWhatsAppQrChannel(tx, subAccountId, p));
  });

  it("keeps the country picked on the connect screen and sends numbers without a country code with it", async () => {
    const p = (await as(priya, (tx) => createWhatsAppQrChannel(tx, scope(priya), { ownerUserId: priya, country: "US" })))!;
    // An unknown code is ignored, not saved.
    expect(await as(priya, (tx) => createWhatsAppQrChannel(tx, scope(priya), { ownerUserId: priya, country: "XX" }))).toBe(p);
    await link(p, "+14155550100");
    const row = (await as(owner, (tx) => listWhatsAppQrNumbers(tx, subAccountId))).find((n) => n.id === p)!;
    expect(row).toMatchObject({ country: "US", status: "connected" });
    expect(row.connectedAt).toEqual(expect.any(String));
    // The worker's state updates keep it.
    await run((tx) => tx.execute(sql`select app.wa_qr_set_state(${p}::uuid, 'disconnected', null, null)`));
    const down = (await as(owner, (tx) => listWhatsAppQrNumbers(tx, subAccountId))).find((n) => n.id === p)!;
    expect(down).toMatchObject({ country: "US", status: "disconnected" });
    expect(down.downSince).toEqual(expect.any(String));
    // Only admins change a line's country afterwards; for others nothing changes.
    expect(await as(priya, (tx) => setWhatsAppQrCountry(tx, subAccountId, p, "GB"))).toBe(false);
    expect(await as(owner, (tx) => setWhatsAppQrCountry(tx, subAccountId, p, "CA"))).toBe(true);
    expect((await as(owner, (tx) => listWhatsAppQrNumbers(tx, subAccountId))).find((n) => n.id === p)!.country).toBe("CA");
    await link(p, "+14155550100");

    // A contact saved without a country code: sent with the line's country; with one: as saved.
    const { contactId, conv } = await contactWithThread("Dana", "+12025550101", null);
    await t.admin.execute(sql`update contacts set phone = '(415) 555-0123' where id = ${contactId}`);
    expect(await send(owner, conv, "Hi Dana", p)).toBe("sent");
    expect(lastSend()).toMatchObject({ channel: p, to: "+14155550123" });
    await t.admin.execute(sql`update contacts set phone = '+919812345678' where id = ${contactId}`);
    expect(await send(owner, conv, "Again", p)).toBe("sent");
    expect(lastSend().to).toBe("+919812345678");
    expect((await as(owner, (tx) => listWhatsAppQrNumbers(tx, subAccountId))).find((n) => n.id === p)!.sent30d).toBe(2);
    // A line without a country sends it as saved, as before.
    expect(qrRecipient("98123 45678", null)).toBe("98123 45678");
    expect(qrRecipient("98123 45678", "IN")).toBe("+919812345678");
    await as(priya, (tx) => removeWhatsAppQrChannel(tx, subAccountId, p));
  });

  it("routes: the picked number, then the contact owner's, then the sender's, then the default", async () => {
    // Asha belongs to Sam: messages go from Sam's number, whoever sends them.
    const asha = await contactWithThread("Asha", "+919800000001", sam);
    expect(await send(owner, asha.conv, "Hi Asha")).toBe("sent");
    expect(lastSend()).toMatchObject({ channel: samQr, to: "+919800000001" });
    expect(await usedChannel(asha.conv)).toBe(samQr);

    // The composer's pick wins (and the thread then sticks to it).
    expect(await send(owner, asha.conv, "From the clinic line", shared)).toBe("sent");
    expect(lastSend().channel).toBe(shared);
    expect((await as(owner, (tx) => getConversation(tx, subAccountId, asha.conv)))!.whatsappQrChannelId).toBe(shared);
    expect(await send(owner, asha.conv, "Sticky")).toBe("sent");
    expect(lastSend().channel).toBe(shared);

    // No owner, no sticky number: the person sending it (Sam), else the default.
    const ravi = await contactWithThread("Ravi", "+919800000002", null);
    expect(await send(sam, ravi.conv, "Hi from Sam")).toBe("sent");
    expect(lastSend().channel).toBe(samQr);
    const neha = await contactWithThread("Neha", "+919800000003", null);
    expect(await send(owner, neha.conv, "Hi from the clinic")).toBe("sent");
    expect(lastSend().channel).toBe(shared);

    // A pick from another account (or a removed number) is refused.
    await expect(as(owner, (tx) => queueMessage(tx, scope(), neha.conv, { channel: "whatsapp_qr", body: "x", qrChannelId: "00000000-0000-4000-8000-000000000000" }))).rejects.toThrow("isn't on this account");
  });

  it("a reply sticks the thread to the number it came in on and assigns it to that number's owner", async () => {
    const meera = await contactWithThread("Meera", "+919800000004", owner);
    await run((tx) => tx.execute(sql`select app.record_inbound_message(${samQr}::uuid, '919800000004', 'Meera', 'Is 5pm free?', 'in-1')`));
    const thread = (await as(owner, (tx) => getConversation(tx, subAccountId, meera.conv)))!;
    expect(thread.whatsappQrChannelId).toBe(samQr);
    expect(thread.assignedUserId).toBe(sam);
    expect(thread.contactOwnerId).toBe(owner); // the contact's owner stays
    expect(thread.messages.at(-1)).toMatchObject({ direction: "inbound", messagingChannelId: samQr });
    // One thread per contact.
    expect((await t.admin.select().from(conversations).where(eq(conversations.contactId, meera.contactId))).length).toBe(1);

    // The reply goes back from Sam's number, though the contact belongs to the owner.
    expect(await send(owner, meera.conv, "Yes, 5pm works")).toBe("sent");
    expect(lastSend().channel).toBe(samQr);

    // A message on the shared line (no owner) keeps the assignee.
    await run((tx) => tx.execute(sql`select app.record_inbound_message(${shared}::uuid, '919800000004', 'Meera', 'Thanks', 'in-2')`));
    const again = (await as(owner, (tx) => getConversation(tx, subAccountId, meera.conv)))!;
    expect(again.whatsappQrChannelId).toBe(shared);
    expect(again.assignedUserId).toBe(sam);
  });

  describe("unknown senders", () => {
    const inbound = (channel: string, from: string, id: string) =>
      run(async (tx) => (await tx.execute<{ id: string | null }>(sql`select app.record_inbound_message(${channel}::uuid, ${from}, 'Unknown Person', 'Hello', ${id}) as id`))[0]!.id);
    const counts = async () =>
      (await t.admin.execute<{ c: number; v: number; m: number }>(sql`select (select count(*)::int from public.contacts) as c, (select count(*)::int from public.conversations) as v, (select count(*)::int from public.messages) as m`))[0]!;
    const settingsOf = async (id: string) => (await t.admin.select().from(messagingChannels).where(eq(messagingChannels.id, id)))[0]!.settings;

    it("are dropped by default: no contact, conversation or message", async () => {
      expect((await as(owner, (tx) => listWhatsAppQrNumbers(tx, subAccountId))).map((n) => n.createContacts)).toEqual([false, false]);
      const before = await counts();
      expect(await inbound(samQr, "919811100099", "unk-1")).toBeNull();
      // The worker then reports a file for it: nothing to put it on.
      await run((tx) => tx.execute(sql`select app.set_inbound_media(${samQr}::uuid, 'unk-1', '{"kind":"audio","mimeType":"audio/ogg","raw":"x"}'::jsonb)`));
      expect(await counts()).toEqual(before);
    });

    it("a contact saved with 10 digits and an email still gets their message, unchanged; an exact number wins", async () => {
      const saved = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Tara", email: "tara@example.com", phone: "+919811100077" }))).id;
      await t.admin.update(contacts).set({ phone: "9811100077" }).where(eq(contacts.id, saved));
      const before = await counts();
      expect(await inbound(samQr, "+919811100077", "known-1")).not.toBeNull();
      expect(await counts()).toEqual({ c: before.c, v: before.v + 1, m: before.m + 1 });
      expect((await t.admin.select().from(conversations).where(eq(conversations.contactId, saved)))[0]).toMatchObject({ whatsappQrChannelId: samQr });
      expect((await t.admin.select().from(contacts).where(eq(contacts.id, saved)))[0]).toMatchObject({ firstName: "Tara", email: "tara@example.com", phone: "9811100077" });

      const [exact] = await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Exact", phone: "+91 98111 00077" }).returning();
      expect(await inbound(samQr, "919811100077", "known-2")).not.toBeNull();
      expect(await t.admin.select().from(conversations).where(eq(conversations.contactId, exact!.id))).toHaveLength(1);
    });

    it("the number's owner or an admin turns it on; new senders become contacts and the worker's state stays", async () => {
      await expect(as(priya, (tx) => setWhatsAppQrCreateContacts(tx, samQr, true))).rejects.toThrow("owner or an admin");
      await expect(as(sam, (tx) => setWhatsAppQrCreateContacts(tx, shared, true))).rejects.toThrow("owner or an admin");
      const before = await settingsOf(samQr);
      await as(sam, (tx) => setWhatsAppQrCreateContacts(tx, samQr, true));
      expect(await settingsOf(samQr)).toEqual({ ...before, createContacts: true });
      await link(samQr, "+919000000002");
      expect(await settingsOf(samQr)).toMatchObject({ status: "connected", createContacts: true });

      expect(await inbound(samQr, "919811100099", "unk-2")).not.toBeNull();
      const [made] = await t.admin.select().from(contacts).where(eq(contacts.phone, "+919811100099"));
      expect(made).toMatchObject({ firstName: "Unknown", lastName: "Person", source: "WhatsApp" });
      expect(await t.admin.select().from(conversations).where(eq(conversations.contactId, made!.id))).toHaveLength(1);
      // Per number: the shared line still drops them.
      expect(await inbound(shared, "919811100098", "unk-3")).toBeNull();
      await as(owner, (tx) => setWhatsAppQrCreateContacts(tx, samQr, false));
      expect(await inbound(samQr, "919811100098", "unk-4")).toBeNull();
    });

    it("the official WhatsApp API still adds new senders", async () => {
      const [api] = await t.admin.insert(messagingChannels).values({ agencyId, subAccountId, kind: "whatsapp", address: "+919000000050", encryptedSecret: "x" }).returning();
      expect(await inbound(api!.id, "919811100097", "api-1")).not.toBeNull();
      expect(await t.admin.select().from(contacts).where(eq(contacts.phone, "+919811100097"))).toHaveLength(1);
      await t.admin.delete(messagingChannels).where(eq(messagingChannels.id, api!.id));
    });
  });

  it("falls back to the default when the chosen number is down or the send fails", async () => {
    const kiran = await contactWithThread("Kiran", "+919800000005", sam);
    down.add(samQr);
    try {
      expect(await send(owner, kiran.conv, "Fallback please")).toBe("sent");
      expect(lastSend().channel).toBe(shared);
      expect(await usedChannel(kiran.conv)).toBe(shared);
      // Sam's number shows the error; the thread sticks to the number that worked.
      expect((await as(owner, (tx) => listWhatsAppQrNumbers(tx, subAccountId))).find((n) => n.id === samQr)!.lastError).toBeTruthy();
      expect((await as(owner, (tx) => getConversation(tx, subAccountId, kiran.conv)))!.whatsappQrChannelId).toBe(shared);

      // A number the worker says is disconnected isn't tried: the default goes straight away.
      await run((tx) => tx.execute(sql`select app.wa_qr_set_state(${samQr}::uuid, 'connecting', null, null)`));
      const before = sends.length;
      const lalit = await contactWithThread("Lalit", "+919800000006", sam);
      expect(await send(owner, lalit.conv, "Hi Lalit")).toBe("sent");
      expect(sends.length).toBe(before + 1);
      expect(lastSend().channel).toBe(shared);

      // Both down: it fails and says to scan again.
      down.add(shared);
      expect(await send(owner, lalit.conv, "Nothing works")).toBe("failed");
      expect((await as(owner, (tx) => getConversation(tx, subAccountId, lalit.conv)))!.messages.at(-1)!.error).toMatch(/scan/i);
    } finally {
      down.clear();
      await link(samQr, "+919000000002");
    }
  });

  it("booking confirmations go from the booked team member's number", async () => {
    const calendarId = await as(owner, (tx) => createCalendar(tx, scope(), "Consultation"));
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
    const allDay = [{ start: "00:00", end: "23:45" }];
    await as(owner, (tx) =>
      updateCalendar(tx, subAccountId, calendarId, {
        ...cal,
        minNoticeMinutes: 0,
        bufferMinutes: 0,
        slotIntervalMinutes: 15,
        weeklyHours: { mon: allDay, tue: allDay, wed: allDay, thu: allDay, fri: allDay, sat: allDay, sun: allDay },
      }),
    );
    await as(owner, (tx) => updateCalendarNotifications(tx, subAccountId, calendarId, { whatsapp: "qr", confirmation: true, reminders: [] }));
    const pub = (await withAnon(t.admin, (tx) => getPublicCalendar(tx, calendarId)))!;
    const busy = await withAnon(t.admin, (tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 40 * 86_400_000)));
    const slot = [...availableSlots(pub, busy).values()].flat()[4]!;
    const { appointmentId } = await withAnon(t.admin, (tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Omkar", email: "omkar@example.com", phone: "+919800000007", notes: "" }));
    await t.admin.update(appointments).set({ assignedUserId: sam }).where(eq(appointments.id, appointmentId));

    const r = await runAppointmentReminders(run, { fetch: worker });
    expect(r.sent).toBeGreaterThanOrEqual(1);
    expect(sends.filter((s) => s.to === "+919800000007").map((s) => s.channel)).toEqual([samQr]);
  });

  it("automation steps send from a chosen number or the contact owner's number", async () => {
    const wf = await as(owner, (tx) => createWorkflow(tx, scope(), "Hot lead"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, wf, {
        name: "Hot lead",
        trigger: { type: "tag_added", tag: "hot" },
        steps: [
          { id: "a", type: "send_whatsapp", channel: "qr", body: "From the clinic line", qrFrom: shared },
          { id: "b", type: "send_whatsapp", channel: "qr", body: "From your rep", qrFrom: "owner" },
        ],
      }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    // The contact owner is Sam, but the thread sticks to the shared line: "owner" still picks Sam's number.
    const dev = await contactWithThread("Dev", "+919800000008", sam);
    await t.admin.update(conversations).set({ whatsappQrChannelId: shared }).where(eq(conversations.id, dev.conv));
    await as(owner, (tx) => tx.execute(sql`update public.contacts set tags = array['hot'] where id = ${dev.contactId}::uuid`));
    expect(await runDueWorkflows(run, { fetch: worker })).toMatchObject({ completed: 1 });
    expect(sends.filter((s) => s.to === "+919800000008").map((s) => [s.channel, s.text])).toEqual([
      [shared, "From the clinic line"],
      [samQr, "From your rep"],
    ]);
  });

  it("automation steps can send from the booked closer's number", async () => {
    // A calendar the owner (no number) owns; its bookings go to Sam as the closer.
    const calendarId = await as(owner, (tx) => createCalendar(tx, scope(), "Strategy call"));
    const cal = (await as(owner, (tx) => getCalendar(tx, subAccountId, calendarId)))!;
    const allDay = [{ start: "00:00", end: "23:45" }];
    await as(owner, (tx) =>
      updateCalendar(tx, subAccountId, calendarId, {
        ...cal,
        minNoticeMinutes: 0,
        bufferMinutes: 0,
        slotIntervalMinutes: 15,
        weeklyHours: { mon: allDay, tue: allDay, wed: allDay, thu: allDay, fri: allDay, sat: allDay, sun: allDay },
      }),
    );
    const step = (body: string) => ({ id: "a", type: "send_whatsapp" as const, channel: "qr" as const, body, qrFrom: "closer" as const });
    const booked = await as(owner, (tx) => createWorkflow(tx, scope(), "Call booked"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, booked, { name: "Call booked", trigger: { type: "appointment_booked", calendarId, calendarIds: [] }, steps: [step("From your closer")] }));
    const followUp = await as(owner, (tx) => createWorkflow(tx, scope(), "Follow up"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, followUp, { name: "Follow up", trigger: { type: "tag_added", tag: "follow-up" }, steps: [step("Still with you")] }));
    for (const wf of [booked, followUp]) await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));

    const pub = (await withAnon(t.admin, (tx) => getPublicCalendar(tx, calendarId)))!;
    const busy = await withAnon(t.admin, (tx) => getBusyTimes(tx, calendarId, new Date(), new Date(Date.now() + 40 * 86_400_000)));
    const slot = [...availableSlots(pub, busy).values()].flat()[6]!;
    const { appointmentId } = await withAnon(t.admin, (tx) => bookAppointment(tx, calendarId, { startsAt: slot.toISOString(), name: "Kiran", email: "kiran@example.com", phone: "+919800000031", notes: "" }));
    await t.admin.update(appointments).set({ assignedUserId: sam }).where(eq(appointments.id, appointmentId));
    const [kiran] = await t.admin.execute<{ id: string }>(sql`select contact_id as id from public.appointments where id = ${appointmentId}::uuid`);
    // Priya owns the contact (no number of hers) and the thread sticks to the shared line: the closer still sends.
    await as(owner, (tx) => setContactOwner(tx, subAccountId, kiran!.id, priya));
    const conv = await as(owner, (tx) => openConversation(tx, scope(), kiran!.id));
    await t.admin.update(conversations).set({ whatsappQrChannelId: shared }).where(eq(conversations.id, conv));
    expect(await runDueWorkflows(run, { fetch: worker })).toMatchObject({ completed: 1 });
    expect(sends.filter((s) => s.to === "+919800000031").map((s) => [s.channel, s.text])).toEqual([[samQr, "From your closer"]]);

    // Not started by a booking: the contact's next upcoming appointment gives the closer.
    await as(owner, (tx) => tx.execute(sql`update public.contacts set tags = array['follow-up'] where id = ${kiran!.id}::uuid`));
    // No appointment at all: the contact owner's number (Sam), not the thread's shared line.
    const ravi = await contactWithThread("Ravi", "+919800000032", sam);
    await t.admin.update(conversations).set({ whatsappQrChannelId: shared }).where(eq(conversations.id, ravi.conv));
    await as(owner, (tx) => tx.execute(sql`update public.contacts set tags = array['follow-up'] where id = ${ravi.contactId}::uuid`));
    expect(await runDueWorkflows(run, { fetch: worker })).toMatchObject({ completed: 2 });
    expect(sends.filter((s) => s.text === "Still with you").map((s) => [s.to, s.channel]).sort()).toEqual([
      ["+919800000031", samQr],
      ["+919800000032", samQr],
    ]);
  });

  it("WhatsApps a team member's own phone from the default line, with no message stored", async () => {
    const messageCount = async () => (await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.messages`))[0]!.n;
    const before = await messageCount();
    const ok = await run((tx) => sendTeamWhatsApp(tx, { subAccountId, phone: "+91 98111 12222", text: "  New booking: Kiran at 4pm  " }, { fetch: worker }));
    expect(ok).toMatchObject({ status: "sent", channelId: shared });
    expect(lastSend()).toEqual({ channel: shared, to: "+919811112222", text: "New booking: Kiran at 4pm" });
    expect(await messageCount()).toBe(before);

    // Skipped (nothing sent): no number on the profile, a non-number, an empty text.
    const count = sends.length;
    for (const phone of [null, "", "  ", "abc", "12345", "1203630@g.us"]) {
      expect(await run((tx) => sendTeamWhatsApp(tx, { subAccountId, phone, text: "Hi" }, { fetch: worker }))).toMatchObject({ status: "skipped", reason: "no_number" });
    }
    expect(await run((tx) => sendTeamWhatsApp(tx, { subAccountId, phone: "+919811112222", text: " " }, { fetch: worker }))).toMatchObject({ status: "skipped", reason: "empty" });
    expect(await run((tx) => sendTeamWhatsApp(tx, { subAccountId, phone: "+919811112222", text: "Hi" }, { fetch: worker, env: {} }))).toMatchObject({ status: "skipped", reason: "not_configured" });
    // An account with no WhatsApp (QR) line, and one whose default isn't linked.
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other Clinic" }));
    expect(await run((tx) => sendTeamWhatsApp(tx, { subAccountId: other, phone: "+919811112222", text: "Hi" }, { fetch: worker }))).toMatchObject({ status: "skipped", reason: "no_line" });
    await t.admin.execute(sql`insert into public.messaging_channels (agency_id, sub_account_id, kind, address, settings, encrypted_secret) values (${agencyId}::uuid, ${other}::uuid, 'whatsapp_qr', 'Not linked yet', '{"status":"disconnected"}', 'x')`);
    expect(await run((tx) => sendTeamWhatsApp(tx, { subAccountId: other, phone: "+919811112222", text: "Hi" }, { fetch: worker }))).toMatchObject({ status: "skipped", reason: "line_down" });
    expect(sends.length).toBe(count);

    // The worker can't send: failed, no other number tried.
    down.add(shared);
    expect(await run((tx) => sendTeamWhatsApp(tx, { subAccountId, phone: "+919811112222", text: "Hi" }, { fetch: worker }))).toMatchObject({ status: "failed", channelId: shared, error: "Not connected" });
    down.delete(shared);
    expect(sends.length).toBe(count);
  });

  it("caps an account at 5 numbers", async () => {
    const extra: string[] = [];
    for (const who of [priya, owner]) extra.push((await as(who, (tx) => createWhatsAppQrChannel(tx, scope(who), { ownerUserId: who })))!);
    // shared + Sam + Priya + owner = 4, plus a fifth line straight in the database.
    const fifth = await t.admin.execute<{ id: string }>(sql`insert into public.messaging_channels (agency_id, sub_account_id, kind, address, settings, encrypted_secret) values (${agencyId}::uuid, ${subAccountId}::uuid, 'whatsapp_qr', 'Not linked yet', '{"status":"connecting"}', 'x') returning id`);
    extra.push(fifth[0]!.id);
    await expect(as(owner, (tx) => createWhatsAppQrChannel(tx, scope(), { ownerUserId: null }))).resolves.toBe(shared); // reuses the shared line
    await expect(t.admin.execute(sql`insert into public.messaging_channels (agency_id, sub_account_id, kind, address, settings, encrypted_secret) values (${agencyId}::uuid, ${subAccountId}::uuid, 'whatsapp_qr', 'Not linked yet', '{}', 'x')`)).rejects.toMatchObject({ cause: { code: "54000" } });
    const stranger2 = await t.createUser("rep6@example.com");
    await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: stranger2, role: "user", modules: ["conversations"] });
    await expect(as(stranger2, (tx) => createWhatsAppQrChannel(tx, scope(stranger2), { ownerUserId: stranger2 }))).rejects.toThrow("up to 5");
    for (const id of extra) await as(owner, (tx) => removeWhatsAppQrChannel(tx, subAccountId, id));
  });

  it("removing the default passes it on; a removed linked number alerts its owner and the admins", async () => {
    const tmp = (await as(priya, (tx) => createWhatsAppQrChannel(tx, scope(priya), { ownerUserId: priya })))!;
    await link(tmp, "+919000000003");
    await as(priya, (tx) => removeWhatsAppQrChannel(tx, subAccountId, tmp));
    // Priya removed it herself: the admins hear about it, Priya doesn't.
    expect((await as(owner, (tx) => listTeamNotifications(tx, subAccountId, owner))).at(0)).toMatchObject({ kind: "whatsapp_qr_unlinked", link: `/s/${subAccountId}/conversations/channels` });
    expect(await as(priya, (tx) => listTeamNotifications(tx, subAccountId, priya))).toEqual([]);

    await as(owner, (tx) => setDefaultWhatsAppQr(tx, subAccountId, samQr));
    expect((await as(owner, (tx) => listWhatsAppQrNumbers(tx, subAccountId))).filter((n) => n.isDefault).map((n) => n.id)).toEqual([samQr]);
    await as(owner, (tx) => setDefaultWhatsAppQr(tx, subAccountId, shared));
  });

  it("a number logged out or down for 15 minutes alerts its owner and the admins, in the app and by email", async () => {
    await t.admin.delete(teamNotifications);
    // Logged out on the phone: straight away.
    await run((tx) => tx.execute(sql`select app.wa_qr_set_state(${samQr}::uuid, 'disconnected', null, 'Logged out from the phone')`));
    const forSam = await as(sam, (tx) => listTeamNotifications(tx, subAccountId, sam));
    expect(forSam).toHaveLength(1);
    expect(forSam[0]!.body).toContain("+919000000002");
    expect((await as(owner, (tx) => listTeamNotifications(tx, subAccountId, owner))).length).toBe(1);
    // Priya (not an admin, not the owner) gets nothing, and can't read Sam's.
    expect(await as(priya, (tx) => listTeamNotifications(tx, subAccountId, sam))).toEqual([]);

    const mails: { to: string; subject: string; text: string }[] = [];
    const r = await runTeamAlerts(run, { send: async (m) => void mails.push(m), origin: "https://app.test" });
    expect(r.emailed).toBe(2);
    expect(mails.map((m) => m.to).sort()).toEqual(["owner@example.com", "sam@example.com"]);
    expect(mails[0]!.text).toContain(`https://app.test/s/${subAccountId}/conversations/channels`);
    expect((await runTeamAlerts(run, { send: async (m) => void mails.push(m), origin: null })).emailed).toBe(0); // once each

    await as(sam, (tx) => markTeamNotificationRead(tx, subAccountId, forSam[0]!.id));
    expect(await as(sam, (tx) => listTeamNotifications(tx, subAccountId, sam))).toEqual([]);

    // Reconnected, then dropped without a reason: alerted once it's been down for the set time.
    await link(samQr, "+919000000002");
    await run((tx) => tx.execute(sql`select app.wa_qr_set_state(${samQr}::uuid, 'connecting', null, null)`));
    expect((await runTeamAlerts(run, { send: async () => {}, origin: null })).alerted).toBe(0);
    await t.admin.execute(sql`update public.messaging_channels set settings = settings || jsonb_build_object('downSince', now() - interval '16 minutes') where id = ${samQr}::uuid`);
    expect((await runTeamAlerts(run, { send: async () => {}, origin: null })).alerted).toBe(2); // Sam and the owner
    expect((await runTeamAlerts(run, { send: async () => {}, origin: null })).alerted).toBe(0); // once per outage
    await link(samQr, "+919000000002");
  });

  it("messages and threads keep their history when a number is removed", async () => {
    const tmp = (await as(priya, (tx) => createWhatsAppQrChannel(tx, scope(priya), { ownerUserId: priya })))!;
    await link(tmp, "+919000000004");
    const zoya = await contactWithThread("Zoya", "+919800000009", priya);
    expect(await send(priya, zoya.conv, "Hi Zoya")).toBe("sent");
    expect(lastSend().channel).toBe(tmp);
    await as(owner, (tx) => removeWhatsAppQrChannel(tx, subAccountId, tmp));
    const thread = (await as(owner, (tx) => getConversation(tx, subAccountId, zoya.conv)))!;
    expect(thread.whatsappQrChannelId).toBeNull();
    expect(thread.messages.at(-1)).toMatchObject({ body: "Hi Zoya", status: "sent", messagingChannelId: null });
    expect((await t.admin.select().from(messages).where(eq(messages.conversationId, zoya.conv))).length).toBe(1);
  });
});
