import { conversations, messages, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createCalendar,
  createContact,
  createOpportunity,
  createPipeline,
  createSubAccount,
  FORMER_MEMBERS,
  listStages,
  setTaskDone,
  teamReport,
  teamShowRate,
  teamTable,
} from "../src";

let t: TestDb;
let owner: string;
let staff: string;
let limited: string;
let former: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  limited = await t.createUser("limited@example.com");
  former = await t.createUser("former@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values([
    { subAccountId, agencyId, userId: staff, role: "user", modules: ["contacts", "conversations", "calendars", "opportunities", "reporting"] },
    { subAccountId, agencyId, userId: limited, role: "user", modules: ["reporting"] },
  ]);
  const scope = { agencyId, subAccountId, userId: owner };
  const contact = await as(owner, (tx) => createContact(tx, scope, { firstName: "Asha", email: "asha@example.com" }));

  // Inbox: staff answers in 10 min, the owner in 2 min, someone who has left in 5 min; staff sends one more.
  const [c] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: contact.id }).returning({ id: conversations.id });
  const msg = (dir: "inbound" | "outbound", at: number, by?: string) => ({ agencyId, subAccountId, conversationId: c!.id, channel: "email", direction: dir, body: "x", status: "sent", createdAt: ago(at), sentBy: by ?? null });
  await t.admin.insert(messages).values([msg("inbound", 100), msg("outbound", 90, staff), msg("inbound", 60), msg("outbound", 58, owner), msg("inbound", 30), msg("outbound", 25, former), msg("outbound", 20, staff)]);

  // Appointments: staff had one show and one no-show, the owner one show.
  const cal = await as(owner, (tx) => createCalendar(tx, scope, "Consult"));
  let slot = 0;
  const appt = async (status: string, user: string) => {
    slot++;
    const starts = new Date(Date.now() - (24 + slot) * 3_600_000);
    await t.admin.execute(sql`insert into appointments (agency_id, sub_account_id, calendar_id, starts_at, ends_at, status, assigned_user_id)
      values (${agencyId}, ${subAccountId}, ${cal}, ${starts.toISOString()}, ${new Date(starts.getTime() + 1_800_000).toISOString()}, ${status}, ${user})`);
  };
  await appt("completed", staff);
  await appt("no_show", staff);
  await appt("completed", owner);

  // Deals: staff won ₹5,000; the owner lost one.
  const pipelineId = await as(owner, (tx) => createPipeline(tx, scope, { name: "Leads", stages: ["New"], allowDuplicateDeals: true }));
  const [stage] = await as(owner, (tx) => listStages(tx, subAccountId, pipelineId));
  const won = await as(owner, (tx) => createOpportunity(tx, scope, { pipelineId, stageId: stage!.id, contactId: contact.id, title: "Implant", value: 5000 }));
  const lost = await as(owner, (tx) => createOpportunity(tx, scope, { pipelineId, stageId: stage!.id, contactId: contact.id, title: "Braces", value: 900 }, undefined, { allowDuplicate: true }));
  await t.admin.execute(sql`update opportunities set owner_user_id = ${staff}, status = 'won' where id = ${won.id}`);
  await t.admin.execute(sql`update opportunities set owner_user_id = ${owner}, status = 'lost' where id = ${lost.id}`);

  // Tasks: staff finishes one; the owner has one overdue.
  const [done] = await t.admin.execute<{ id: string }>(sql`insert into contact_tasks (agency_id, sub_account_id, contact_id, title, assigned_user_id)
    values (${agencyId}, ${subAccountId}, ${contact.id}, 'Call back', ${staff}) returning id`);
  await as(staff, (tx) => setTaskDone(tx, subAccountId, done!.id, true));
  await t.admin.execute(sql`insert into contact_tasks (agency_id, sub_account_id, contact_id, title, assigned_user_id, due_at)
    values (${agencyId}, ${subAccountId}, ${contact.id}, 'Send quote', ${owner}, now() - interval '1 day')`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("team report", () => {
  it("adds up each team member's replies, appointments, deals and tasks; people who left are one row", async () => {
    const r = await as(owner, (tx) => teamReport(tx, { agencyId, subAccountId }, 7));
    const row = (id: string | null) => r.rows.find((x) => x.userId === id)!;
    expect(r.rows.map((x) => x.userId)).toEqual([staff, owner, limited, null]);
    expect(row(staff)).toMatchObject({ sent: 2, firstReplies: 1, medianReplySeconds: 600, appointments: 2, showed: 1, noShow: 1, dealsWon: 1, wonValue: 5000, dealsLost: 0, tasksDone: 1, tasksOverdue: 0 });
    expect(row(owner)).toMatchObject({ sent: 1, firstReplies: 1, medianReplySeconds: 120, appointments: 1, showed: 1, dealsWon: 0, dealsLost: 1, tasksDone: 0, tasksOverdue: 1 });
    expect(row(limited)).toMatchObject({ sent: 0, firstReplies: 0, medianReplySeconds: null, appointments: 0, dealsWon: 0, tasksDone: 0 });
    expect(row(null)).toMatchObject({ label: FORMER_MEMBERS, sent: 1, firstReplies: 1, medianReplySeconds: 300 });
    expect(r.totals).toMatchObject({ sent: 4, firstReplies: 3, medianReplySeconds: 300, appointments: 3, showed: 2, noShow: 1, dealsWon: 1, wonValue: 5000, dealsLost: 1, tasksDone: 1, tasksOverdue: 1 });
    expect(teamShowRate(row(staff))).toBe(0.5);
    expect(teamShowRate(row(limited))).toBeNull();

    const csv = teamTable(r);
    expect(csv[0]).toContain("Median first reply (minutes)");
    expect(csv[1]).toEqual([row(staff).label, 2, 1, 10, 2, 1, 1, 50, 1, 5000, 0, 1, 0]);
  });

  it("counts nothing a person can't see (row-level security)", async () => {
    const r = await as(limited, (tx) => teamReport(tx, { agencyId, subAccountId }, 7));
    expect(r.totals).toMatchObject({ sent: 0, firstReplies: 0, appointments: 0, dealsWon: 0, tasksDone: 0, tasksOverdue: 0 });
  });
});
