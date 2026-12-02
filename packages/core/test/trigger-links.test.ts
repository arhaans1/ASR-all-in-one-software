import { contactNotes, contacts, triggerLinkClicks, withService, withUser, workflowEnrollments, workflows, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  clickTriggerLink,
  connectEmailChannel,
  createAgency,
  createContact,
  createSubAccount,
  createTriggerLink,
  createWorkflow,
  deleteTriggerLink,
  fillTriggerLinks,
  listTriggerLinks,
  runDateTriggers,
  runDueWorkflows,
  saveWorkflow,
  setWorkflowStatus,
  triggerLinkToken,
  verifyTriggerLinkToken,
  type MailMessage,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const mails: MailMessage[] = [];
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async (m) => (mails.push(m), { messageId: `<${mails.length}@t>` }) });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await as(owner, (tx) => connectEmailChannel(tx, { agencyId, subAccountId, userId: owner }, { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("trigger links", () => {
  it("signs each contact's link; tampered or unsigned-contact tokens are handled", () => {
    const link = "11111111-1111-4111-8111-111111111111";
    const contact = "22222222-2222-4222-8222-222222222222";
    const token = triggerLinkToken(link, contact);
    expect(verifyTriggerLinkToken(token)).toEqual({ linkId: link, contactId: contact });
    expect(verifyTriggerLinkToken(token.slice(0, -1) + (token.endsWith("x") ? "y" : "x"))).toBeNull();
    expect(verifyTriggerLinkToken(token.replace(contact, "33333333-3333-4333-8333-333333333333"))).toBeNull(); // can't swap in another contact
    expect(verifyTriggerLinkToken(triggerLinkToken(link, null))).toEqual({ linkId: link, contactId: null });
    expect(fillTriggerLinks("Book: {{trigger_link.book}} / {{ trigger_link.nope }}", new Map([["book", link]]), contact, "https://crm.example.test")).toBe(
      `Book: https://crm.example.test/l/${token} / `,
    );
  });

  it("are created by admins with a unique merge-tag name and a real address", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    await expect(as(owner, (tx) => createTriggerLink(tx, scope, { name: "x", destinationUrl: "javascript:alert(1)" }))).rejects.toThrow("https://");
    const l = await as(owner, (tx) => createTriggerLink(tx, scope, { name: "Book a Call!", destinationUrl: "https://smile.example.com/book" }));
    expect(l.slug).toBe("book-a-call");
    await expect(as(owner, (tx) => createTriggerLink(tx, scope, { name: "Book a call", destinationUrl: "https://smile.example.com/b" }))).rejects.toThrow("already a link");
    const temp = await as(owner, (tx) => createTriggerLink(tx, scope, { name: "Temp", destinationUrl: "https://example.com" }));
    await as(owner, (tx) => deleteTriggerLink(tx, subAccountId, temp.id));
    expect((await as(owner, (tx) => listTriggerLinks(tx, subAccountId))).map((x) => x.slug)).toEqual(["book-a-call"]);
  });

  it("go into messages per contact; a click is recorded, noted once a day, starts workflows and redirects", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const [link] = await as(owner, (tx) => listTriggerLinks(tx, subAccountId));
    // Workflow 1: emails the link. Workflow 2: starts when that link is clicked.
    const mailer = await as(owner, (tx) => createWorkflow(tx, scope, "Send link"));
    await as(owner, (tx) =>
      saveWorkflow(tx, subAccountId, mailer, { name: "Send link", trigger: { type: "tag_added", tag: "send-link" }, steps: [{ id: "m", type: "send_email", subject: "Book now", body: "Pick a time: {{trigger_link.book-a-call}}" }] }),
    );
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, mailer, "active"));
    const onClick = await as(owner, (tx) => createWorkflow(tx, scope, "Clicked"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, onClick, { name: "Clicked", trigger: { type: "trigger_link_clicked", linkId: link!.id }, steps: [{ id: "t", type: "add_tag", tag: "hot-lead" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, onClick, "active"));

    const c = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Priya", email: "priya@example.com", tags: ["send-link"] }))).id;
    await runDueWorkflows(run, { transport });
    const body = String(mails.at(-1)!.text);
    const url = body.match(/https:\/\/crm\.example\.test\/l\/(\S+)/)!;
    expect(verifyTriggerLinkToken(url[1]!)).toEqual({ linkId: link!.id, contactId: c });

    expect(await run((tx) => clickTriggerLink(tx, url[1]!))).toBe("https://smile.example.com/book");
    expect(await run((tx) => clickTriggerLink(tx, url[1]!))).toBe("https://smile.example.com/book"); // clicked twice
    expect(await run((tx) => clickTriggerLink(tx, url[1]!.slice(0, -2) + "zz"))).toBeNull();
    const clicks = await t.admin.select().from(triggerLinkClicks).where(eq(triggerLinkClicks.linkId, link!.id));
    expect(clicks.map((k) => k.contactId)).toEqual([c, c]);
    const notes = await t.admin.select({ body: contactNotes.body }).from(contactNotes).where(eq(contactNotes.contactId, c));
    expect(notes.filter((n) => n.body.startsWith("Clicked the link")).map((n) => n.body)).toEqual(['Clicked the link "Book a Call!"']);
    await runDueWorkflows(run, { transport });
    expect((await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, c)))[0]!.tags).toContain("hot-lead");
    expect((await as(owner, (tx) => listTriggerLinks(tx, subAccountId)))[0]).toMatchObject({ clicks: 2, people: 1 });

    // A link without a contact (shared on a page) still counts and redirects, but starts nothing.
    expect(await run((tx) => clickTriggerLink(tx, triggerLinkToken(link!.id, null)))).toBe("https://smile.example.com/book");
    expect((await as(owner, (tx) => listTriggerLinks(tx, subAccountId)))[0]).toMatchObject({ clicks: 3, people: 1 });
  });
});

describe("date reminders", () => {
  it("enroll contacts whose date field is due, once a day, at the chosen hour", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const today = (await t.admin.execute<{ d: string; tomorrow: string; y: number }>(sql`select to_char((now() at time zone 'Asia/Kolkata')::date, 'YYYY-MM-DD') as d, to_char((now() at time zone 'Asia/Kolkata')::date + 1, 'YYYY-MM-DD') as tomorrow`))[0]!;
    const mk = async (name: string, field: Record<string, string>) => {
      const id = (await as(owner, (tx) => createContact(tx, scope, { firstName: name, email: `${name.toLowerCase()}@example.com` }))).id;
      await t.admin.update(contacts).set({ customFields: field }).where(eq(contacts.id, id));
      return id;
    };
    const birthdayToday = await mk("Bday", { birthday: `1990-${today.d.slice(5)}` }); // same day, another year
    await mk("NotToday", { birthday: "1990-01-01" === `1990-${today.d.slice(5)}` ? "1990-01-02" : "1990-01-01" });
    const renewTomorrow = await mk("Renewal", { renewal: today.tomorrow });

    const birthday = await as(owner, (tx) => createWorkflow(tx, scope, "Happy birthday"));
    await expect(as(owner, (tx) => saveWorkflow(tx, subAccountId, birthday, { name: "x", trigger: { type: "date_reminder", field: "", offsetDays: 0, annual: true, hour: 0 }, steps: [] }))).rejects.toThrow("date field");
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, birthday, { name: "Happy birthday", trigger: { type: "date_reminder", field: "birthday", offsetDays: 0, annual: true, hour: 0 }, steps: [{ id: "t", type: "add_tag", tag: "birthday-sent" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, birthday, "active"));
    const renewal = await as(owner, (tx) => createWorkflow(tx, scope, "Renewal reminder"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, renewal, { name: "Renewal reminder", trigger: { type: "date_reminder", field: "renewal", offsetDays: -1, annual: false, hour: 0 }, steps: [{ id: "t", type: "add_tag", tag: "renewal-due" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, renewal, "active"));
    // A workflow whose hour hasn't come yet today does nothing yet (hour 23 → only from 23:00).
    const late = await as(owner, (tx) => createWorkflow(tx, scope, "Late"));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, late, { name: "Late", trigger: { type: "date_reminder", field: "birthday", offsetDays: 0, annual: true, hour: 23 }, steps: [{ id: "t", type: "add_tag", tag: "late" }] }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, late, "active"));
    const hourNow = (await t.admin.execute<{ h: number }>(sql`select extract(hour from now() at time zone 'Asia/Kolkata')::int as h`))[0]!.h;

    const n = await runDateTriggers(run);
    expect(n).toBe(hourNow >= 23 ? 3 : 2);
    expect(await runDateTriggers(run)).toBe(0); // not twice in a day
    const enrolled = async (wf: string) => (await t.admin.select({ c: workflowEnrollments.contactId }).from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf))).map((r) => r.c);
    expect(await enrolled(birthday)).toEqual([birthdayToday]);
    expect(await enrolled(renewal)).toEqual([renewTomorrow]); // the day before its date
    const [w] = await t.admin.select({ d: workflows.dateCheckedOn }).from(workflows).where(and(eq(workflows.id, birthday)));
    expect(w!.d).toBe(today.d);
    await runDueWorkflows(run, { transport });
    expect((await t.admin.select({ tags: contacts.tags }).from(contacts).where(eq(contacts.id, birthdayToday)))[0]!.tags).toContain("birthday-sent");
  });
});
