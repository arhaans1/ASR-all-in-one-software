import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { agencyMembers, projectPhases, projects, projectTasks, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Communication Hub Phase B (1457–1459, docs/COMM-HUB.md "Tickets" and "Meetings"): a client chat message turned into a
 * ticket (a project task or a My board card, its status kept in step), who sees it, and meetings scheduled in a chat.
 */

let t: TestDb;
const U = {} as Record<"owner" | "staff" | "clientA" | "clientB" | "otherOwner", string>;
let agency: string;
let subA: string;
let subB: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const val = async <T>(userId: string, query: ReturnType<typeof sql>) => (await as(userId, (tx) => tx.execute<{ v: T }>(query)))[0]!.v;
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;
const rows = (userId: string, query: ReturnType<typeof sql>) => as(userId, async (tx) => [...(await tx.execute(query))]);

async function pgError(p: Promise<unknown>): Promise<string | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}

const clientConv = async (sub: string) => (await one<{ id: string }>(sql`select id from comm_conversations where kind = 'client' and sub_account_id = ${sub}`)).id;
const general = async (conv: string) => (await one<{ id: string }>(sql`select id from comm_topics where conversation_id = ${conv} and is_default`)).id;
const post = (user: string, topic: string, body: string, parent: string | null = null) =>
  val<string>(user, sql`select app.comm_post_message(${topic}::uuid, ${body}, ${parent}::uuid, false, '{}'::uuid[], '[]'::jsonb) as v`);
const ticket = (user: string, message: string, o: { title?: string; priority?: string; task?: string | null; assignee?: string | null; show?: boolean; context?: boolean } = {}) =>
  val<string>(user, sql`select app.comm_create_ticket(${message}::uuid, ${o.title ?? "Fix the header"}, ${o.priority ?? "high"}, ${o.task ?? null}::uuid,
    ${o.assignee ?? null}::uuid, ${o.show ?? false}, ${o.context ?? false}) as v`);
const meeting = (user: string, topic: string, o: { starts?: string; minutes?: number; agency?: string[]; client?: string[]; tz?: string } = {}) =>
  val<string>(user, sql`select app.comm_create_meeting(${topic}::uuid, 'Kick-off call', ${o.starts ?? new Date(Date.now() + 86_400_000).toISOString()}::timestamptz,
    ${o.minutes ?? 45}, ${`{${(o.agency ?? []).join(",")}}`}::uuid[], ${`{${(o.client ?? []).join(",")}}`}::uuid[], true, 'Agenda: launch plan', ${o.tz ?? "Asia/Kolkata"}) as v`);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of Object.keys({ owner: 1, staff: 1, clientA: 1, clientB: 1, otherOwner: 1 }) as (keyof typeof U)[]) {
    U[k] = await t.createUser(`commb-${k.toLowerCase()}@example.com`);
  }
  agency = await val<string>(U.owner, sql`select app.create_agency('Ticket Agency', 'ticket-agency') as v`);
  await val<string>(U.otherOwner, sql`select app.create_agency('Other Agency', 'other-ticket-agency') as v`);
  await t.admin.insert(agencyMembers).values([{ agencyId: agency, userId: U.staff, role: "staff" }]);
  await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null)
    where agency_id = ${agency} and sub_account_id is null and user_id = ${U.staff}`);
  [subA, subB] = await as(U.owner, async (tx) =>
    (await tx.insert(subAccounts).values([{ agencyId: agency, name: "Acme" }, { agencyId: agency, name: "Bravo" }]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string],
  );
  await t.admin.insert(subAccountMembers).values([
    { agencyId: agency, subAccountId: subA, userId: U.clientA, role: "admin" },
    { agencyId: agency, subAccountId: subB, userId: U.clientB, role: "admin" },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("tickets from chat messages", () => {
  it("the team turns a message into a ticket on a project; the assignee gets the card; status follows the board", async () => {
    const topic = await general(await clientConv(subA));
    const msg = await post(U.clientA, topic, "The header looks broken on my phone");
    await post(U.owner, topic, "Looking now", msg);
    const base = { agencyId: agency, subAccountId: subA };
    const task = await as(U.owner, async (tx) => {
      const [p] = await tx.insert(projects).values({ ...base, name: "Website" }).returning({ id: projects.id });
      const [ph] = await tx.insert(projectPhases).values({ ...base, projectId: p!.id, name: "Tickets" }).returning({ id: projectPhases.id });
      const [tk] = await tx.insert(projectTasks).values({ ...base, projectId: p!.id, phaseId: ph!.id, name: "Fix the header", assigneeId: U.staff }).returning({ id: projectTasks.id });
      return tk!.id;
    });
    // The client can't, and the assignee must match the task's.
    expect(await pgError(ticket(U.clientA, msg, { task, assignee: U.staff }))).toBe("42501");
    expect(await pgError(ticket(U.owner, msg, { task, assignee: U.owner }))).toBe("22023");
    const id = await ticket(U.owner, msg, { task, assignee: U.staff, context: true });
    const row = await one<{ number: number; status: string; project_id: string | null }>(sql`select number, status, project_id from comm_tickets where id = ${id}`);
    expect(row).toMatchObject({ number: 1001, status: "open" });
    expect(row.project_id).not.toBeNull();
    expect((await one<{ name: string }>(sql`select name from project_tasks where id = ${task}`)).name).toBe("#TK-1001 Fix the header");
    const card = await one<{ id: string; notes: string; board_user_id: string }>(sql`select id, notes, board_user_id from team_tasks where project_task_id = ${task}`);
    expect(card.board_user_id).toBe(U.staff);
    expect(card.notes).toContain("Ticket #TK-1001");
    expect(card.notes).toContain("The header looks broken on my phone");
    expect(card.notes).toContain("↳");
    expect(card.notes).toContain(`&m=${msg}`);

    // Doing on the board → in progress; ticking the project task → done; unticking → open again.
    await as(U.staff, (tx) => tx.execute(sql`update team_tasks set status = 'doing' where id = ${card.id}`));
    expect((await one<{ status: string }>(sql`select status from comm_tickets where id = ${id}`)).status).toBe("in_progress");
    await as(U.owner, (tx) => tx.execute(sql`update project_tasks set done = true where id = ${task}`));
    expect((await one<{ status: string; closed: boolean }>(sql`select status, closed_at is not null as closed from comm_tickets where id = ${id}`))).toEqual({ status: "done", closed: true });
    await as(U.owner, (tx) => tx.execute(sql`update project_tasks set done = false where id = ${task}`));
    expect((await one<{ status: string }>(sql`select status from comm_tickets where id = ${id}`)).status).toBe("open");

    // Set from the chat: the task and the card follow.
    await val(U.owner, sql`select app.comm_set_ticket_status(${id}::uuid, 'done') as v`);
    expect((await one<{ done: boolean }>(sql`select done from project_tasks where id = ${task}`)).done).toBe(true);
    expect((await one<{ status: string }>(sql`select status from team_tasks where id = ${card.id}`)).status).toBe("done");
    expect(await pgError(val(U.clientA, sql`select app.comm_set_ticket_status(${id}::uuid, 'open') as v`))).toBe("42501");
  });

  it("without a project the card goes straight on the assignee's board; the client sees only tickets posted on the message", async () => {
    const topic = await general(await clientConv(subA));
    const msg = await post(U.clientA, topic, "Can we add a WhatsApp button?");
    const hidden = await ticket(U.staff, msg, { title: "#Internal check", assignee: U.owner });
    const shown = await ticket(U.staff, msg, { title: "WhatsApp button", priority: "medium", assignee: U.staff, show: true });
    const nums = await rows(U.owner, sql`select number, title from comm_tickets where id in (${hidden}, ${shown}) order by number`);
    expect(nums).toEqual([{ number: 1002, title: "Internal check" }, { number: 1003, title: "WhatsApp button" }]);
    const card = await one<{ id: string; title: string; board_user_id: string }>(sql`select k.team_task_id as id, c.title, c.board_user_id from comm_tickets k join team_tasks c on c.id = k.team_task_id where k.id = ${shown}`);
    expect(card).toMatchObject({ title: "#TK-1003 WhatsApp button", board_user_id: U.staff });
    await as(U.staff, (tx) => tx.execute(sql`update team_tasks set status = 'done' where id = ${card.id}`));
    expect((await one<{ status: string }>(sql`select status from comm_tickets where id = ${shown}`)).status).toBe("done");

    const seen = (u: string) => rows(u, sql`select id from comm_tickets where message_id = ${msg} order by number`);
    expect((await seen(U.staff)).map((r) => r.id)).toEqual([hidden, shown]);
    expect((await seen(U.clientA)).map((r) => r.id)).toEqual([shown]);
    expect(await seen(U.clientB)).toEqual([]);
    expect(await seen(U.otherOwner)).toEqual([]);
    expect(await as(U.clientA, async (tx) => (await tx.execute(sql`select 1 from team_tasks`)).length)).toBe(0);
  });

  it("refuses system lines, deleted messages, internal chats, writes to the table, someone outside the agency, and anon", async () => {
    const conv = await clientConv(subA);
    const topic = await general(conv);
    const msg = await post(U.clientA, topic, "One more thing");
    expect(await pgError(ticket(U.owner, msg, { assignee: U.otherOwner }))).toBe("22023");
    expect(await pgError(ticket(U.owner, msg, { title: "   " }))).toBe("22023");
    expect(await pgError(ticket(U.owner, msg, { priority: "asap" }))).toBe("22023");
    expect(await pgError(ticket(U.otherOwner, msg))).toBe("42501");
    await val(U.clientA, sql`select app.comm_delete_message(${msg}::uuid) as v`);
    expect(await pgError(ticket(U.owner, msg))).toBe("22023");
    const team = await val<string>(U.owner, sql`select app.comm_ensure_internal_team(${agency}::uuid) as v`);
    const internal = await post(U.owner, await general(team), "Internal note");
    expect(await pgError(ticket(U.owner, internal))).toBe("22023");
    // A task from another client's project can't be linked.
    const other = await as(U.owner, async (tx) => {
      const base = { agencyId: agency, subAccountId: subB };
      const [p] = await tx.insert(projects).values({ ...base, name: "Bravo site" }).returning({ id: projects.id });
      const [ph] = await tx.insert(projectPhases).values({ ...base, projectId: p!.id, name: "Tickets" }).returning({ id: projectPhases.id });
      return (await tx.insert(projectTasks).values({ ...base, projectId: p!.id, phaseId: ph!.id, name: "x" }).returning({ id: projectTasks.id }))[0]!.id;
    });
    const fresh = await post(U.clientA, topic, "Another");
    expect(await pgError(ticket(U.owner, fresh, { task: other }))).toBe("42501");
    expect(await pgError(as(U.owner, (tx) => tx.execute(sql`insert into comm_tickets (agency_id, sub_account_id, conversation_id, number, title) values (${agency}, ${subA}, ${conv}, 9, 'x')`)))).toBe("42501");
    expect(await pgError(as(U.owner, (tx) => tx.execute(sql`update comm_tickets set status = 'done'`)))).toBe("42501");
    expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql`select 1 from comm_tickets`)))).toBe("42501");
  });
});

describe("meetings in a chat", () => {
  it("the team schedules one with guests from the chat; it posts a message everyone in the chat sees", async () => {
    const conv = await clientConv(subA);
    const topic = await general(conv);
    const id = await meeting(U.owner, topic, { starts: "2030-03-04T10:00:00Z", agency: [U.staff], client: [U.clientA] });
    const m = await one<{ message_id: string; ends: string; invite_status: string; body: string; mentions: string[] }>(sql`
      select x.message_id, to_char(x.ends_at at time zone 'UTC', 'HH24:MI') as ends, x.invite_status, cm.body, cm.mentions
      from comm_meetings x join comm_messages cm on cm.id = x.message_id where x.id = ${id}`);
    expect(m).toMatchObject({ ends: "10:45", invite_status: "pending", body: "📅 Kick-off call · Mon 04 Mar 2030, 3:30 PM (Asia/Kolkata)" });
    expect([...m.mentions].sort()).toEqual([U.staff, U.clientA].sort());
    expect(await rows(U.clientA, sql`select id from comm_meetings where id = ${id}`)).toHaveLength(1);
    expect(await rows(U.clientB, sql`select id from comm_meetings where id = ${id}`)).toHaveLength(0);

    // The server reads the invite (guests' addresses, not the organiser) once, and records the result.
    const invite = await withService(t.admin, async (tx) => [...(await tx.execute<{ title: string; guests: { email: string }[]; chat_name: string }>(sql`select * from app.comm_meeting_invite(${id}::uuid)`))]);
    expect(invite[0]).toMatchObject({ title: "Kick-off call", chat_name: "Acme" });
    expect(invite[0]!.guests.map((g) => g.email).sort()).toEqual(["commb-clienta@example.com", "commb-staff@example.com"]);
    await withService(t.admin, (tx) => tx.execute(sql`select app.comm_meeting_invite_result(${id}::uuid, 'sent', 'evt_1', 'https://meet.google.com/abc-defg-hij', 'https://calendar.google.com/x', null)`));
    expect(await one(sql`select invite_status, meet_url from comm_meetings where id = ${id}`)).toEqual({ invite_status: "sent", meet_url: "https://meet.google.com/abc-defg-hij" });
    expect(await withService(t.admin, async (tx) => (await tx.execute(sql`select * from app.comm_meeting_invite(${id}::uuid)`)).length)).toBe(0);
    expect(await pgError(val(U.owner, sql`select app.comm_meeting_invite(${id}::uuid) as v`))).toBe("42501");
  });

  it("refuses clients, guests from outside the chat, bad times and time zones", async () => {
    const topic = await general(await clientConv(subA));
    expect(await pgError(meeting(U.clientA, topic, { client: [U.clientA] }))).toBe("42501");
    expect(await pgError(meeting(U.owner, topic, { client: [U.clientB] }))).toBe("22023");
    expect(await pgError(meeting(U.owner, topic, { agency: [U.clientA] }))).toBe("22023");
    expect(await pgError(meeting(U.owner, topic, {}))).toBe("22023");
    expect(await pgError(meeting(U.owner, topic, { agency: [U.staff], minutes: 2 }))).toBe("22023");
    expect(await pgError(meeting(U.owner, topic, { agency: [U.staff], starts: "2020-01-01T00:00:00Z" }))).toBe("22023");
    expect(await pgError(meeting(U.owner, topic, { agency: [U.staff], tz: "Mars/Olympus" }))).toBe("22023");
    const team = await val<string>(U.owner, sql`select app.comm_ensure_internal_team(${agency}::uuid) as v`);
    expect(await pgError(meeting(U.owner, await general(team), { client: [U.clientA] }))).toBe("22023");
    expect(await meeting(U.owner, await general(team), { agency: [U.staff] })).toMatch(/^[0-9a-f-]{36}$/);
  });
});
