import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withAnon, withUser, type UserTx } from "../src/client";
import { agencyMembers, projects, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Team Chat with the agency is for managed client accounts only (1525, docs/COMM-HUB.md "Self-managed accounts"): on a
 * self-managed one nobody, on either side, reads, writes, calls or is notified; My team, support tickets and the agency's
 * own work on the account go on as before, and everything is back once the agency manages it again.
 */

let t: TestDb;
const PEOPLE = ["owner", "staff", "assigned", "mia", "raj", "other"] as const;
const U = {} as Record<(typeof PEOPLE)[number], string>;
let agency: string;
let sub: string; // switched between managed and self
let managed: string; // always managed
let own: string; // the agency's own internal workspace
let chat: string;
let dmChat: string;
let messageId: string;
let shown: string; // a ticket the client can see
let hidden: string;

const BOTH_SIDES = ["owner", "staff", "assigned", "mia", "raj"] as const;
const TEAM = ["owner", "staff", "assigned"] as const;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const val = async <T>(userId: string, query: ReturnType<typeof sql>) => (await as(userId, (tx) => tx.execute<{ v: T }>(query)))[0]!.v;
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;
async function pg(p: Promise<unknown>): Promise<{ code?: string; message?: string }> {
  try {
    await p;
    return {};
  } catch (e) {
    const err = e as { code?: string; message?: string; cause?: { code?: string; message?: string } };
    return { code: err.cause?.code ?? err.code ?? "unknown", message: err.cause?.message ?? err.message };
  }
}
const code = async (p: Promise<unknown>) => (await pg(p)).code;

type Row = { sub_account_id: string; self_managed: boolean; conversation_id: string | null; last: unknown; last_message_at: string | null; unread: number };
const rail = (user: string) => val<{ clients: Row[]; client_dms: { sub_account_id: string }[] }>(user, sql`select app.comm_hub_rail(${agency}) as v`);
const railRow = async (user: string, id = sub) => (await rail(user)).clients.find((c) => c.sub_account_id === id);
const general = async (id: string) => (await one<{ id: string }>(sql`select id from comm_topics where conversation_id = ${id} and is_default`)).id;
const post = async (user: string, conv: string, body: string) =>
  val<string>(user, sql`select app.comm_post_message(${await general(conv)}::uuid, ${body}, null::uuid, false, '{}'::uuid[], '[]'::jsonb) as v`);
const readable = (user: string, table: string, conv: string) => as(user, async (tx) => (await tx.execute(sql`select id from ${sql.raw(table)} where conversation_id = ${conv}`)).length);
const manage = (to: "managed" | "self") => val(U.owner, sql`select app.set_sub_account_management(${sub}, ${to}) as v`);
const pushed = async (id: string) => [...(await t.admin.execute<{ user_id: string }>(sql`select user_id from app.comm_push_rows(array[${id}]::uuid[])`))].map((r) => r.user_id).sort();

beforeAll(async () => {
  t = await createTestDb();
  for (const k of PEOPLE) U[k] = await t.createUser(`self-chat-${k}@example.com`);
  agency = await val<string>(U.owner, sql`select app.create_agency('Self Chat Agency', 'self-chat-agency') as v`);
  [sub, managed, own] = await as(U.owner, async (tx) =>
    (await tx.insert(subAccounts).values([
      { agencyId: agency, name: "Arali" }, { agencyId: agency, name: "Managed Co" }, { agencyId: agency, name: "Our workspace", kind: "internal" },
    ]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string, string]);
  await t.admin.insert(subAccountMembers).values([
    { agencyId: agency, subAccountId: sub, userId: U.mia, role: "admin" },
    { agencyId: agency, subAccountId: sub, userId: U.raj, role: "admin" },
    { agencyId: agency, subAccountId: managed, userId: U.other, role: "admin" },
  ]);
  await t.admin.insert(agencyMembers).values([{ agencyId: agency, userId: U.staff, role: "staff" }, { agencyId: agency, userId: U.assigned, role: "staff" }]);
  await t.admin.execute(sql`update memberships set data_scope = 'all' where user_id = ${U.staff} and agency_id = ${agency} and sub_account_id is null`);
  await as(U.owner, (tx) => tx.execute(sql`select app.assign_staff(${agency}, ${U.assigned}, ${sub}, (select id from roles where key = 'agency_staff' and agency_id is null))`));
  await as(U.owner, (tx) => tx.execute(sql`select app.set_agency_wide(${agency}, ${U.assigned}, null)`));
  await t.admin.insert(projects).values({ agencyId: agency, subAccountId: sub, name: "Funnel", status: "in_progress", operatorId: U.staff });
  chat = await val<string>(U.mia, sql`select app.comm_ensure_client_conversation(${sub}) as v`);
  dmChat = await val<string>(U.mia, sql`select app.comm_open_client_dm(${sub}, ${U.staff}) as v`);
  messageId = await post(U.mia, chat, "workshop header is broken");
  await post(U.mia, dmChat, "private workshop note");
  const ticket = (title: string, show: boolean) => val<string>(U.staff, sql`select app.comm_create_ticket(${messageId}::uuid, ${title}, 'high', null, ${U.staff}, ${show}, false) as v`);
  shown = await ticket("Shown", true);
  hidden = await ticket("Hidden", false);
  await val(U.staff, sql`select app.comm_call_save_settings(${agency}::uuid, ${U.staff}::uuid, true, '{mon,tue,wed,thu,fri,sat,sun}'::text[], '00:00', '23:59', 'Asia/Kolkata') as v`);
  for (const k of ["owner", "staff", "assigned", "mia", "raj", "other"] as const) {
    await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${U[k]}, ${`https://push.example.com/${k}`}, repeat('k', 87), repeat('a', 22))`);
  }
});

beforeEach(() => t.admin.update(subAccounts).set({ management: "self" }).where(eq(subAccounts.id, sub)));
afterAll(async () => {
  await t?.cleanup();
});

describe("what counts as self-managed", () => {
  it("a client account with management self; never a managed one or the agency's own workspace", async () => {
    const off = (id: string) => val<boolean>(U.owner, sql`select app.comm_agency_chat_off(${id}) as v`);
    expect(await off(sub)).toBe(true);
    expect(await off(managed)).toBe(false);
    expect(await off(own)).toBe(false);
    await t.admin.update(subAccounts).set({ management: "self" }).where(eq(subAccounts.id, own));
    expect(await off(own)).toBe(false);
    expect((await railRow(U.owner, own))!.conversation_id).not.toBeNull();
    expect(await code(withAnon(t.admin, (tx) => tx.execute(sql`select app.comm_agency_chat_off(${sub})`)))).toBe("42501");
  });

  it("the client can't switch itself back to managed", async () => {
    expect(await code(val(U.mia, sql`select app.set_sub_account_management(${sub}, 'managed') as v`))).toBe("42501");
    await as(U.mia, (tx) => tx.update(subAccounts).set({ management: "managed" }).where(eq(subAccounts.id, sub))).catch(() => undefined);
    expect((await one<{ m: string }>(sql`select management as m from sub_accounts where id = ${sub}`)).m).toBe("self");
  });
});

describe("the agency chat on a self-managed account", () => {
  it("is unreadable for the client's people and the agency's team, by id and in every table", async () => {
    for (const k of BOTH_SIDES) {
      for (const c of [chat, dmChat]) {
        expect(await val<boolean>(U[k], sql`select app.comm_can_read_conversation(${c}) as v`), k).toBe(false);
        for (const table of ["comm_messages", "comm_topics", "comm_attachments", "comm_callbacks", "comm_meetings", "comm_voice_notes"]) expect(await readable(U[k], table, c), `${k} ${table}`).toBe(0);
      }
      expect(await as(U[k], async (tx) => (await tx.execute(sql`select id from comm_conversations where id in (${chat}, ${dmChat})`)).length), k).toBe(0);
    }
  });

  it("can't be opened, posted to, called or searched from either side", async () => {
    const topic = await general(chat);
    for (const k of BOTH_SIDES) {
      const u = U[k];
      const open = await pg(val(u, sql`select app.comm_ensure_client_conversation(${sub}) as v`));
      expect(open.code, k).toBe("42501");
      expect(open.message, k).toContain("self-managed");
      const peer = (TEAM as readonly string[]).includes(k) ? U.mia : U.staff;
      const dm = await pg(val(u, sql`select app.comm_open_client_dm(${sub}, ${peer}) as v`));
      expect([dm.code, dm.message], k).toEqual(["42501", open.message]);
      expect(await code(post(u, chat, "hi")), k).toBe("42501");
      expect(await code(post(u, dmChat, "hi")), k).toBe("42501");
      expect(await code(val(u, sql`select app.comm_chat_upload_folder(${topic}) as v`)), k).toBe("42501");
      expect(await code(val(u, sql`select app.comm_create_topic(${chat}, 'Launch') as v`)), k).toBe("42501");
      expect(await code(val(u, sql`select app.comm_request_callback(${sub}, null, 'call me') as v`)), k).toBe("42501");
      expect(await code(val(u, sql`select app.comm_call_start(${sub}::uuid, 'v=0 offer', ${U.staff}::uuid) as v`)), k).toBe("42501");
      expect(await code(val(u, sql`select app.comm_call_start(${sub}::uuid, 'v=0 offer') as v`)), k).toBe("42501");
      expect(await code(val(u, sql`select app.comm_call_client(${sub}::uuid, ${U.mia}::uuid, 'v=0 offer') as v`)), k).toBe("42501");
      expect(await val(u, sql`select app.comm_call_availability(${sub}::uuid) as v`), k).toBeNull();
      expect(await val(u, sql`select app.comm_client_dms(${sub}) as v`), k).toEqual([]);
      expect(await val(u, sql`select app.comm_people(${chat}) as v`).catch(() => []), k).toEqual([]);
    }
    for (const k of TEAM) expect(await val(U[k], sql`select app.comm_search(${agency}, 'workshop') as v`), k).toEqual([]);
    expect(await code(val(U.mia, sql`select app.comm_edit_message(${messageId}, 'changed') as v`))).toBe("42501");
    expect(await code(val(U.mia, sql`select app.comm_delete_message(${messageId}) as v`))).toBe("42501");
  });

  it("notifies nobody: no push and no webhook, also for a message still queued from before", async () => {
    await manage("managed");
    const queued = await post(U.mia, chat, "anyone there?");
    const queuedDm = await post(U.mia, dmChat, "you there?");
    const sees = async (owner: string | null, c: string) => (await one<{ v: boolean }>(sql`select app.comm_webhook_sees(${agency}, ${owner}, ${c}, 'client') as v`)).v;
    expect(await pushed(queued)).toEqual([U.owner, U.staff, U.assigned, U.raj].sort());
    expect(await pushed(queuedDm)).toEqual([U.staff]);
    expect([await sees(null, chat), await sees(U.staff, chat)]).toEqual([true, true]);
    await manage("self");
    expect(await pushed(queued)).toEqual([]);
    expect(await pushed(queuedDm)).toEqual([]);
    expect([await sees(null, chat), await sees(U.staff, chat), await sees(U.staff, dmChat)]).toEqual([false, false, false]);
  });
});

describe("what stays", () => {
  it("the client in the agency's Client Hub, marked self-managed and with no chat, preview or unread count", async () => {
    for (const k of TEAM) {
      expect(await railRow(U[k]), k).toMatchObject({ self_managed: true, conversation_id: null, last: null, last_message_at: null, unread: 0 });
      expect((await rail(U[k])).client_dms, k).toEqual([]);
      expect(await val<boolean>(U[k], sql`select app.comm_team_on(${sub}) as v`), k).toBe(true); // projects go by this
    }
    expect(await railRow(U.owner, managed)).toMatchObject({ self_managed: false });
    expect(await as(U.staff, async (tx) => (await tx.select().from(projects).where(eq(projects.subAccountId, sub))).length)).toBe(1);
  });

  it("the agency's tickets from the chat before: the team still works on them, the client no longer sees them", async () => {
    const tickets = (user: string) => as(user, async (tx) => (await tx.execute<{ id: string }>(sql`select id from comm_tickets where sub_account_id = ${sub}`)).map((r) => r.id).sort());
    for (const k of TEAM) expect(await tickets(U[k]), k).toEqual([shown, hidden].sort());
    for (const k of ["mia", "raj", "other"] as const) expect(await tickets(U[k]), k).toEqual([]);
    await val(U.staff, sql`select app.comm_set_ticket_status(${hidden}, 'done') as v`);
    expect((await one<{ s: string }>(sql`select status as s from comm_tickets where id = ${hidden}`)).s).toBe("done");
    expect(await code(val(U.mia, sql`select app.comm_set_ticket_status(${shown}, 'done') as v`))).toBe("42501");
    // A new one comes from a message, so not while the chat is closed.
    expect(await code(val(U.staff, sql`select app.comm_create_ticket(${messageId}::uuid, 'New', 'low', null, null, false, false) as v`))).toBe("42501");
  });

  it("My team: the account's own people chat with each other, with pushes, and the agency still sees nothing", async () => {
    const channel = await val<string>(U.mia, sql`select app.comm_my_team_create_channel(${sub}::uuid, 'Sales', ${`{${U.raj}}`}::uuid[]) as v`);
    const dm = await val<string>(U.raj, sql`select app.comm_my_team_open_dm(${sub}::uuid, ${U.mia}::uuid) as v`);
    const inChannel = await post(U.mia, channel, "standup at 10");
    await post(U.raj, dm, "ok");
    expect(await readable(U.raj, "comm_messages", channel)).toBe(1);
    expect(await readable(U.mia, "comm_messages", dm)).toBe(1);
    expect(await pushed(inChannel)).toEqual([U.raj]);
    for (const k of TEAM) {
      expect(await readable(U[k], "comm_messages", channel), k).toBe(0);
      expect(await code(post(U[k], channel, "hi")), k).toBe("42501");
      expect(await val(U[k], sql`select app.comm_my_team(${sub}::uuid) as v`), k).toBeNull();
    }
  });

  it("another client the agency manages keeps its chat with the agency", async () => {
    const c = await val<string>(U.other, sql`select app.comm_ensure_client_conversation(${managed}) as v`);
    const id = await post(U.other, c, "hello agency");
    expect(await pushed(id)).toEqual([U.owner, U.staff].sort());
    expect(await readable(U.staff, "comm_messages", c)).toBe(1);
    expect((await railRow(U.staff, managed))!.unread).toBe(1);
  });
});

it("switching back to managed brings the chat back with its history", async () => {
  expect(await readable(U.mia, "comm_messages", chat)).toBe(0);
  await manage("managed");
  expect(await readable(U.mia, "comm_messages", chat)).toBeGreaterThan(0);
  expect(await val<string>(U.mia, sql`select app.comm_ensure_client_conversation(${sub}) as v`)).toBe(chat);
  await post(U.mia, chat, "back again");
  await post(U.staff, dmChat, "welcome back");
  expect(await railRow(U.staff)).toMatchObject({ self_managed: false, conversation_id: chat });
  expect(await as(U.mia, async (tx) => (await tx.execute(sql`select id from comm_tickets where sub_account_id = ${sub}`)).length)).toBe(1);
});
