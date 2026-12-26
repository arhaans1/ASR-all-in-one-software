import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withUser, type UserTx } from "../src/client";
import { agencyMembers, impersonationSessions, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Ticks, "Message info", quoted replies and last seen in Team Chat and the Client Hub (1526, docs/COMM-HUB.md "Ticks and
 * message info", "Quoted replies", "Online and last seen"), and the public.comm_* functions the browser calls itself.
 */

let t: TestDb;
const U = {} as Record<"owner" | "staff" | "late" | "boss" | "mia" | "raj" | "stranger", string>;
let agency: string;
let sub: string;

type Claims = Parameters<typeof withUser>[1];
const run = async <T>(claims: Claims, query: ReturnType<typeof sql>) => (await withUser(t.admin, claims, (tx: UserTx) => tx.execute<{ v: T }>(query)))[0]!.v;
const val = <T>(user: string, query: ReturnType<typeof sql>) => run<T>({ sub: user }, query);
const all = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))] as T[];
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => (await all<T>(query))[0] as T;
const code = async (p: Promise<unknown>) => {
  try {
    await p;
    return undefined;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
};
const main = async (conv: string) => (await one<{ id: string }>(sql`select id from comm_topics where conversation_id = ${conv} and is_default`)).id;
const post = (user: string, topic: string, body: string, replyTo: string | null = null) =>
  val<string>(user, sql`select app.comm_post_message(${topic}::uuid, ${body}, null::uuid, false, '{}'::uuid[], '[]'::jsonb, ${replyTo}::uuid) as v`);
const read = (user: string, topic: string) => val(user, sql`select public.comm_read(${user}::uuid, ${topic}::uuid) as v`);
const seen = (user: string, topic: string | null) => val<{ now: string; seen: Record<string, string> } | null>(user, sql`select public.comm_seen(${user}::uuid, ${agency}::uuid, ${topic}::uuid) as v`);
const delivered = (user: string, conv: string) => val(user, sql`select public.comm_delivered(${user}::uuid, ${conv}::uuid) as v`);
type Info = { sent_at: string; people: { id: string; name: string; label: string | null; read: boolean; read_at: string | null; delivered: boolean }[] };
const info = (user: string, m: string) => val<Info>(user, sql`select app.comm_message_info(${m}::uuid) as v`);
const receipts = (user: string, conv: string) => val<Record<string, Record<string, string>>>(user, sql`select app.comm_receipts(${conv}::uuid) as v`);
const pings = () => all<{ topic: string; private: boolean; payload: Record<string, string> }>(sql`select topic, private, payload from realtime.messages where event = 'receipt'`);
const quiet = () => t.admin.execute(sql`delete from realtime.messages`);
const group = (members: string[]) => val<string>(U.owner, sql`select app.comm_create_group(${agency}::uuid, ${`G ${Math.random()}`}, ${`{${[U.owner, ...members].join(",")}}`}::uuid[]) as v`);
const teamDm = (a: string, b: string) => val<string>(a, sql`select app.comm_my_team_open_dm(${sub}::uuid, ${b}::uuid) as v`);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "late", "boss", "mia", "raj", "stranger"] as const) U[k] = await t.createUser(`receipts-${k}@example.com`);
  // What Supabase Realtime has: sends are kept so the tests can read them.
  await t.admin.execute(sql.raw(`
    create schema realtime;
    create table realtime.messages (id bigint generated always as identity, topic text, event text, payload jsonb, private boolean);
    create function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql security definer as
      $$ insert into realtime.messages (topic, event, payload, private) values (topic, event, payload, private) $$;
    grant usage on schema realtime to authenticated, anon; grant execute on all functions in schema realtime to authenticated, anon;`));
  agency = await val<string>(U.owner, sql`select app.create_agency('Receipts', 'receipts') as v`);
  await val(U.stranger, sql`select app.create_agency('Elsewhere', 'receipts-elsewhere') as v`);
  await t.admin.insert(agencyMembers).values([{ agencyId: agency, userId: U.staff, role: "staff" }, { agencyId: agency, userId: U.late, role: "staff" }]);
  await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null) where agency_id = ${agency} and user_id in (${U.staff}, ${U.late})`);
  sub = (await withUser(t.admin, { sub: U.owner }, (tx) => tx.insert(subAccounts).values({ agencyId: agency, name: "Acme" }).returning({ id: subAccounts.id })))[0]!.id;
  await t.admin.insert(subAccountMembers).values([
    { agencyId: agency, subAccountId: sub, userId: U.boss, role: "admin" },
    { agencyId: agency, subAccountId: sub, userId: U.mia, role: "user", modules: ["contacts"] },
    { agencyId: agency, subAccountId: sub, userId: U.raj, role: "user", modules: ["contacts"] },
  ]);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("read receipts", () => {
  it("a group: who read it and when (the first time), who hasn't, and whether it reached them", async () => {
    const conv = await group([U.staff, U.late]);
    const topic = await main(conv);
    const m = await post(U.owner, topic, "Plan for today");
    let i = await info(U.owner, m);
    expect(i.people.map((p) => p.id).sort()).toEqual([U.staff, U.late].sort());
    expect(i.people.every((p) => !p.read && !p.delivered && p.read_at === null)).toBe(true);
    await quiet();
    await read(U.staff, topic);
    // The open chats hear it on the channel they already listen to: ids and a time only.
    const sent = await pings();
    expect(sent.map((s) => s.topic)).toEqual([`comm-${conv}`]);
    expect(Object.keys(sent[0]!.payload).filter((k) => k !== "id").sort()).toEqual(["conversation_id", "read_at", "topic_id", "user_id"]);
    const at = (await info(U.owner, m)).people.find((p) => p.id === U.staff)!;
    expect(at).toMatchObject({ read: true, delivered: true });
    expect(Date.parse(at.read_at!)).toBeGreaterThanOrEqual(Date.parse(i.sent_at));
    // Reading again with nothing new writes nothing and pings nobody.
    await quiet();
    await read(U.staff, topic);
    expect(await pings()).toEqual([]);
    expect(await all(sql`select 1 from comm_read_marks where user_id = ${U.staff} and topic_id = ${topic}`)).toHaveLength(1);
    // A later message and read don't change when the first was read.
    await post(U.owner, topic, "One more thing");
    await read(U.staff, topic);
    i = await info(U.owner, m);
    expect(i.people.find((p) => p.id === U.staff)!.read_at).toBe(at.read_at);
    expect(i.people.find((p) => p.id === U.late)).toMatchObject({ read: false, delivered: false });
    expect(Object.keys((await receipts(U.owner, conv))[topic]!)).toEqual(expect.arrayContaining([U.owner, U.staff]));
  });

  it("delivered: seen in another chat since it was sent, told to the open chats once", async () => {
    const conv = await val<string>(U.owner, sql`select app.comm_open_dm(${agency}::uuid, ${U.late}::uuid) as v`);
    await seen(U.late, null);
    const m = await post(U.owner, await main(conv), "Ping");
    expect((await info(U.owner, m)).people).toMatchObject([{ id: U.late, read: false, delivered: false }]);
    await quiet();
    await delivered(U.late, conv);
    await delivered(U.late, conv);
    expect((await pings()).map((p) => [p.topic, p.payload.user_id, !!p.payload.seen_at])).toEqual([[`comm-${conv}`, U.late, true]]);
    expect((await info(U.owner, m)).people).toMatchObject([{ id: U.late, read: false, delivered: true }]);
    // Someone who isn't in the chat changes nothing.
    await quiet();
    await delivered(U.staff, conv);
    expect(await pings()).toEqual([]);
  });

  it("someone added later doesn't count for older messages", async () => {
    const conv = await group([U.staff]);
    const m = await post(U.owner, await main(conv), "Before");
    await val(U.owner, sql`select app.comm_set_group_members(${conv}::uuid, ${`{${U.owner},${U.staff},${U.late}}`}::uuid[]) as v`);
    expect((await info(U.owner, m)).people.map((p) => p.id)).toEqual([U.staff]);
    const later = await post(U.owner, await main(conv), "After");
    expect((await info(U.owner, later)).people).toHaveLength(2);
  });

  it("a message read before it was moved stays read", async () => {
    const conv = await val<string>(U.owner, sql`select app.comm_ensure_client_conversation(${sub}::uuid) as v`);
    const to = await val<string>(U.owner, sql`select app.comm_create_topic(${conv}::uuid, 'Ads') as v`);
    const m = await post(U.owner, await main(conv), "About the ads");
    await read(U.boss, await main(conv));
    await val(U.owner, sql`select app.comm_move_message(${m}::uuid, ${to}::uuid) as v`);
    const people = (await info(U.owner, m)).people;
    expect(people.find((p) => p.id === U.boss)).toMatchObject({ read: true });
    expect(people.find((p) => p.id === U.mia)).toMatchObject({ read: false });
    expect(await val(U.owner, sql`select app.comm_read_before_move(${m}::uuid) as v`)).toContain(U.boss);
    // Only the author's to ask.
    expect(await val(U.staff, sql`select app.comm_read_before_move(${m}::uuid) as v`)).toBeNull();
  });

  it("only the author sees Message info, and only people in the chat see receipts", async () => {
    const conv = await group([U.staff]);
    const topic = await main(conv);
    const m = await post(U.owner, topic, "Mine");
    await read(U.staff, topic);
    for (const who of [U.staff, U.late, U.boss, U.stranger]) expect(await code(info(who, m))).toBe("42501");
    for (const who of [U.late, U.boss, U.stranger]) expect(await receipts(who, conv)).toEqual({});
    // Reading a topic that isn't theirs does nothing.
    await read(U.stranger, topic);
    await read(U.late, topic);
    expect(await all(sql`select 1 from comm_reads where topic_id = ${topic} and user_id in (${U.stranger}, ${U.late})`)).toEqual([]);
    await val(U.owner, sql`select app.comm_delete_message(${m}::uuid) as v`);
    expect(await code(info(U.owner, m))).toBe("42501");
  });

  it("marks: your own rows only, nothing written directly, nothing signed out", async () => {
    const rows = (user: string) => withUser(t.admin, { sub: user }, async (tx) => [...(await tx.execute<{ user_id: string }>(sql`select user_id from comm_read_marks`))].map((r) => r.user_id));
    const mine = await rows(U.staff);
    expect(mine.length).toBeGreaterThan(0);
    expect(new Set(mine)).toEqual(new Set([U.staff]));
    expect(await rows(U.stranger)).toEqual([]);
    expect(await code(withUser(t.admin, { sub: U.staff }, (tx) => tx.execute(sql`update comm_read_marks set read_at = now()`)))).toBe("42501");
    expect(await code(withUser(t.admin, { sub: U.staff }, (tx) => tx.execute(sql`delete from comm_read_marks`)))).toBe("42501");
    expect(await code(withAnon(t.admin, (tx) => tx.execute(sql`select 1 from comm_read_marks`)))).toBe("42501");
  });
});

describe("My team's receipts stay in My team", () => {
  it("only on each person's own private channel, and nothing for the agency", async () => {
    const conv = await teamDm(U.mia, U.raj);
    const topic = await main(conv);
    const m = await post(U.mia, topic, "Between us");
    await quiet();
    await read(U.raj, topic);
    const sent = await pings();
    expect(sent.map((s) => [s.topic, s.private])).toEqual([[`comm-my-${U.mia}`, true]]);
    expect((await info(U.mia, m)).people).toMatchObject([{ id: U.raj, read: true }]);
    for (const who of [U.owner, U.staff, U.boss]) {
      expect(await receipts(who, conv)).toEqual({});
      expect(await code(info(who, m))).toBe("42501");
    }
  });
});

describe("quoted replies", () => {
  it("quote a message of the same topic, in the topic itself (not its thread)", async () => {
    const conv = await group([U.staff]);
    const topic = await main(conv);
    const m = await post(U.owner, topic, "Lunch?");
    const r = await post(U.staff, topic, "Yes!", m);
    expect(await one(sql`select reply_to_id, parent_id from comm_messages where id = ${r}`)).toEqual({ reply_to_id: m, parent_id: null });
    expect(await one(sql`select reply_count from comm_messages where id = ${m}`).catch(() => ({ reply_count: 0 }))).toEqual({ reply_count: 0 });
    // Not one from another chat (it would show there), nor a deleted one.
    const other = await post(U.owner, await main(await group([U.late])), "Secret");
    expect(await code(post(U.staff, topic, "peek", other))).toBe("22023");
    await val(U.owner, sql`select app.comm_delete_message(${m}::uuid) as v`);
    expect(await code(post(U.staff, topic, "again", m))).toBe("22023");
  });
});

describe("called straight from the browser", () => {
  it("last seen: one row a person, and the open chat's people come back with it", async () => {
    const conv = await group([U.staff]);
    const topic = await main(conv);
    expect(await seen(U.staff, null)).toBeNull();
    const first = await one<{ at: Date }>(sql`select last_seen_at as at from comm_presence where user_id = ${U.staff}`);
    const s = (await seen(U.owner, topic))!;
    expect(Object.keys(s.seen).sort()).toEqual([U.owner, U.staff].sort());
    expect(Date.parse(s.now)).toBeGreaterThanOrEqual(new Date(first.at).getTime() - 1);
    await seen(U.staff, topic);
    expect(await all(sql`select 1 from comm_presence where user_id = ${U.staff}`)).toHaveLength(1);
    // Someone else's topic tells nothing.
    expect(await seen(U.stranger, topic)).toBeNull();
    const people = await val<{ id: string; last_seen_at: string | null }[]>(U.owner, sql`select app.comm_people(${conv}::uuid) as v`);
    expect(people.find((p) => p.id === U.staff)!.last_seen_at).not.toBeNull();
  });

  it("does nothing for someone else, during \"Log in as\", or before the second sign-in step", async () => {
    const conv = await val<string>(U.owner, sql`select app.comm_ensure_client_conversation(${sub}::uuid) as v`);
    const topic = await main(conv);
    await post(U.owner, topic, "Read me");
    await t.admin.execute(sql`delete from comm_presence where user_id = ${U.raj}`);
    const calls = (claims: Claims, me: string) => Promise.all([
      run(claims, sql`select public.comm_seen(${me}::uuid, ${agency}::uuid, ${topic}::uuid) as v`),
      run(claims, sql`select public.comm_read(${me}::uuid, ${topic}::uuid) as v`),
      run(claims, sql`select public.comm_delivered(${me}::uuid, ${conv}::uuid) as v`),
    ]);
    const nothing = async () => {
      expect(await all(sql`select 1 from comm_presence where user_id = ${U.raj}`)).toEqual([]);
      expect(await all(sql`select 1 from comm_reads where user_id = ${U.raj} and topic_id = ${topic}`)).toEqual([]);
    };
    // The page shows one person, the browser's session is the owner's.
    await calls({ sub: U.owner }, U.raj);
    await nothing();
    const [imp] = await t.admin.insert(impersonationSessions).values({ agencyId: agency, subAccountId: sub, impersonatorUserId: U.owner, targetUserId: U.raj, expiresAt: new Date(Date.now() + 600_000) }).returning({ id: impersonationSessions.id });
    await calls({ sub: U.raj, imp: imp!.id }, U.raj);
    await run({ sub: U.raj, imp: imp!.id }, sql`select app.comm_mark_read(${topic}::uuid) as v`);
    await nothing();
    await t.admin.execute(sql`insert into auth.mfa_factors (id, user_id, status) values (gen_random_uuid(), ${U.raj}, 'verified')`);
    await calls({ sub: U.raj, aal: "aal1" }, U.raj);
    await nothing();
    await calls({ sub: U.raj, aal: "aal2" }, U.raj);
    expect(await all(sql`select 1 from comm_reads where user_id = ${U.raj} and topic_id = ${topic}`)).toHaveLength(1);
  });

  it("only signed-in people can call them, and nothing else of the chats is in public", async () => {
    const fns = await all(sql`select p.proname as name, has_function_privilege('anon', p.oid, 'execute') as anon, has_function_privilege('authenticated', p.oid, 'execute') as signed_in
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'comm\\_%' order by 1`);
    expect(fns).toEqual(["comm_delivered", "comm_read", "comm_seen"].map((name) => ({ name, anon: false, signed_in: true })));
    const inner = await all(sql`select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app' and p.proname in ('comm_receipt_ping', 'comm_on_read', 'comm_delivered', 'comm_direct_ok') and has_function_privilege('authenticated', p.oid, 'execute')`);
    expect(inner).toEqual([]);
  });
});
