import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { migrationsFolder } from "../src/migrate";
import { agencyMembers, impersonationSessions, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Team Chat's "My team" (1516, docs/COMM-HUB.md "My team"): private to the client account's own people. The agency's
 * owner, staff and assigned staff, someone on both teams, a "Log in as" session, an owner visit, another client account
 * and another agency get nothing: no rows in any table, 42501 from every function, no call room, no push, no Realtime
 * event, no webhook and no activity log line.
 */

let t: TestDb;
const PEOPLE = ["owner", "staff", "assigned", "both", "platform", "boss", "mia", "raj", "zed", "otherClient", "otherAgency"] as const;
const U = {} as Record<(typeof PEOPLE)[number], string>;
let agency: string;
let subA: string;
let subB: string;
let imp: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const val = async <T>(userId: string, query: ReturnType<typeof sql>) => (await as(userId, (tx) => tx.execute<{ v: T }>(query)))[0]!.v;
const all = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await all<T>(query))[0] as T;
async function pg(p: Promise<unknown>): Promise<{ code?: string; hint?: string; message?: string } | undefined> {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string; hint?: string; message?: string } };
    return { code: err.cause?.code ?? err.code, hint: err.cause?.hint, message: err.cause?.message };
  }
}
const code = async (p: Promise<unknown>) => (await pg(p))?.code;
const ids = (list: string[]) => `{${list.join(",")}}`;

/** Everyone who must get nothing, each as they'd really come in. */
const outsiders = (): [string, <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>][] => [
  ["the agency's owner", (fn) => as(U.owner, fn)],
  ["agency staff", (fn) => as(U.staff, fn)],
  ["agency staff assigned to this client", (fn) => as(U.assigned, fn)],
  ["someone on the agency's team with a login on the account too", (fn) => as(U.both, fn)],
  ["the platform's owner on an owner visit", (fn) => as(U.platform, fn)],
  ["the agency's owner logged in as a member", (fn) => withUser(t.admin, { sub: U.mia, imp }, fn)],
  ["another client account's admin", (fn) => as(U.otherClient, fn)],
  ["another agency's owner", (fn) => as(U.otherAgency, fn)],
];

type Rail = {
  me: string; can_manage: boolean;
  channels: { conversation_id: string; name: string; members: number; unread: number; on_huddle: number; last: { body: string } | null }[];
  teammates: { user_id: string; name: string; role: string; conversation_id: string | null; unread: number }[];
};
const rail = (user: string, sub = subA) => val<Rail | null>(user, sql`select app.comm_my_team(${sub}::uuid) as v`);
const create = (user: string, name: string, members: string[], sub = subA) => val<string>(user, sql`select app.comm_my_team_create_channel(${sub}::uuid, ${name}, ${ids(members)}::uuid[]) as v`);
const setMembers = (user: string, ch: string, members: string[]) => val(user, sql`select app.comm_my_team_set_members(${ch}::uuid, ${ids(members)}::uuid[]) as v`);
const dm = (user: string, other: string, sub = subA) => val<string>(user, sql`select app.comm_my_team_open_dm(${sub}::uuid, ${other}::uuid) as v`);
const main = async (conv: string) => (await one<{ id: string }>(sql`select id from comm_topics where conversation_id = ${conv} and is_default`)).id;
const post = (user: string, topic: string, body: string, parent: string | null = null, files: unknown[] = [], mentions: string[] = []) =>
  val<string>(user, sql`select app.comm_post_message(${topic}::uuid, ${body}, ${parent}::uuid, false, ${ids(mentions)}::uuid[], ${JSON.stringify(files)}::jsonb) as v`);
const readable = (user: string, conv: string) => as(user, async (tx) => (await tx.execute(sql`select id from comm_messages where conversation_id = ${conv}`)).length);
const page = {} as Record<string, string>;
const S = (u: string) => (page[u] ??= randomUUID());
const ringUp = (user: string, to: string, sub = subA) => val<{ room: string; invite: string }>(user, sql`select app.comm_my_team_call(${sub}::uuid, ${to}::uuid, ${S(user)}::uuid) as v`);
const huddle = (user: string, conv: string) => val<string>(user, sql`select app.comm_room_huddle_join(${conv}::uuid, ${S(user)}::uuid) as v`);
type Sync = { ended?: boolean; kind: string; side: string; title: string | null; can_add: boolean; sub_account_id: string; people: { id: string; side: string; state: string; camera: boolean }[] };
const sync = (user: string, room: string) => val<Sync | null>(user, sql`select app.comm_room_sync(${room}::uuid, ${S(user)}::uuid, false) as v`);
const TABLES = ["comm_conversations", "comm_conversation_members", "comm_topics", "comm_messages", "comm_attachments", "comm_reactions", "comm_call_rooms", "comm_call_room_members", "comm_call_room_signals"];

beforeAll(async () => {
  t = await createTestDb();
  for (const k of PEOPLE) U[k] = await t.createUser(`my-team-${k.toLowerCase()}@example.com`);
  // What Supabase Realtime has: sends are kept so the tests can read who they went to.
  await t.admin.execute(sql.raw(`
    create schema realtime;
    create table realtime.messages (id bigint generated always as identity, topic text, event text, payload jsonb, private boolean);
    alter table realtime.messages enable row level security;
    create function realtime.topic() returns text language sql stable as $$ select current_setting('realtime.topic', true) $$;
    create function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql security definer as
      $$ insert into realtime.messages (topic, event, payload, private) values (topic, event, payload, private) $$;
    grant usage on schema realtime to authenticated, anon; grant select on realtime.messages to authenticated, anon;
    grant execute on all functions in schema realtime to authenticated, anon;`));
  const policy = (await readFile(join(migrationsFolder, "1516_my_team.sql"), "utf8")).split("--> statement-breakpoint").find((s) => s.includes("CREATE POLICY comm_my_receive"))!;
  await t.admin.execute(sql.raw(policy));

  agency = await val<string>(U.owner, sql`select app.create_agency('My Agency', 'my-team-agency') as v`);
  await val<string>(U.otherAgency, sql`select app.create_agency('Other Agency', 'my-team-other') as v`);
  [subA, subB] = await as(U.owner, async (tx) =>
    (await tx.insert(subAccounts).values([{ agencyId: agency, name: "Acme" }, { agencyId: agency, name: "Bravo" }]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string]);
  await t.admin.insert(agencyMembers).values([U.staff, U.assigned, U.both].map((userId) => ({ agencyId: agency, userId, role: "staff" as const })));
  await t.admin.insert(subAccountMembers).values([
    { agencyId: agency, subAccountId: subA, userId: U.boss, role: "admin" },
    { agencyId: agency, subAccountId: subA, userId: U.mia, role: "user", modules: ["contacts"] },
    { agencyId: agency, subAccountId: subA, userId: U.raj, role: "user", modules: ["contacts"] },
    { agencyId: agency, subAccountId: subA, userId: U.zed, role: "user", modules: ["contacts"] },
    { agencyId: agency, subAccountId: subA, userId: U.both, role: "admin" },
    { agencyId: agency, subAccountId: subB, userId: U.otherClient, role: "admin" },
  ]);
  await as(U.owner, (tx) => tx.execute(sql`select app.assign_staff(${agency}, ${U.assigned}, ${subA}, (select id from roles where key = 'agency_staff' and agency_id is null))`));
  await as(U.owner, (tx) => tx.execute(sql`select app.set_agency_wide(${agency}, ${U.assigned}, null)`));
  await t.admin.execute(sql`insert into platform_admins (user_id, role) values (${U.platform}, 'owner')`);
  await as(U.platform, (tx) => tx.execute(sql`select app.owner_open(${agency}::uuid, ${subA}::uuid, null)`));
  const [s] = await t.admin.insert(impersonationSessions).values({ agencyId: agency, subAccountId: subA, impersonatorUserId: U.owner, targetUserId: U.mia, expiresAt: new Date(Date.now() + 3_600_000) }).returning();
  imp = s!.id;
});
afterAll(async () => {
  await t?.cleanup();
});
beforeEach(async () => {
  await t.admin.execute(sql`delete from comm_conversations; delete from comm_push_queue; delete from comm_webhook_queue; delete from audit_log; delete from realtime.messages`);
});

describe("My team belongs to the account's own people", () => {
  it("starts empty: no channel is made for everyone, and the agency's team isn't on the list", async () => {
    const r = (await rail(U.boss))!;
    expect(r.channels).toEqual([]);
    expect(r.teammates.map((p) => p.user_id).sort()).toEqual([U.mia, U.raj, U.zed].sort());
    expect(r.can_manage).toBe(true);
    expect((await rail(U.mia))!.can_manage).toBe(false);
    // Opening it made nothing.
    expect(await all(sql`select id from comm_conversations where kind in ('account_group', 'account_dm')`)).toEqual([]);
  });

  it("isn't there on an internal workspace: chats from before are hidden, not deleted", async () => {
    const ch = await create(U.boss, "Sales", [U.mia]);
    const topic = await main(ch);
    await post(U.mia, topic, "From before");
    const talk = await dm(U.boss, U.mia);
    const room = await huddle(U.mia, ch);
    await t.admin.execute(sql`delete from realtime.messages`);
    await t.admin.execute(sql`update sub_accounts set kind = 'internal' where id = ${subA}`);
    try {
      for (const user of [U.boss, U.mia, U.raj]) {
        expect(await rail(user)).toBeNull();
        for (const table of ["comm_conversations", "comm_messages", "comm_topics", "comm_conversation_members", "comm_call_rooms"]) {
          const col = table === "comm_conversations" ? "id" : "conversation_id";
          expect(await as(user, async (tx) => (await tx.execute(sql.raw(`select 1 from public.${table} where ${col} in ('${ch}', '${talk}')`))).length), table).toBe(0);
        }
        expect(await val(user, sql`select app.comm_room_can_read(${room}::uuid) as v`)).toBe(false);
      }
      for (const refused of [() => create(U.boss, "More", [U.mia]), () => setMembers(U.boss, ch, [U.raj]), () => dm(U.boss, U.mia), () => dm(U.mia, U.raj), () => ringUp(U.boss, U.mia), () => post(U.mia, topic, "hi"), () => huddle(U.boss, ch)])
        expect(await code(refused())).toBe("42501");
      // Nothing new was made, and nobody is pinged about the old ones.
      expect(await all(sql`select id from comm_conversations where sub_account_id = ${subA} and kind in ('account_group', 'account_dm')`)).toHaveLength(2);
      expect(await all(sql`select 1 from app.comm_participant_ids(${ch}::uuid)`)).toEqual([]);
      expect(await all(sql`select 1 from realtime.messages`)).toEqual([]);
    } finally {
      await t.admin.execute(sql`update sub_accounts set kind = 'client' where id = ${subA}`);
    }
    expect((await rail(U.mia))!.channels).toMatchObject([{ conversation_id: ch, name: "Sales" }]);
    expect(await readable(U.boss, ch)).toBe(1);
  });

  it("gives nothing to anyone else, in any table or function", async () => {
    const ch = await create(U.boss, "Sales", [U.mia, U.raj]);
    const topic = await main(ch);
    const path = `${agency}/comm/${ch}/${randomUUID()}.pdf`;
    const msg = await post(U.mia, topic, "Our own numbers", null, [{ bucket: "library", storage: "supabase", path, name: "n.pdf", mime: "application/pdf", size: 10 }]);
    await val(U.raj, sql`select app.comm_react(${msg}::uuid, '👍', true) as v`);
    const talk = await dm(U.boss, U.mia);
    await post(U.boss, await main(talk), "Just us two");
    const room = await huddle(U.mia, ch);
    await huddle(U.raj, ch);
    await val(U.mia, sql`select app.comm_room_signal(${room}::uuid, ${S(U.mia)}::uuid, ${JSON.stringify([{ to: U.raj, session: S(U.raj), payload: { t: "offer" } }])}::jsonb) as v`);
    const { invite } = await ringUp(U.boss, U.zed);
    const mine = (await all<{ id: string }>(sql`select id from comm_conversations where kind in ('account_group', 'account_dm')`)).map((c) => c.id);
    expect(mine).toHaveLength(3);
    expect(await readable(U.raj, ch)).toBe(1);

    for (const [who, run] of outsiders()) {
      const count = (table: string, col = "conversation_id") => run(async (tx) => (await tx.execute(sql.raw(`select 1 from public.${table} where ${col} in (${mine.map((c) => `'${c}'`).join(",")})`))).length);
      for (const table of TABLES) {
        if (table === "comm_call_room_members" || table === "comm_call_room_signals") {
          expect(await run(async (tx) => (await tx.execute(sql.raw(`select 1 from public.${table} where sub_account_id = '${subA}'`))).length), `${who}: ${table}`).toBe(0);
        } else expect(await count(table, table === "comm_conversations" ? "id" : "conversation_id"), `${who}: ${table}`).toBe(0);
      }
      const f = async <T>(q: ReturnType<typeof sql>) => (await run((tx) => tx.execute<{ v: T }>(q)))[0]!.v;
      expect(await f(sql`select app.comm_can_read_conversation(${ch}::uuid) as v`), who).toBe(false);
      expect(await f(sql`select app.comm_can_read_conversation(${talk}::uuid) as v`), who).toBe(false);
      expect(await f(sql`select app.comm_is_operator(${ch}::uuid) as v`), who).toBe(false);
      expect(await f(sql`select app.comm_people(${ch}::uuid) as v`), who).toEqual([]);
      expect(await f(sql`select app.comm_my_team(${subA}::uuid) as v`), who).toBeNull();
      expect(await f(sql`select app.comm_room_huddle(${ch}::uuid) as v`), who).toBeNull();
      expect(await f(sql`select app.comm_room_can_read(${room}::uuid) as v`), who).toBe(false);
      expect(await f(sql`select app.comm_room_sync(${room}::uuid, ${randomUUID()}::uuid, false) as v`).then((v) => (v as Sync | null)?.people ?? null), who).toBeNull();
      expect(await f(sql`select app.comm_room_incoming() as v`), who).toEqual([]);
      const s = randomUUID();
      for (const [name, q] of Object.entries({
        post: sql`select app.comm_post_message(${topic}::uuid, 'hi') as v`,
        reply: sql`select app.comm_post_message(${topic}::uuid, 'hi', ${msg}::uuid) as v`,
        edit: sql`select app.comm_edit_message(${msg}::uuid, 'x') as v`,
        delete: sql`select app.comm_delete_message(${msg}::uuid) as v`,
        react: sql`select app.comm_react(${msg}::uuid, '👍', true) as v`,
        mute: sql`select app.comm_set_muted(${ch}::uuid, true) as v`,
        topic: sql`select app.comm_create_topic(${ch}::uuid, 'Peek') as v`,
        move: sql`select app.comm_move_message(${msg}::uuid, ${topic}::uuid) as v`,
        ticket: sql`select app.comm_create_ticket(${msg}::uuid, 'T', 'low', null, null, false, false) as v`,
        folder: sql`select app.comm_chat_upload_folder(${topic}::uuid) as v`,
        channels: sql`select app.comm_my_team_channels(${subA}::uuid) as v`,
        create: sql`select app.comm_my_team_create_channel(${subA}::uuid, 'Ours', '{}') as v`,
        rename: sql`select app.comm_my_team_rename_channel(${ch}::uuid, 'Ours') as v`,
        members: sql`select app.comm_my_team_set_members(${ch}::uuid, ${ids([U.owner, U.both, U.otherClient])}::uuid[]) as v`,
        archive: sql`select app.comm_my_team_archive_channel(${ch}::uuid, true) as v`,
        dm: sql`select app.comm_my_team_open_dm(${subA}::uuid, ${U.raj}::uuid) as v`,
        call: sql`select app.comm_my_team_call(${subA}::uuid, ${U.raj}::uuid, ${s}::uuid) as v`,
        huddle: sql`select app.comm_room_huddle_join(${ch}::uuid, ${s}::uuid) as v`,
        join: sql`select app.comm_room_join(${room}::uuid, ${s}::uuid) as v`,
        answer: sql`select app.comm_room_accept(${invite}::uuid, ${s}::uuid) as v`,
        signal: sql`select app.comm_room_signal(${room}::uuid, ${s}::uuid, '[]'::jsonb) as v`,
        camera: sql`select app.comm_room_camera(${room}::uuid, ${s}::uuid, true) as v`,
        groupMembers: sql`select app.comm_set_group_members(${ch}::uuid, ${ids([U.owner])}::uuid[]) as v`,
        groupRename: sql`select app.comm_update_group(${ch}::uuid, 'x') as v`,
      })) {
        expect(await code(run((tx) => tx.execute(q))), `${who}: ${name}`).toBe("42501");
      }
      for (const table of TABLES.filter((x) => x !== "comm_call_room_signals")) {
        expect(await code(run((tx) => tx.execute(sql.raw(`delete from public.${table}`)))), `${who}: delete ${table}`).toBe("42501");
      }
    }
    // The agency's own tools: the rail, search and groups say nothing of it.
    const hub = JSON.stringify([
      await val(U.owner, sql`select app.comm_hub_rail(${agency}::uuid) as v`),
      await val(U.owner, sql`select app.comm_search(${agency}::uuid, 'numbers') as v`),
      await val(U.owner, sql`select app.comm_list_groups(${agency}::uuid) as v`),
    ]);
    for (const secret of [...mine, "Sales", "Our own numbers", "Just us two"]) expect(hub).not.toContain(secret);
    // Signed out: nothing at all.
    expect(await code(withAnon(t.admin, (tx) => tx.execute(sql`select 1 from comm_reactions`)))).toBe("42501");
    expect(await code(withAnon(t.admin, (tx) => tx.execute(sql`select app.comm_my_team(${subA}::uuid)`)))).toBe("42501");
    // And nothing changed.
    expect(await readable(U.boss, ch)).toBe(1);
  });

  it("keeps it out of the agency's activity log, webhooks and Realtime", async () => {
    await t.admin.execute(sql`insert into comm_hub_webhooks (agency_id, name, url, signing_secret, chat_types, enabled) values (${agency}, 'All', 'https://example.com/hook', 'x', '{client,internal_team,group,dm}', true)`).catch(() => {});
    const ch = await create(U.boss, "Payroll", [U.mia]);
    const topic = await main(ch);
    const m = await post(U.mia, topic, "first");
    await val(U.mia, sql`select app.comm_edit_message(${m}::uuid, 'second') as v`);
    await val(U.boss, sql`select app.comm_react(${m}::uuid, '🎉', true) as v`);
    await val(U.mia, sql`select app.comm_typing(${topic}::uuid) as v`);
    await val(U.mia, sql`select app.comm_delete_message(${m}::uuid) as v`);
    await val(U.boss, sql`select app.comm_my_team_rename_channel(${ch}::uuid, 'Pay') as v`);
    await huddle(U.mia, ch);
    await ringUp(U.boss, U.raj);
    const logged = await all<{ entity_type: string; agency_id: string | null; sub_account_id: string | null }>(sql`select entity_type, agency_id, sub_account_id from audit_log`);
    expect(new Set(logged.map((l) => l.entity_type))).toEqual(new Set(["comm_conversations", "comm_conversation_members", "comm_messages", "comm_reactions", "comm_call_rooms", "comm_call_room_members"]));
    expect(logged.every((l) => l.agency_id === null && l.sub_account_id === null)).toBe(true);
    for (const [who, run] of outsiders()) expect(await run(async (tx) => (await tx.execute(sql`select 1 from audit_log where entity_type like 'comm_%'`)).length), who).toBe(0);
    expect(await all(sql`select 1 from comm_webhook_queue`)).toEqual([]);

    const sent = await all<{ topic: string; event: string; private: boolean }>(sql`select topic, event, private from realtime.messages`);
    expect(sent.length).toBeGreaterThan(5);
    expect(new Set(sent.map((x) => x.event))).toEqual(new Set(["changed", "typing", "call"]));
    expect(sent.every((x) => x.private)).toBe(true);
    expect(new Set(sent.map((x) => x.topic))).toEqual(new Set([U.boss, U.mia, U.raj].map((u) => `comm-my-${u}`)));
    // Only the person themselves can open their channel.
    const listen = (user: string, channel: string) => as(user, async (tx) => {
      await tx.execute(sql`select set_config('realtime.topic', ${channel}, true)`);
      return (await tx.execute(sql`select 1 from realtime.messages`)).length;
    });
    expect(await listen(U.mia, `comm-my-${U.mia}`)).toBeGreaterThan(0);
    for (const u of [U.owner, U.staff, U.both, U.boss, U.otherClient]) expect(await listen(u, `comm-my-${U.mia}`)).toBe(0);
  });

  it("the shared chat still logs, pings and reads as before", async () => {
    const conv = await val<string>(U.mia, sql`select app.comm_ensure_client_conversation(${subA}::uuid) as v`);
    const m = await post(U.mia, await main(conv), "hello agency");
    await val(U.mia, sql`select app.comm_edit_message(${m}::uuid, 'hello agency!') as v`);
    expect(await readable(U.owner, conv)).toBe(1);
    expect(await all(sql`select 1 from audit_log where entity_type = 'comm_messages' and agency_id = ${agency} and sub_account_id = ${subA}`)).toHaveLength(1);
    expect((await all<{ topic: string }>(sql`select distinct topic from realtime.messages`)).map((r) => r.topic).sort()).toEqual([`comm-${conv}`, `comm-rail-${agency}`].sort());
    // Emojis work here too (1526), read by both sides, and aren't an edit in the activity log.
    await val(U.owner, sql`select app.comm_react(${m}::uuid, '👍', true) as v`);
    expect(await as(U.mia, async (tx) => (await tx.execute(sql`select 1 from comm_reactions where message_id = ${m}`)).length)).toBe(1);
    expect(await code(val(U.otherClient, sql`select app.comm_react(${m}::uuid, '👍', true) as v`))).toBe("42501");
    expect(await all(sql`select 1 from audit_log where entity_type = 'comm_messages' and agency_id = ${agency} and sub_account_id = ${subA}`)).toHaveLength(1);
  });
});

describe("channels", () => {
  it("are made by the account's owner and admins, with the people they pick", async () => {
    expect(await code(create(U.mia, "Sales", [U.raj]))).toBe("42501");
    const ch = await create(U.boss, "  #Sales ", [U.mia, U.owner, U.both, U.otherClient]);
    // The agency's people and other accounts' are left out, whoever asks.
    const members = await all<{ user_id: string }>(sql`select user_id from comm_conversation_members where conversation_id = ${ch}`);
    expect(members.map((m) => m.user_id).sort()).toEqual([U.boss, U.mia].sort());
    expect((await rail(U.mia))!.channels.map((c) => [c.name, c.members])).toEqual([["Sales", 2]]);
    expect((await rail(U.raj))!.channels).toEqual([]);
    expect(await readable(U.raj, ch)).toBe(0);
    expect(await one(sql`select name from comm_topics where conversation_id = ${ch}`)).toEqual({ name: "Main" });
    expect((await pg(create(U.boss, "sales", [U.raj])))?.message).toContain("already a channel");
    expect(await code(create(U.boss, " ", [U.raj]))).toBe("22023");
    // Members can't manage it; admins can, topics too.
    for (const q of [sql`select app.comm_my_team_rename_channel(${ch}::uuid, 'x') as v`, sql`select app.comm_my_team_archive_channel(${ch}::uuid, true) as v`, sql`select app.comm_my_team_set_members(${ch}::uuid, ${ids([U.mia])}::uuid[]) as v`, sql`select app.comm_create_topic(${ch}::uuid, 'Leads') as v`])
      expect(await code(val(U.mia, q))).toBe("42501");
    await val(U.boss, sql`select app.comm_create_topic(${ch}::uuid, 'Leads') as v`);
    await val(U.boss, sql`select app.comm_my_team_rename_channel(${ch}::uuid, 'Sales team') as v`);
    expect((await rail(U.mia))!.channels[0]!.name).toBe("Sales team");
    expect(await as(U.mia, async (tx) => (await tx.execute(sql`select 1 from comm_topics where conversation_id = ${ch}`)).length)).toBe(2);
  });

  it("someone taken out reads nothing more and is off the huddle; an admin outside it sees its people, not its messages", async () => {
    const ch = await create(U.boss, "Ops", [U.mia, U.raj]);
    await post(U.mia, await main(ch), "hello");
    const room = await huddle(U.raj, ch);
    await huddle(U.mia, ch);
    await setMembers(U.boss, ch, [U.mia]);
    expect(await readable(U.raj, ch)).toBe(0);
    expect(await readable(U.boss, ch)).toBe(0);
    expect((await one<{ state: string }>(sql`select state from comm_call_room_members where room_id = ${room} and user_id = ${U.raj}`)).state).toBe("left");
    expect((await sync(U.mia, room))!.people.map((p) => p.id)).toEqual([U.mia]);
    expect(await val(U.boss, sql`select app.comm_my_team_channels(${subA}::uuid) as v`)).toMatchObject([{ id: ch, name: "Ops", archived: false, members: [U.mia], is_member: false }]);
    expect(await code(val(U.mia, sql`select app.comm_my_team_channels(${subA}::uuid) as v`))).toBe("42501");
    expect((await pg(setMembers(U.boss, ch, [U.owner])))?.message).toContain("at least one person");
  });

  it("archived: still readable, nothing new, its huddle over, and back when it's restored", async () => {
    const ch = await create(U.boss, "Old", [U.mia]);
    const topic = await main(ch);
    await post(U.mia, topic, "kept");
    const room = await huddle(U.mia, ch);
    await val(U.boss, sql`select app.comm_my_team_archive_channel(${ch}::uuid, true) as v`);
    expect((await rail(U.mia))!.channels).toEqual([]);
    expect(await readable(U.mia, ch)).toBe(1);
    expect(await code(post(U.mia, topic, "more"))).toBe("42501");
    expect(await code(huddle(U.mia, ch))).toBe("22023");
    expect((await one<{ ended_at: string | null }>(sql`select ended_at from comm_call_rooms where id = ${room}`)).ended_at).not.toBeNull();
    const other = await create(U.boss, "Old", [U.mia]);
    expect(await code(val(U.boss, sql`select app.comm_my_team_archive_channel(${ch}::uuid, false) as v`))).toBe("23505");
    await val(U.boss, sql`select app.comm_my_team_rename_channel(${other}::uuid, 'New') as v`);
    await val(U.boss, sql`select app.comm_my_team_archive_channel(${ch}::uuid, false) as v`);
    expect((await rail(U.mia))!.channels.map((c) => c.name)).toEqual(["New", "Old"]);
  });
});

describe("direct messages, threads, reactions and pushes", () => {
  it("are for the two people while both belong to the account", async () => {
    const talk = await dm(U.mia, U.raj);
    expect(await dm(U.raj, U.mia)).toBe(talk);
    await post(U.mia, await main(talk), "psst");
    expect((await rail(U.raj))!.teammates.find((p) => p.user_id === U.mia)).toMatchObject({ unread: 1, conversation_id: talk });
    expect(await readable(U.boss, talk)).toBe(0);
    for (const who of [U.owner, U.staff, U.assigned, U.both, U.otherClient]) expect(await code(dm(U.mia, who))).toBe("42501");
    expect(await code(dm(U.mia, U.mia))).toBe("22023");
    // Someone who joins the agency's team is out of My team at once.
    await t.admin.insert(agencyMembers).values({ agencyId: agency, userId: U.raj, role: "staff" });
    expect(await readable(U.raj, talk)).toBe(0);
    expect(await rail(U.raj)).toBeNull();
    expect(await readable(U.mia, talk)).toBe(0);
    await t.admin.execute(sql`delete from agency_members where user_id = ${U.raj} and agency_id = ${agency}`);
  });

  it("threads and reactions", async () => {
    const ch = await create(U.boss, "Threads", [U.mia, U.raj]);
    const topic = await main(ch);
    const root = await post(U.mia, topic, "Plan?");
    const reply = await post(U.raj, topic, "Yes", root);
    expect(await one(sql`select parent_id from comm_messages where id = ${reply}`)).toEqual({ parent_id: root });
    await val(U.raj, sql`select app.comm_react(${root}::uuid, '👍', true) as v`);
    await val(U.raj, sql`select app.comm_react(${root}::uuid, '👍', true) as v`);
    await val(U.boss, sql`select app.comm_react(${root}::uuid, '❤️', true) as v`);
    const seen = () => as(U.mia, async (tx) => [...(await tx.execute<{ emoji: string }>(sql`select emoji from comm_reactions where message_id = ${root} order by created_at`))].map((r) => r.emoji));
    expect(await seen()).toEqual(["👍", "❤️"]);
    await val(U.raj, sql`select app.comm_react(${root}::uuid, '👍', false) as v`);
    expect(await seen()).toEqual(["❤️"]);
    for (const bad of ["", "ok", "<b>", "👍 👍", "x".repeat(17)]) expect(await code(val(U.mia, sql`select app.comm_react(${root}::uuid, ${bad}, true) as v`))).toBe("22023");
    expect(await code(val(U.zed, sql`select app.comm_react(${root}::uuid, '👍', true) as v`))).toBe("42501");
  });

  it("pushes go only to the channel's other people, and open My team", async () => {
    for (const u of [U.owner, U.staff, U.boss, U.mia, U.raj, U.zed]) await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${u}, ${`https://push.example.com/${u}`}, repeat('p', 87), repeat('a', 22)) on conflict do nothing`);
    const ch = await create(U.boss, "Pushes", [U.mia, U.raj]);
    const topic = await main(ch);
    type Push = { user_id: string; title: string; body: string; link: string };
    const claim = async (m: string) => [...(await withService(t.admin, (tx) => tx.execute<Push>(sql`select * from app.comm_push_claim(${m}::uuid)`)))];
    const rows = await claim(await post(U.mia, topic, "Lunch?"));
    expect(rows.map((r) => r.user_id).sort()).toEqual([U.boss, U.raj].sort());
    expect(rows[0]).toMatchObject({ title: "#Pushes", link: `/s/${subA}/team-chat?tab=team&channel=${ch}&topic=${topic}` });
    const talk = await dm(U.mia, U.zed);
    expect(await claim(await post(U.mia, await main(talk), "Hi Zed"))).toMatchObject([{ user_id: U.zed, body: "Hi Zed", link: `/s/${subA}/team-chat?tab=team&with=${U.mia}` }]);
    await t.admin.execute(sql`delete from comm_call_rooms`);
    const { invite } = await ringUp(U.boss, U.zed);
    expect([...(await withService(t.admin, (tx) => tx.execute<Push>(sql`select * from app.comm_call_alert_claim('room', ${invite}::uuid)`)))]).toMatchObject([
      { user_id: U.zed, link: `/s/${subA}/team-chat?tab=team&with=${U.boss}&call=${invite}` }]);
  });

  it("files live in the chat's own private folder, and nowhere in the Library", async () => {
    const ch = await create(U.boss, "Files", [U.mia]);
    const topic = await main(ch);
    const file = (path: string, bucket = "library") => ({ bucket, storage: "r2", path, name: "a.pdf", mime: "application/pdf", size: 10 });
    const good = `${agency}/comm/${ch}/${randomUUID()}.pdf`;
    await post(U.mia, topic, "", null, [file(good)]);
    for (const bad of [`${subA}/chat/${randomUUID()}.pdf`, `${agency}/comm/${randomUUID()}/${randomUUID()}.pdf`]) expect(await code(post(U.mia, topic, "", null, [file(bad)]))).toBe("22023");
    expect(await code(post(U.mia, topic, "", null, [file(good, "media")]))).toBe("22023");
    expect(await all(sql`select 1 from media_assets where path like ${`%${ch}%`}`)).toEqual([]);
    // The storage rules read the path's first folder as an account: this one never is.
    expect(await val(U.owner, sql`select app.library_can(app.media_path_sub(${good})) as v`)).toBe(false);
    await t.admin.execute(sql`delete from comm_conversations where id = ${ch}`);
    expect(await all(sql`select path from storage_trash where path = ${good}`)).toHaveLength(1);
  });
});

describe("calls", () => {
  it("ring a teammate, connect, and leave a line in the two's messages", async () => {
    const { room, invite } = await ringUp(U.mia, U.raj);
    expect(await val(U.raj, sql`select app.comm_room_incoming() as v`)).toMatchObject([{ id: invite, kind: "direct", side: "account", sub_account_id: subA }]);
    await val(U.raj, sql`select app.comm_room_accept(${invite}::uuid, ${S(U.raj)}::uuid) as v`);
    await val(U.raj, sql`select app.comm_room_camera(${room}::uuid, ${S(U.raj)}::uuid, true) as v`);
    const s = (await sync(U.mia, room))!;
    expect(s).toMatchObject({ kind: "direct", side: "account", can_add: false });
    expect(s.people.map((p) => [p.id, p.side, p.camera])).toEqual([[U.mia, "account", false], [U.raj, "account", true]]);
    await val(U.raj, sql`select app.comm_room_leave(${room}::uuid, ${S(U.raj)}::uuid) as v`);
    const talk = await dm(U.mia, U.raj);
    expect(await one(sql`select sub_account_id, system_event ->> 'status' as status from comm_messages where conversation_id = ${talk}`)).toEqual({ sub_account_id: subA, status: "ended" });
    for (const who of [U.owner, U.staff, U.assigned, U.both, U.otherClient]) expect(await code(ringUp(U.mia, who))).toBe("42501");
  });

  it("huddles take the channel's people and can't be recorded", async () => {
    const ch = await create(U.boss, "Daily", [U.mia, U.raj]);
    const room = await huddle(U.boss, ch);
    expect(await huddle(U.mia, ch)).toBe(room);
    expect(await huddle(U.raj, ch)).toBe(room);
    expect(await code(huddle(U.zed, ch))).toBe("42501");
    expect(await sync(U.mia, room)).toMatchObject({ kind: "huddle", title: "Daily", people: [{ id: U.boss }, { id: U.mia }, { id: U.raj }] });
    expect((await rail(U.mia))!.channels[0]!.on_huddle).toBe(3);
    // The agency's recorder works on client calls only (comm_calls): a My team room isn't one, for either side.
    for (const u of [U.owner, U.boss]) {
      expect(await code(val(u, sql`select app.comm_recording_start(${room}::uuid, ${randomUUID()}::uuid, 'audio/webm', false) as v`)), u).toBeTruthy();
      expect(await code(val(u, sql`select app.comm_room_invite(null, ${room}::uuid, ${U.zed}::uuid) as v`))).toBe("42501");
    }
    expect(await all(sql`select 1 from comm_call_recordings`)).toEqual([]);
    expect(await all(sql`select 1 from comm_calls`)).toEqual([]);
  });
});
