import { agencyMembers, roles, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addAgencyAlertEmail,
  assignStaff,
  cleanAlertEmails,
  createAgency,
  createSubAccount,
  getAgencyAlertEmails,
  intakeAlertEmail,
  listTeamNotifications,
  markTeamNotificationRead,
  markTeamNotificationsRead,
  removeAgencyAlertEmail,
  runIntakeAlerts,
  saveAgencySupportSettings,
  saveIntakeSection,
  setAgencyAlertEmails,
  setAgencyWide,
  submitIntake,
  unreadOnboardingAlertIds,
} from "../src";

// Intake submitted alert (docs/ONBOARDING-REVAMP.md "Intake submitted alert", 1214/1215).

describe("alert emails: cleaning", () => {
  it("trims, lower-cases and drops repeats and blanks; refuses bad addresses and more than 10", () => {
    expect(cleanAlertEmails([" Ops@Agency.Example ", "ops@agency.example", "", "lead@agency.example"])).toEqual(["ops@agency.example", "lead@agency.example"]);
    expect(() => cleanAlertEmails(["ops@agency"])).toThrow(/isn't a valid email/);
    expect(() => cleanAlertEmails(["a b@agency.example"])).toThrow(/isn't a valid email/);
    expect(() => cleanAlertEmails(Array.from({ length: 11 }, (_, i) => `a${i}@agency.example`))).toThrow(/at most 10/);
  });

  it("the email names the client and links to their responses", () => {
    const m = intakeAlertEmail({ account_name: "Sunrise Clinic", agency_name: "Bright Agency", sub_account_id: "s1" }, "ops@bright.example", "https://app.bright.example");
    expect(m).toMatchObject({ to: "ops@bright.example", subject: "Sunrise Clinic submitted their onboarding form", fromName: "Bright Agency" });
    expect(m.text).toContain("https://app.bright.example/s/s1/dashboard/onboarding?view=responses");
    expect(intakeAlertEmail({ account_name: "A", agency_name: "B", sub_account_id: "s1" }, "x@y.example", null).text).not.toContain("http");
    // The agency's look, with or without its own app domain.
    const branded = intakeAlertEmail({ account_name: "A", agency_name: "Bright Agency", sub_account_id: "s1", branding: { logoUrl: "https://cdn.bright.example/l.png", primaryColor: "#334455" } }, "x@y.example", null);
    expect(branded.brand).toEqual({ name: "Bright Agency", logoUrl: "https://cdn.bright.example/l.png", primaryColor: "#334455", logoDarkUrl: null });
  });
});

let t: TestDb;
let owner: string;
let admin: string;
let staff: string;
let client: string;
let agencyId: string;
let subAccountId: string;
let otherSub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const roleId = async (key: string) => (await t.admin.select().from(roles).where(eq(roles.key, key)))[0]!.id;
const bell = (userId: string, sub = subAccountId) => as(userId, (tx) => listTeamNotifications(tx, sub, userId));
const alertDue = async (sub = subAccountId) =>
  (await t.admin.execute<{ alert_due: boolean }>(sql`select alert_due from public.client_intake where sub_account_id = ${sub}::uuid`))[0]?.alert_due;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("alert-owner@example.com");
  admin = await t.createUser("alert-admin@example.com");
  staff = await t.createUser("alert-staff@example.com");
  client = await t.createUser("alert-client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Alert Agency", slug: "alert-agency" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Sunrise Clinic" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lotus Studio" }));
  await t.admin.insert(agencyMembers).values([
    { agencyId, userId: admin, role: "staff" },
    { agencyId, userId: staff, role: "staff" },
  ]);
  // Staff works in Lotus Studio only.
  await as(owner, async (tx) => {
    await assignStaff(tx, agencyId, staff, otherSub, await roleId("agency_staff"));
    await setAgencyWide(tx, agencyId, staff, null);
  });
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: client, role: "user", modules: ["onboarding"] },
    { subAccountId: otherSub, agencyId, userId: client, role: "user", modules: ["onboarding"] },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("intake submitted alert (database)", () => {
  it("rings the owners' and admins' bell when nobody is assigned to the account, once", async () => {
    await as(client, (tx) => saveIntakeSection(tx, { agencyId, subAccountId, userId: client }, "business", { businessName: "Sunrise Clinic" }));
    expect(await alertDue()).toBe(false);
    expect(await bell(owner)).toEqual([]);

    await as(client, (tx) => submitIntake(tx, { agencyId, subAccountId, userId: client }));
    expect(await alertDue()).toBe(true);
    for (const u of [owner, admin]) {
      expect(await bell(u)).toEqual([
        expect.objectContaining({
          kind: "intake_submitted",
          title: "Sunrise Clinic submitted their onboarding form",
          link: `/s/${subAccountId}/dashboard/onboarding?view=responses`,
        }),
      ]);
    }
    expect(await bell(staff)).toEqual([]);
    expect(await bell(client)).toEqual([]);
    // The email goes to the agency's address, not each person: the bell rows aren't emailed.
    const [row] = await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.team_notifications where kind = 'intake_submitted' and email`);
    expect(row!.n).toBe(0);

    // Correcting an answer or submitting again doesn't alert again.
    await t.admin.execute(sql`update public.client_intake set alert_due = false where sub_account_id = ${subAccountId}::uuid`);
    await as(client, (tx) => saveIntakeSection(tx, { agencyId, subAccountId, userId: client }, "business", { businessName: "Sunrise Clinic Pvt" }));
    await as(client, (tx) => submitIntake(tx, { agencyId, subAccountId, userId: client }));
    expect(await alertDue()).toBe(false);
    expect(await bell(owner)).toHaveLength(1);
  });

  it("rings only the staff assigned to the account when there are some", async () => {
    await as(client, (tx) => submitIntake(tx, { agencyId, subAccountId: otherSub, userId: client }));
    expect(await bell(staff, otherSub)).toEqual([expect.objectContaining({ kind: "intake_submitted", title: "Lotus Studio submitted their onboarding form" })]);
    expect(await bell(owner, otherSub)).toEqual([]);
    expect(await bell(admin, otherSub)).toEqual([]);
  });

  it("emails the owners and the alert emails once; the support email replaces the owners", async () => {
    await as(owner, (tx) => setAgencyAlertEmails(tx, agencyId, ["Ops@Alert.example", "lead@alert.example"]));
    const mails: { to: string; subject: string; text: string }[] = [];
    const send = async (m: { to: string; subject: string; text: string }) => void mails.push(m);
    const r = await runIntakeAlerts(run, { send, origin: "https://app.test" });
    expect(r).toEqual({ forms: 1, sent: 3, failed: 0 }); // Lotus Studio's (Sunrise's mark was cleared above)
    expect(mails.map((m) => m.to).sort()).toEqual(["alert-owner@example.com", "lead@alert.example", "ops@alert.example"]);
    expect(mails[0]!.subject).toBe("Lotus Studio submitted their onboarding form");
    expect(mails[0]!.text).toContain(`https://app.test/s/${otherSub}/dashboard/onboarding?view=responses`);
    expect(await alertDue(otherSub)).toBe(false);
    expect(await runIntakeAlerts(run, { send, origin: null })).toEqual({ forms: 0, sent: 0, failed: 0 });

    await as(owner, (tx) => saveAgencySupportSettings(tx, agencyId, { clientSupport: "agency", supportEmail: "help@alert.example", clientChat: false }));
    await t.admin.execute(sql`update public.client_intake set alert_due = true where sub_account_id = ${subAccountId}::uuid`);
    mails.length = 0;
    expect((await runIntakeAlerts(run, { send, origin: null })).sent).toBe(3);
    expect(mails.map((m) => m.to).sort()).toEqual(["help@alert.example", "lead@alert.example", "ops@alert.example"]);
  });

  it("a failed send is counted and doesn't stop the others", async () => {
    await t.admin.execute(sql`update public.client_intake set alert_due = true where sub_account_id = ${subAccountId}::uuid`);
    const sent: string[] = [];
    const r = await runIntakeAlerts(run, {
      send: async (m) => {
        if (m.to === "lead@alert.example") throw new Error("down");
        sent.push(m.to);
      },
      origin: null,
    });
    expect(r).toEqual({ forms: 1, sent: 2, failed: 1 });
    expect(sent.sort()).toEqual(["help@alert.example", "ops@alert.example"]);
  });
});

describe("alert emails setting", () => {
  it("owners add and remove addresses; admins and clients can't change them", async () => {
    expect(await as(owner, (tx) => getAgencyAlertEmails(tx, agencyId))).toEqual({ emails: ["ops@alert.example", "lead@alert.example"], supportEmail: "help@alert.example" });
    expect(await as(owner, (tx) => addAgencyAlertEmail(tx, agencyId, "New@Alert.example"))).toEqual(["ops@alert.example", "lead@alert.example", "new@alert.example"]);
    expect(await as(owner, (tx) => addAgencyAlertEmail(tx, agencyId, "new@alert.example"))).toHaveLength(3);
    expect(await as(owner, (tx) => removeAgencyAlertEmail(tx, agencyId, "LEAD@alert.example"))).toEqual(["ops@alert.example", "new@alert.example"]);
    await expect(as(owner, (tx) => addAgencyAlertEmail(tx, agencyId, "nope"))).rejects.toThrow(/isn't a valid email/);
    await expect(as(admin, (tx) => setAgencyAlertEmails(tx, agencyId, []))).rejects.toThrow(/Only agency owners/);
    await expect(as(client, (tx) => setAgencyAlertEmails(tx, agencyId, []))).rejects.toThrow(/Only agency owners/);
    // Admins read them; clients don't.
    expect((await as(admin, (tx) => getAgencyAlertEmails(tx, agencyId))).emails).toEqual(["ops@alert.example", "new@alert.example"]);
    expect((await as(client, (tx) => getAgencyAlertEmails(tx, agencyId))).emails).toEqual([]);
    const [row] = await t.admin.execute<{ emails: string[] }>(sql`select emails from public.agency_alert_settings where agency_id = ${agencyId}::uuid`);
    expect(row!.emails).toEqual(["ops@alert.example", "new@alert.example"]);
  });
});

describe("dismissing alerts (RLS)", () => {
  const readAt = async (id: string) => (await t.admin.execute<{ read_at: string | null }>(sql`select read_at from public.team_notifications where id = ${id}::uuid`))[0]!.read_at;
  const add = async (userId: string, kind: string, sub = subAccountId) =>
    (await t.admin.execute<{ id: string }>(sql`insert into public.team_notifications (agency_id, sub_account_id, user_id, kind, title, body, email)
      values (${agencyId}::uuid, ${sub}::uuid, ${userId}::uuid, ${kind}, 'T', 'B', false) returning id`))[0]!.id;

  it("× lasts, and submitting the form again doesn't bring the alert back", async () => {
    const [alert] = (await bell(owner)).filter((a) => a.kind === "intake_submitted");
    await as(owner, (tx) => markTeamNotificationRead(tx, subAccountId, alert!.id));
    const first = await readAt(alert!.id);
    expect(first).not.toBeNull();
    expect(await bell(owner)).toEqual([]);
    await as(client, (tx) => submitIntake(tx, { agencyId, subAccountId, userId: client }));
    expect(await bell(owner)).toEqual([]);
    // Again (a dismissal sent twice): fine, and the first time is kept.
    await as(owner, (tx) => markTeamNotificationRead(tx, subAccountId, alert!.id));
    expect(await readAt(alert!.id)).toEqual(first);
    // Only the owner's own: the admin still has theirs.
    expect((await bell(admin)).map((a) => a.kind)).toEqual(["intake_submitted"]);
  });

  it("opening the responses clears only the person's own onboarding alerts of that account", async () => {
    const intake = await add(owner, "intake_submitted");
    const complete = await add(owner, "onboarding_complete");
    const other = await add(owner, "whatsapp_qr_unlinked");
    const elsewhere = await add(owner, "intake_submitted", otherSub);
    const admins = await add(admin, "onboarding_complete");
    const ids = await as(owner, (tx) => unreadOnboardingAlertIds(tx, subAccountId, owner));
    expect(ids.sort()).toEqual([intake, complete].sort());
    // Nobody reads someone else's.
    expect(await as(admin, (tx) => unreadOnboardingAlertIds(tx, subAccountId, owner))).toEqual([]);

    // Someone else's id and another account's id change nothing.
    await as(owner, (tx) => markTeamNotificationsRead(tx, subAccountId, [...ids, admins, elsewhere, "not-an-id"]));
    expect((await bell(owner)).map((a) => a.id)).toEqual([other]);
    expect(await readAt(admins)).toBeNull();
    expect(await readAt(elsewhere)).toBeNull();
    expect(await as(owner, (tx) => unreadOnboardingAlertIds(tx, subAccountId, owner))).toEqual([]);
  });

  it("says so when an alert the person can see couldn't be marked read", async () => {
    const id = await add(owner, "intake_submitted");
    await t.admin.execute(sql`alter policy team_notifications_update on public.team_notifications using (false)`);
    try {
      await expect(as(owner, (tx) => markTeamNotificationRead(tx, subAccountId, id))).rejects.toThrow(/couldn't be dismissed/);
    } finally {
      await t.admin.execute(sql`alter policy team_notifications_update on public.team_notifications using (user_id = (select auth.uid()) and app.can_access_sub_account(sub_account_id))`);
    }
    await as(owner, (tx) => markTeamNotificationRead(tx, subAccountId, id));
    expect(await readAt(id)).not.toBeNull();
  });
});
