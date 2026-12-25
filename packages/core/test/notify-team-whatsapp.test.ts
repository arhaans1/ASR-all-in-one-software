import { appointments, messagingChannels, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCalendar,
  createContact,
  createSubAccount,
  createWorkflow,
  encryptSecret,
  NOTIFY_WHATSAPP_DEFAULTS,
  recipientFields,
  runDueWorkflows,
  saveWorkflow,
  setTeamMemberPhone,
  setWorkflowStatus,
  teamPhone,
  teamPhones,
  templateText,
  workflowProgress,
  type WorkflowStep,
} from "../src";

/** "Notify team" on WhatsApp (docs/AUTOMATIONS.md): QR and the official API, backup, templates, the 24-hour window. */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";
process.env.WHATSAPP_WORKER_URL = "http://worker.test";
process.env.WHATSAPP_WORKER_SECRET = "0123456789abcdef0123456789abcdef";

let t: TestDb;
let owner: string;
let punith: string;
let asha: string;
let neha: string;
let agencyId: string;
let sub: string;
let shared: string;
let second: string;
let api: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId: sub, userId: owner });
type Notify = Extract<WorkflowStep, { type: "notify_team" }>;
const step = (over: Partial<Notify>): Notify => ({
  id: "n", type: "notify_team", to: "admins", recipients: ["members"], userIds: [punith], emails: "", ...NOTIFY_WHATSAPP_DEFAULTS, channel: "whatsapp", includeLead: false,
  subject: "Booking", body: "Hi {{recipient.first_name | there}}, {{contact.name}} booked.", ...over,
});

type Qr = { channel: string; to: string; text: string };
type Graph = { phoneId: string; to: string; type: string; text?: { body: string }; template?: { name: string; language: { code: string }; components: { type: string; parameters: { text: string }[] }[] } };
let qr: Qr[] = [];
let graph: Graph[] = [];
let emails: { to: string; subject: string; text: string }[] = [];
let graphFails: string | null = null;
let qrFails: string | null = null;
let n = 0;
const fetchMock = (async (url: string | URL, init?: RequestInit) => {
  const u = String(url);
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  n += 1;
  if (u.startsWith("http://worker.test/")) {
    if (qrFails) return new Response(JSON.stringify({ error: qrFails }), { status: 409 });
    qr.push({ channel: u.split("/sessions/")[1]!.split("/")[0]!, to: body.to, text: body.text });
    return new Response(JSON.stringify({ id: `QR${n}` }));
  }
  if (graphFails) return new Response(JSON.stringify({ error: { message: graphFails } }), { status: 400 });
  graph.push({ phoneId: u.split("/").at(-2)!, ...body });
  return new Response(JSON.stringify({ messages: [{ id: `wamid.${n}` }] }));
}) as typeof fetch;

/** Runs one "Notify team" step for a fresh contact and returns the run's log line. */
async function notify(over: Partial<Notify>, before?: (contactId: string) => Promise<void>) {
  const tag = `t${++n}`;
  const wf = await as(owner, (tx) => createWorkflow(tx, scope(), tag));
  await as(owner, (tx) => saveWorkflow(tx, sub, wf, { name: tag, trigger: { type: "tag_added", tag }, steps: [step(over), { id: "after", type: "add_tag", tag: "went-on" }] }));
  await as(owner, (tx) => setWorkflowStatus(tx, sub, wf, "active"));
  const contact = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Kiran", lastName: "Shah", email: `${tag}@example.com` }))).id;
  await before?.(contact);
  await t.admin.execute(sql`update public.contacts set tags = array[${tag}] where id = ${contact}`);
  expect(await runDueWorkflows(run, { fetch: fetchMock, notify: async (m) => (emails.push(m), "id") })).toMatchObject({ completed: 1 });
  // Whatever happened on WhatsApp, the automation carried on.
  const [c] = await t.admin.execute<{ tags: string[] }>(sql`select tags from public.contacts where id = ${contact}`);
  expect(c!.tags).toContain("went-on");
  const events = async () => (await as(owner, (tx) => workflowProgress(tx, wf))).recent;
  const line = (await events()).find((r) => r.detail?.startsWith("Notify team"))!;
  return { contact, wf, kind: line.kind, detail: line.detail!, events };
}
const counts = async () => (await t.admin.execute<{ contacts: number; conversations: number; messages: number }>(sql`select (select count(*)::int from public.contacts) as contacts, (select count(*)::int from public.conversations) as conversations, (select count(*)::int from public.messages) as messages`))[0]!;
const setChannel = (id: string, settings: Record<string, string | boolean>) => t.admin.update(messagingChannels).set({ settings }).where(eq(messagingChannels.id, id));
const setPhone = (userId: string, phone: string) =>
  t.admin.execute(sql`insert into public.user_preferences (user_id, prefs) values (${userId}, ${JSON.stringify({ phone })}::jsonb) on conflict (user_id) do update set prefs = excluded.prefs`);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  punith = await t.createUser("punith@example.com");
  asha = await t.createUser("asha@example.com");
  neha = await t.createUser("neha@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-notify-wa" }));
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  for (const u of [punith, asha, neha]) await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: sub, userId: u, role: "user", modules: ["contacts"] });
  for (const [u, name] of [[punith, "Punith Rao"], [asha, "Asha Nair"], [neha, "Neha Iyer"]] as const) await t.admin.execute(sql`update public.profiles set full_name = ${name} where id = ${u}`);
  await setPhone(punith, "98111 12222");
  await setPhone(asha, "+91 98111 13333");
  const channel = async (kind: string, address: string, settings: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    (await t.admin.insert(messagingChannels).values({ agencyId, subAccountId: sub, kind, address, settings, encryptedSecret: encryptSecret(JSON.stringify({ accessToken: "tok" })), ...extra } as never).returning({ id: messagingChannels.id }))[0]!.id;
  shared = await channel("whatsapp_qr", "+919800000001", { status: "connected", country: "IN" }, { isDefault: true });
  second = await channel("whatsapp_qr", "+919800000002", { status: "connected", country: "IN" }, { ownerUserId: asha });
  api = await channel("whatsapp", "+91 98000 00009", { phoneNumberId: "555" });
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(async () => {
  qr = [];
  graph = [];
  emails = [];
  graphFails = qrFails = null;
  await setChannel(shared, { status: "connected", country: "IN" });
  await setChannel(second, { status: "connected", country: "IN" });
  await setChannel(api, { phoneNumberId: "555" });
  await t.admin.execute(sql`delete from public.team_whatsapp_sends`);
});

describe("Notify team: WhatsApp (QR)", () => {
  it("sends a normal message from the default number, in the recipient's own name, with the lead and a link", async () => {
    const r = await notify({ includeLead: true });
    expect(qr).toEqual([{ channel: shared, to: "+919811112222", text: expect.stringMatching(/^Hi Punith, Kiran Shah booked\.\n\nLead details\nName: Kiran Shah/) }]);
    expect(qr[0]!.text).toContain(`Open the contact: https://crm.example.test/s/${sub}/contacts/${r.contact}`);
    expect(graph).toEqual([]);
    expect(emails).toEqual([]);
    expect([r.kind, r.detail]).toEqual(["step", "Notify team: Booking: WhatsApp sent to 1"]);
  });

  it("sends from the chosen number, and email too with both; each person's own name in both", async () => {
    const r = await notify({ channel: "both", userIds: [punith, asha], whatsappNumber: second });
    expect(qr.map((m) => [m.channel, m.to, m.text.split(",")[0]])).toEqual([[second, "+919811113333", "Hi Asha"], [second, "+919811112222", "Hi Punith"]]);
    expect(emails.map((m) => [m.to, m.text.split(",")[0]]).sort()).toEqual([["asha@example.com", "Hi Asha"], ["punith@example.com", "Hi Punith"]]);
    expect(r.detail).toBe("Notify team: Booking: emailed 2, WhatsApp sent to 2");
  });

  it("doesn't switch numbers or channels by itself when the chosen number is down", async () => {
    await setChannel(second, { status: "disconnected" });
    const r = await notify({ whatsappNumber: second });
    expect([qr, graph]).toEqual([[], []]);
    expect(r.kind).toBe("send_failed");
    expect(r.detail).toBe("Notify team: Booking: couldn't send; WhatsApp not used: WhatsApp (QR) number +919800000002 isn't connected (scan its QR code again)");
    // A number that was removed.
    expect((await notify({ whatsappNumber: "11111111-1111-4111-8111-111111111111" })).detail).toContain("the chosen WhatsApp (QR) number is no longer linked");
  });

  it("names who has no number and carries on with the others", async () => {
    const r = await notify({ userIds: [neha, punith], channel: "both" });
    expect(qr.map((m) => m.to)).toEqual(["+919811112222"]);
    expect(r.kind).toBe("step");
    expect(r.detail).toBe("Notify team: Booking: emailed 2, WhatsApp sent to 1; no WhatsApp to Neha Iyer: no phone number saved");
  });

  it("sends once per phone, however it was typed, with typed numbers after the team", async () => {
    const r = await notify({ recipients: ["members", "phones"], userIds: [punith], phones: "+91 98111 12222, 9811112222; +919811114444" });
    expect(qr.map((m) => [m.to, m.text.split(",")[0]])).toEqual([["+919811112222", "Hi Punith"], ["+919811114444", "Hi there"]]);
    expect(r.detail).toContain("WhatsApp sent to 2; sent once for +91 98111 12222 (same number as Punith Rao), 9811112222 (same number as Punith Rao)");
  });

  it("goes only to the closer the appointment is assigned to", async () => {
    const calendarId = await as(owner, (tx) => createCalendar(tx, scope(), "Call"));
    const startsAt = new Date(Date.now() + 86_400_000);
    const book = (who: string) => async (contactId: string) => {
      await t.admin.insert(appointments).values({ agencyId, subAccountId: sub, calendarId, contactId, startsAt: new Date(startsAt.getTime() + (who === asha ? 7_200_000 : 0)), endsAt: new Date(startsAt.getTime() + 9_000_000), status: "booked", assignedUserId: who });
    };
    await notify({ recipients: ["host"], userIds: [], body: "Hi {{recipient.first_name}}: {{appointment.host_name}}" }, book(punith));
    await notify({ recipients: ["host"], userIds: [], body: "Hi {{recipient.first_name}}: {{appointment.host_name}}" }, book(asha));
    expect(qr.map((m) => [m.to, m.text.split("\n")[0]])).toEqual([["+919811112222", "Hi Punith: Punith Rao"], ["+919811113333", "Hi Asha: Asha Nair"]]);
  });

  it("says when a message went from a number to itself", async () => {
    const r = await notify({ recipients: ["phones"], userIds: [], phones: "+919800000001" });
    expect(qr).toHaveLength(1);
    expect(r.detail).toContain("+919800000001's number is the one it was sent from, so their phone may not ring");
  });

  it("logs a failed send with its reason", async () => {
    qrFails = "That number isn't on WhatsApp.";
    const r = await notify({});
    expect([r.kind, r.detail]).toEqual(["send_failed", "Notify team: Booking: couldn't send; WhatsApp to Punith Rao not sent: That number isn't on WhatsApp"]);
    const [row] = await t.admin.execute<{ status: string; error: string }>(sql`select status, error from public.team_whatsapp_sends`);
    expect(row).toEqual({ status: "failed", error: "That number isn't on WhatsApp" });
  });
});

describe("Notify team: the official WhatsApp API", () => {
  const tpl = { whatsappVia: "api", template: "team_booking", language: "en", params: ["{{recipient.first_name}}", "{{contact.name}}", "{{lead.details}}"] } satisfies Partial<Notify>;

  it("sends the approved template with each person's variables, in one line each", async () => {
    const r = await notify({ ...tpl, userIds: [punith, asha], header: "{{contact.first_name}}", urlButtons: [{ index: 0, param: "x-{{contact.first_name}}" }] });
    expect(qr).toEqual([]);
    expect(graph.map((g) => [g.phoneId, g.to, g.type, g.template!.name, g.template!.language.code])).toEqual([
      ["555", "919811113333", "template", "team_booking", "en"],
      ["555", "919811112222", "template", "team_booking", "en"],
    ]);
    const body = graph[1]!.template!.components.find((c) => c.type === "body")!.parameters.map((p) => p.text);
    expect(body.slice(0, 2)).toEqual(["Punith", "Kiran Shah"]);
    expect(body[2]).toMatch(/^Lead details, Name: Kiran Shah, Email: /);
    expect(body[2]).not.toMatch(/\n/);
    expect(graph[1]!.template!.components.find((c) => c.type === "header")!.parameters[0]!.text).toBe("Kiran");
    expect(r.detail).toBe("Notify team: Booking: WhatsApp sent to 2");
  });

  it("free text goes only within 24 hours of their last message; a reply opens the window and creates no contact", async () => {
    const closed = await notify({ whatsappVia: "api" });
    expect(graph).toEqual([]);
    expect(closed.kind).toBe("send_failed");
    expect(closed.detail).toContain("WhatsApp to Punith Rao not sent: they haven't messaged the official WhatsApp number in the last 24 hours, so it needs an approved template");

    const before = await counts();
    await run((tx) => tx.execute(sql`select app.record_inbound_message(${api}::uuid, '919811112222', 'Punith', 'Hi', 'wamid.reply')`));
    expect(await counts()).toEqual(before);
    await notify({ whatsappVia: "api" });
    expect(graph.map((g) => [g.type, g.text?.body.split("\n")[0]])).toEqual([["text", "Hi Punith, Kiran Shah booked."]]);

    // A day later the window is closed again.
    await t.admin.execute(sql`update public.team_whatsapp_sends set last_inbound_at = now() - interval '25 hours' where last_inbound_at is not null`);
    expect((await notify({ whatsappVia: "api" })).detail).toContain("needs an approved template");
  });

  it("uses the other kind only when it's picked as the backup", async () => {
    await t.admin.execute(sql`update public.messaging_channels set settings = '{"phoneNumberId":"555","registration":"pending"}' where id = ${api}`);
    const without = await notify(tpl);
    expect([qr, graph]).toEqual([[], []]);
    expect(without.detail).toContain("WhatsApp not used: the official WhatsApp API number isn't registered with WhatsApp yet");
    const withBackup = await notify({ ...tpl, whatsappBackup: "qr", whatsappNumber: second });
    expect(qr.map((m) => m.channel)).toEqual([second]);
    expect(withBackup.kind).toBe("step");
    expect(withBackup.detail).toContain("through the backup (WhatsApp (QR)) to Punith Rao");
  });

  it("tries the backup when a send fails, and gives both reasons when that fails too", async () => {
    graphFails = "Template name does not exist";
    expect((await notify({ ...tpl, whatsappBackup: "qr" })).detail).toContain("WhatsApp sent to 1; through the backup");
    expect(qr).toHaveLength(1);
    qrFails = "Not connected";
    expect((await notify({ ...tpl, whatsappBackup: "qr" })).detail).toContain("Template name does not exist; backup: Not connected");
    // From QR to the API.
    graphFails = null;
    await notify({ ...tpl, whatsappVia: "qr", whatsappBackup: "api" });
    expect(graph.map((g) => g.template?.name)).toEqual(["team_booking"]);
  });

  it("adds WhatsApp's later refusal to the run's log", async () => {
    const r = await notify(tpl);
    const [row] = await t.admin.execute<{ provider_message_id: string }>(sql`select provider_message_id from public.team_whatsapp_sends where status = 'sent'`);
    const status = (s: string, error?: string) => run((tx) => tx.execute(sql`select app.update_message_status('whatsapp', ${row!.provider_message_id}, ${s}, ${error ?? null})`));
    await status("delivered");
    await status("sent");
    expect((await t.admin.execute<{ status: string }>(sql`select status from public.team_whatsapp_sends`))[0]!.status).toBe("delivered");
    await status("failed", "Message undeliverable");
    await status("failed", "Message undeliverable");
    const late = (await r.events()).filter((e) => e.detail?.includes("wasn't delivered"));
    expect(late.map((e) => [e.kind, e.detail])).toEqual([["send_failed", "Notify team: WhatsApp to Punith Rao wasn't delivered: Message undeliverable"]]);
  });
});

describe("Notify team stays out of Conversations", () => {
  it("creates no contact, conversation or message, for sends and for a teammate's reply on either channel", async () => {
    const start = await counts();
    await notify({ userIds: [punith, asha], recipients: ["members", "phones"], phones: "+919811114444" });
    await notify({ whatsappVia: "api", template: "team_booking", params: [] });
    // Only the two leads made for the runs.
    expect(await counts()).toEqual({ ...start, contacts: start.contacts + 2 });
    await setChannel(shared, { status: "connected", createContacts: true });
    await run((tx) => tx.execute(sql`select app.record_inbound_message(${shared}::uuid, '919811114444', 'Someone', 'ok', 'IN1')`));
    await run((tx) => tx.execute(sql`select app.record_inbound_message(${api}::uuid, '919811112222', 'Punith', 'ok', 'IN2')`));
    expect(await counts()).toEqual({ ...start, contacts: start.contacts + 2 });
    // Someone who was never notified is a new lead as before; so is a teammate who is a contact.
    await run((tx) => tx.execute(sql`select app.record_inbound_message(${api}::uuid, '919811119999', 'New Lead', 'hello', 'IN3')`));
    await as(owner, (tx) => createContact(tx, scope(), { firstName: "Punith", phone: "+919811112222" }));
    await run((tx) => tx.execute(sql`select app.record_inbound_message(${api}::uuid, '919811112222', 'Punith', 'as a customer', 'IN4')`));
    const now = await counts();
    expect([now.contacts, now.messages]).toEqual([start.contacts + 4, start.messages + 2]);
  });
});

describe("team phone numbers", () => {
  it("admins see who has none, and add or change them; others can't", async () => {
    const before = await as(owner, (tx) => teamPhones(tx, agencyId, sub));
    expect(before.get(neha)).toEqual({ userId: neha, hasPhone: false, phone: null, canEdit: true, sameAs: [] });
    expect(before.get(punith)).toMatchObject({ hasPhone: true, phone: "98111 12222" });
    await setPhone(asha, "98000 00002");
    expect((await as(owner, (tx) => teamPhones(tx, agencyId, sub))).get(asha)!.sameAs).toEqual([second]);
    await setPhone(asha, "+91 98111 13333");
    expect(await as(owner, (tx) => setTeamMemberPhone(tx, { agencyId, subAccountId: sub }, neha, "98111 15555"))).toBe("+919811115555");
    expect((await as(owner, (tx) => teamPhones(tx, agencyId, sub))).get(neha)).toMatchObject({ hasPhone: true, phone: "+919811115555" });
    await expect(as(owner, (tx) => setTeamMemberPhone(tx, { agencyId, subAccountId: sub }, neha, "12"))).rejects.toThrow("country code");
    await as(owner, (tx) => setTeamMemberPhone(tx, { agencyId, subAccountId: sub }, neha, ""));
    expect((await as(owner, (tx) => teamPhones(tx, agencyId, sub))).get(neha)!.hasPhone).toBe(false);
    expect((await as(punith, (tx) => teamPhones(tx, agencyId, sub))).size).toBe(0);
    await expect(as(punith, (tx) => setTeamMemberPhone(tx, { agencyId, subAccountId: sub }, neha, "98111 15555"))).rejects.toThrow("isn't on this team");
  });

  it("reads numbers and names", () => {
    expect(["98111 12222", "+91 98111-12222", "919811112222", "09811112222"].map((v) => teamPhone(v))).toEqual(Array(4).fill("+919811112222"));
    expect(teamPhone("050 123 4567", "AE")).toBe("+971501234567");
    expect([teamPhone(""), teamPhone("call me"), teamPhone("12345")]).toEqual([null, null, null]);
    expect(recipientFields({ name: "Punith Rao" }).first_name).toBe("Punith");
    expect(recipientFields({ name: "punith@example.com" }).first_name).toBe("");
    expect(recipientFields(null).first_name).toBe("");
    expect(templateText("Lead details\nName: A\n\nAnswers:\nBudget:\t5")).toBe("Lead details, Name: A, Answers: Budget: 5");
  });
});
