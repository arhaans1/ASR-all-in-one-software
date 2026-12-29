import { appointments, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createCalendar, createContact, createForm, createSubAccount, createWorkflow, NOTIFY_WHATSAPP_DEFAULTS, runDueWorkflows, saveWorkflow, setWorkflowStatus, workflowInput, workflowProgress, type WorkflowStep } from "../src";

/** "Notify team" (docs/AUTOMATIONS-MCP.md, notify_team): any mix of recipients, one message each, the lead's details. */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let closer: string;
let rep: string;
let noEmail: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const notify = (over: Partial<Extract<WorkflowStep, { type: "notify_team" }>>): WorkflowStep => ({
  id: "n", type: "notify_team", to: "admins", userIds: [], emails: "", channel: "email", ...NOTIFY_WHATSAPP_DEFAULTS, includeLead: false, subject: "Hot lead: {{contact.first_name}}", body: "{{contact.name}} is in.", ...over,
});
async function start(name: string, tag: string, steps: WorkflowStep[]) {
  const wf = await as(owner, (tx) => createWorkflow(tx, scope(), name));
  await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger: { type: "tag_added", tag }, steps }));
  await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
  return wf;
}
const log = async (wf: string) => (await as(owner, (tx) => workflowProgress(tx, wf))).recent.map((r) => r.detail);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  closer = await t.createUser("closer@example.com");
  rep = await t.createUser("rep@example.com");
  noEmail = await t.createUser("neha@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-notify" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  for (const u of [closer, rep, noEmail]) await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: u, role: "user", modules: ["contacts"] });
  // "The account's admins" are the account's own; the agency's owner is one here because they're on its team.
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId: owner, role: "admin", modules: [] });
  await t.admin.execute(sql`update public.profiles set email = null, full_name = 'Neha' where id = ${noEmail}`);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Notify team", () => {
  it("tells admins, the appointment's host, the contact's owner, chosen members and typed emails: one message each, with the lead's details", async () => {
    const wf = await start("Hot lead", "hot", [
      notify({
        recipients: ["admins", "host", "owner", "members", "emails"],
        userIds: [rep, outsider],
        emails: "OWNER@example.com, extra@smile.in, not-an-email",
        includeLead: true,
        body: "{{contact.name}} booked {{appointment.calendar_name}} on {{appointment.date}} at {{appointment.time}} with {{appointment.host_name}}: {{appointment.meeting_link}}\n{{form.answers}}",
      }),
    ]);
    const calendarId = await as(owner, (tx) => createCalendar(tx, scope(), "Strategy call"));
    const formId = await as(owner, (tx) => createForm(tx, scope(), "Enquiry"));
    const contact = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Asha", lastName: "Rao", email: "asha@example.com", phone: "+919876543210" }))).id;
    await t.admin.execute(sql`update public.contacts set owner_user_id = ${noEmail} where id = ${contact}`);
    const startsAt = new Date("2027-01-05T05:00:00Z"); // 10:30 am in India
    await t.admin.insert(appointments).values({ agencyId, subAccountId, calendarId, contactId: contact, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: "booked", assignedUserId: closer, meetingUrl: "https://meet.example.test/abc" });
    await t.admin.execute(sql`insert into public.form_submissions (agency_id, sub_account_id, form_id, contact_id, answers)
      values (${agencyId}, ${subAccountId}, ${formId}, ${contact}, ${JSON.stringify([{ label: "Budget", value: "₹50,000" }, { label: "Goal", value: "Whiter teeth" }])}::jsonb)`);
    await t.admin.execute(sql`update public.contacts set tags = array['hot'] where id = ${contact}`);

    const sent: { to: string; subject: string; text: string }[] = [];
    expect(await runDueWorkflows(run, { notify: async (m) => (sent.push(m), "id") })).toMatchObject({ completed: 1 });
    expect(sent.map((m) => m.to).sort()).toEqual(["closer@example.com", "extra@smile.in", "owner@example.com", "rep@example.com"]);
    const text = sent[0]!.text;
    expect(sent[0]!.subject).toBe("Hot lead: Asha");
    expect(text).toContain("Asha Rao booked Strategy call on Tuesday, 5 January 2027 at 10:30 am (Asia/Kolkata) with closer: https://meet.example.test/abc");
    expect(text).toContain("Budget: ₹50,000\nGoal: Whiter teeth");
    expect(text).toContain("Lead details\nName: Asha Rao\nEmail: asha@example.com\nPhone: +919876543210");
    expect(text).toContain("Appointment: Strategy call, ");
    expect(text).toContain("Answers (Enquiry):");
    expect(text).toContain(`https://crm.example.test/s/${subAccountId}/contacts/${contact}`);
    expect(await log(wf)).toContain("Notify team: Hot lead: {{contact.first_name}}: emailed 4; skipped Neha (no email)");
  });

  it("older steps (admins only) still work; WhatsApp with nothing connected sends nothing and says why", async () => {
    const wf = await start("Old style", "old", [
      { id: "a", type: "notify_team", to: "admins", emails: "", subject: "Old", body: "x" } as unknown as WorkflowStep,
      notify({ id: "w", recipients: ["host"], channel: "whatsapp", subject: "WA" }),
    ]);
    await as(owner, (tx) => createContact(tx, scope(), { firstName: "Ravi", email: "ravi@example.com", tags: ["old"] }));
    const sent: { to: string; subject: string }[] = [];
    await runDueWorkflows(run, { notify: async (m) => (sent.push(m), "id") });
    expect(sent.map((m) => [m.to, m.subject])).toEqual([["owner@example.com", "Old"]]);
    expect(await log(wf)).toEqual(expect.arrayContaining(["Notify team: Old: emailed 1", "Notify team: WA: nobody to notify"]));
  });

  it("shows the appointment in the host's own time zone (My profile), and reads their saved phone", async () => {
    await t.admin.execute(sql`insert into public.user_preferences (user_id, prefs) values (${closer}, '{"timeZone":"Asia/Dubai","phone":"+971 50 123 4567"}'::jsonb)
      on conflict (user_id) do update set prefs = excluded.prefs`);
    const wf = await start("Dubai host", "dubai", [notify({ id: "d", recipients: ["host"], subject: "Booked", body: "{{appointment.time}} | {{appointment.start_time}}" })]);
    const calendarId = await as(owner, (tx) => createCalendar(tx, scope(), "Dubai call"));
    const contact = (await as(owner, (tx) => createContact(tx, scope(), { firstName: "Omar", email: "omar@example.com" }))).id;
    const startsAt = new Date("2027-01-06T05:00:00Z"); // 9:00 am in Dubai, 10:30 am in India
    await t.admin.insert(appointments).values({ agencyId, subAccountId, calendarId, contactId: contact, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: "booked", assignedUserId: closer });
    await t.admin.execute(sql`update public.contacts set tags = array['dubai'] where id = ${contact}`);
    const sent: { to: string; text: string }[] = [];
    await runDueWorkflows(run, { notify: async (m) => (sent.push(m), "id") });
    expect(sent.map((m) => m.to)).toEqual(["closer@example.com"]);
    expect(sent[0]!.text).toContain("9:00 am (Asia/Dubai)");
    expect(sent[0]!.text).not.toContain("Kolkata");
    expect(await log(wf)).toContain("Notify team: Booked: emailed 1");

    const [en] = await t.admin.execute<{ id: string }>(sql`select id from public.workflow_enrollments where workflow_id = ${wf} limit 1`);
    const [row] = await run((tx) => tx.execute<{ phone: string | null; time_zone: string | null }>(
      sql`select phone, time_zone from app.workflow_notify_people(${en!.id}, array['host'], '{}'::uuid[])`));
    expect(row).toEqual({ phone: "+971 50 123 4567", time_zone: "Asia/Dubai" });
  });

  it("asks for who to tell, the team members and the addresses", () => {
    const base = { name: "x", trigger: { type: "tag_added", tag: "x" } };
    const issues = (step: Record<string, unknown>) => {
      const r = workflowInput.safeParse({ ...base, steps: [{ id: "n", type: "notify_team", subject: "s", body: "b", ...step }] });
      return r.success ? [] : r.error.issues.map((i) => i.message);
    };
    expect(issues({ recipients: [] })).toContain("Choose who the “Notify team” step tells");
    expect(issues({ recipients: ["members"] })).toContain("Choose the team members to notify");
    expect(issues({ recipients: ["emails"], emails: "nope" })).toContain("Add the email addresses to notify");
    expect(issues({ recipients: ["admins", "host"], channel: "both", includeLead: true })).toEqual([]);
    expect(issues({ to: "admins" })).toEqual([]);
    // WhatsApp: typed numbers, the backup and the template.
    expect(issues({ recipients: ["phones"], phones: "+919876543210" })).toContain("Typed WhatsApp numbers need “Send by” WhatsApp, or Email and WhatsApp");
    expect(issues({ recipients: ["phones"], channel: "whatsapp", phones: "" })).toContain("Add the WhatsApp numbers to notify");
    expect(issues({ recipients: ["phones"], channel: "whatsapp", phones: "+919876543210, call me" })[0]).toContain("call me");
    expect(issues({ recipients: ["phones"], channel: "whatsapp", phones: "+91 98765 43210, 98111 12222" })).toEqual([]);
    expect(issues({ recipients: ["emails"], channel: "whatsapp", emails: "a@b.co" })).toContain("WhatsApp needs team members or WhatsApp numbers, not typed email addresses");
    expect(issues({ channel: "whatsapp", whatsappVia: "qr", whatsappBackup: "qr" })).toContain("The WhatsApp backup must be the other kind of WhatsApp, or none");
    expect(issues({ channel: "whatsapp", whatsappVia: "api", template: "New Booking" })).toContain("Template names are lowercase with underscores, as approved in Meta");
  });
});
