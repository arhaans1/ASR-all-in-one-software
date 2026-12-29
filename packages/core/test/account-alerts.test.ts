import { appointments, docComments, docs, memberships, messagingChannels, platformAdmins, roles, sheetComments, sheets, socialPosts, subAccountMembers, teamNotifications, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createECDH } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  assignStaff,
  createAgency,
  createCalendar,
  createContact,
  createCourse,
  createSubAccount,
  createWorkflow,
  enrollByEmail,
  getCourse,
  NOTIFY_WHATSAPP_DEFAULTS,
  pushVapidKeys,
  runDueWorkflows,
  runPushNotifications,
  runTeamAlerts,
  savePushDevice,
  saveWorkflow,
  setWorkflowStatus,
  submitAssignment,
  updateCourse,
  updateLesson,
  type WorkflowStep,
} from "../src";

/**
 * Who hears about a client account (docs/PUSH.md "Who gets an account's alerts"): only the people on it, in the app, by
 * push and by email. The agency's owner here made everything in the account (its contacts, posts, calendar, docs and
 * WhatsApp number), which is how agency people used to end up hearing about every client.
 */
describe("a client account's alerts", () => {
  let t: TestDb;
  let agencyId: string;
  let sub: string; // the client's
  let own: string; // the agency's own account, which its owner is on
  const u = {} as Record<"owner" | "agencyAdmin" | "asrAdmin" | "client" | "member", string>;
  const names = new Map<string, string>();
  const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
  const at = (subAccountId: string) => ({ agencyId, subAccountId, userId: u.owner });

  let pushes: string[] = [];
  const service = (async (url: string) => {
    pushes.push(String(url).split("/").at(-1)!);
    return new Response(null, { status: 201 });
  }) as unknown as typeof fetch;

  /** Who was alerted in the app; the push and email that follow must go to the same people. */
  async function told(kind: string, subAccountId: string) {
    const rows = await t.admin.select().from(teamNotifications).where(and(eq(teamNotifications.kind, kind), eq(teamNotifications.subAccountId, subAccountId)));
    const bell = [...new Set(rows.map((r) => names.get(r.userId)!))].sort();
    pushes = [];
    await runPushNotifications(run, { fetch: service });
    expect([...new Set(pushes)].sort(), "push").toEqual(bell);
    const mails: string[] = [];
    await runTeamAlerts(run, { send: async (m) => void mails.push(m.to), origin: null });
    expect([...new Set(mails.map((m) => m.split("@")[0]!))].sort(), "email").toEqual(bell.map((b) => b.toLowerCase()));
    return bell;
  }

  beforeAll(async () => {
    t = await createTestDb();
    for (const k of ["owner", "agencyAdmin", "asrAdmin", "client", "member"] as const) {
      u[k] = await t.createUser(`${k.toLowerCase()}@example.com`);
      names.set(u[k], k);
    }
    agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr-alerts" }));
    sub = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Client" }));
    own = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "ASR Media" }));
    await t.admin.execute(sql`insert into agency_members (user_id, agency_id, role) values (${u.agencyAdmin}, ${agencyId}, 'staff')`);
    await t.admin.insert(platformAdmins).values({ userId: u.asrAdmin, role: "admin" });
    await t.admin.insert(subAccountMembers).values([
      { subAccountId: sub, agencyId, userId: u.client, role: "admin", modules: [] },
      { subAccountId: own, agencyId, userId: u.owner, role: "admin", modules: [] },
      { subAccountId: own, agencyId, userId: u.member, role: "admin", modules: [] },
    ]);
    const keys = pushVapidKeys();
    Object.assign(process.env, { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey, VAPID_SUBJECT: "mailto:support@example.test" });
    for (const [id, name] of names) {
      const p256dh = createECDH("prime256v1").generateKeys("base64url");
      await as(id, (tx) => savePushDevice(tx, { endpoint: `https://fcm.googleapis.com/fcm/send/${name}`, p256dh, auth: Buffer.alloc(16, 7).toString("base64url") }));
    }
  });
  afterAll(async () => {
    for (const k of ["VAPID_PUBLIC_KEY", "VAPID_PRIVATE_KEY", "VAPID_SUBJECT"]) delete process.env[k];
    await t?.cleanup();
  });
  beforeEach(async () => {
    await t.admin.delete(teamNotifications);
  });

  // What happens in an account, everything made by the agency's owner.
  const qrDown = async (s: string) => {
    const [ch] = await t.admin.insert(messagingChannels).values({ agencyId, subAccountId: s, kind: "whatsapp_qr", address: "+919000000001", ownerUserId: u.owner, encryptedSecret: "", settings: { status: "connected" } }).returning();
    await run((tx) => tx.execute(sql`select app.wa_qr_set_state(${ch!.id}::uuid, 'disconnected', null, 'Logged out from the phone')`));
  };
  const postFailed = async (s: string) => {
    const [p] = await t.admin.insert(socialPosts).values({ agencyId, subAccountId: s, body: "Hello", createdBy: u.owner }).returning();
    await t.admin.execute(sql`select app.notify_social(${p!.id}, 'social_post_failed', 'A social post failed to publish', 'x')`);
  };
  const approvalAsked = async (s: string) => {
    const [p] = await t.admin.insert(socialPosts).values({ agencyId, subAccountId: s, body: "Hello", createdBy: u.owner }).returning();
    await t.admin.execute(sql`select app.notify_social(${p!.id}, 'social_approval_requested', 'Waiting', 'x')`);
  };
  const handedIn = async (s: string) => {
    const id = await as(u.owner, (tx) => createCourse(tx, at(s), "Course"));
    const course = (await as(u.owner, (tx) => getCourse(tx, s, id)))!;
    const lesson = await as(u.owner, (tx) => addLesson(tx, { agencyId, subAccountId: s }, id, course.modules[0]!.id, "One"));
    await as(u.owner, (tx) => updateLesson(tx, s, lesson, { title: "One", videoUrl: "", body: "", attachments: [], assignment: { prompt: "Write", required: false } }));
    await as(u.owner, (tx) => updateCourse(tx, s, id, { title: "Course", description: "", coverImageUrl: "", status: "published" }));
    const student = await as(u.owner, (tx) => enrollByEmail(tx, at(s), id, { email: "student@example.com", name: "Asha" }));
    await run((tx) => submitAssignment(tx, s, student, lesson, "Done"));
  };
  const reward = async (s: string) => {
    await t.admin.execute(sql`select app.ensure_general_community(${s})`);
    const [r] = await t.admin.execute<{ id: string }>(sql`insert into community_point_rewards (agency_id, sub_account_id, portal_id, name, min_points, reward_type) values (${agencyId}, ${s}, ${s}, 'Call', 100, 'notify_team') returning id`);
    const contact = (await as(u.owner, (tx) => createContact(tx, at(s), { firstName: "Mira", email: "mira@example.com" }))).id;
    await t.admin.execute(sql`insert into community_member_rewards (agency_id, sub_account_id, reward_id, contact_id, grant_source) values (${agencyId}, ${s}, ${r!.id}, ${contact}, 'auto')`);
  };
  const cases: [string, string, (s: string) => Promise<void>][] = [
    ["a WhatsApp (QR) number that was unlinked", "whatsapp_qr_unlinked", qrDown],
    ["a social post that failed", "social_post_failed", postFailed],
    ["a social post waiting for approval", "social_approval_requested", approvalAsked],
    ["an assignment handed in", "assignment_submitted", handedIn],
    ["a community reward for the team", "community_reward", reward],
  ];

  it.each(cases)("%s: the client's own people, nobody from the agency or ASR", async (_, kind, happens) => {
    await happens(sub);
    expect(await told(kind, sub)).toEqual(["client"]);
  });

  it.each(cases)("%s: an agency owner on their own account's team hears about that account", async (_, kind, happens) => {
    await happens(own);
    expect(await told(kind, own)).toContain("owner");
  });

  it("agency staff assigned to the account count as on it", async () => {
    const [role] = await t.admin.select({ id: roles.id }).from(roles).where(and(eq(roles.key, "agency_admin"), eq(roles.isSystem, true)));
    await as(u.owner, (tx) => assignStaff(tx, agencyId, u.agencyAdmin, sub, role!.id));
    await postFailed(sub);
    expect(await told("social_post_failed", sub)).toEqual(["agencyAdmin", "client"]);
    await as(u.owner, (tx) => assignStaff(tx, agencyId, u.agencyAdmin, sub, null));
  });

  it("with nobody on the account to tell, nobody at the agency is told instead", async () => {
    const [m] = await t.admin.select().from(memberships).where(and(eq(memberships.userId, u.client), eq(memberships.subAccountId, sub)));
    await t.admin.update(memberships).set({ status: "suspended" }).where(eq(memberships.id, m!.id));
    for (const happens of [postFailed, approvalAsked]) await happens(sub);
    expect(await t.admin.select().from(teamNotifications)).toEqual([]);
    await t.admin.update(memberships).set({ status: "active" }).where(eq(memberships.id, m!.id));
  });

  it("comments on an agency owner's doc or sheet reach them only on their own account; an @mention always does", async () => {
    const doc = async (s: string, by: string, mentions: string[]) => {
      const [d] = await as(u.owner, (tx) => tx.insert(docs).values({ agencyId, subAccountId: s, title: "Plan", createdBy: u.owner }).returning({ id: docs.id }));
      const [c] = await as(by, (tx) => tx.insert(docComments).values({ agencyId, subAccountId: s, docId: d!.id, body: "Looks good", mentions, createdBy: by }).returning({ id: docComments.id }));
      await as(by, (tx) => tx.execute(sql`select app.notify_doc_comment(${c!.id})`));
    };
    const sheet = async (s: string, by: string, mentions: string[]) => {
      const [d] = await as(u.owner, (tx) => tx.insert(sheets).values({ agencyId, subAccountId: s, title: "Numbers", data: { id: "wb", sheetOrder: ["t1"], sheets: { t1: { id: "t1", name: "Sheet1", rowCount: 5, columnCount: 5, cellData: {} } } }, createdBy: u.owner }).returning({ id: sheets.id }));
      const [c] = await as(by, (tx) => tx.insert(sheetComments).values({ agencyId, subAccountId: s, sheetId: d!.id, tabId: "t1", cell: "A1", body: "Looks good", mentions, createdBy: by }).returning({ id: sheetComments.id }));
      await as(by, (tx) => tx.execute(sql`select app.notify_sheet_comment(${c!.id})`));
    };
    for (const make of [doc, sheet]) {
      await t.admin.delete(teamNotifications);
      await make(sub, u.client, []);
      expect(await told("doc_comment", sub)).toEqual([]);
      await make(own, u.member, []);
      expect(await told("doc_comment", own)).toEqual(["owner"]);
      await make(sub, u.client, [u.owner]);
      expect(await told("doc_mention", sub)).toEqual(["owner"]);
    }
  });

  it('"Notify team": the account\'s admins, contact\'s owner and calendar\'s host leave out agency people who aren\'t on it', async () => {
    let n = 0;
    /** Who a "Notify team" step reaches (email and WhatsApp use the same people). */
    const notify = async (s: string, over: Partial<Extract<WorkflowStep, { type: "notify_team" }>>, assigned: string | null = null) => {
      const tag = `t${++n}`;
      const step = { id: "n", type: "notify_team", to: "admins", userIds: [], emails: "", channel: "email", ...NOTIFY_WHATSAPP_DEFAULTS, includeLead: false, subject: "Lead", body: "x", ...over } as WorkflowStep;
      const wf = await as(u.owner, (tx) => createWorkflow(tx, at(s), tag));
      await as(u.owner, (tx) => saveWorkflow(tx, s, wf, { name: tag, trigger: { type: "tag_added", tag }, steps: [step] }));
      await as(u.owner, (tx) => setWorkflowStatus(tx, s, wf, "active"));
      // The agency's owner adds the contact and makes the calendar, so they own the one and host the other.
      const calendarId = await as(u.owner, (tx) => createCalendar(tx, at(s), `Call ${n}`));
      const contactId = (await as(u.owner, (tx) => createContact(tx, at(s), { firstName: "Asha", email: `${tag}@lead.test` }))).id;
      await t.admin.execute(sql`update contacts set owner_user_id = ${u.owner} where id = ${contactId}`);
      const startsAt = new Date(Date.now() + n * 86_400_000);
      await t.admin.insert(appointments).values({ agencyId, subAccountId: s, calendarId, contactId, startsAt, endsAt: new Date(startsAt.getTime() + 1_800_000), status: "booked", assignedUserId: assigned });
      await t.admin.execute(sql`update contacts set tags = array[${tag}] where id = ${contactId}`);
      const sent: string[] = [];
      await runDueWorkflows(run, { notify: async (m) => (sent.push(m.to.split("@")[0]!), "id") });
      return sent.sort();
    };
    const auto = { recipients: ["admins", "owner", "host"] as ("admins" | "owner" | "host")[] };
    expect(await notify(sub, auto)).toEqual(["client"]);
    expect(await notify(own, auto)).toEqual(["member", "owner"]);
    // Named by someone: picked in the step, or given the booking.
    expect(await notify(sub, { recipients: ["members"], userIds: [u.owner] })).toEqual(["owner"]);
    expect(await notify(sub, { recipients: ["host"] }, u.agencyAdmin)).toEqual(["agencyadmin"]);
  });
});
