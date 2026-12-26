import { sql } from "drizzle-orm";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser, type UserTx } from "../src/client";
import { agencyMembers, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Communication Hub (1453–1456, docs/COMM-HUB.md): who can read and post in client chats, Internal Team, groups and
 * DMs; topics, moving messages, unread counts, the rail's order, the push queue and the backfill.
 */

let t: TestDb;
const U = {} as Record<"owner" | "staff" | "staff2" | "staff3" | "suspended" | "clientA" | "clientB" | "otherOwner", string>;
let agency: string;
let otherAgency: string;
let subA: string;
let subB: string;
let otherSub: string;

const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const val = async <T>(userId: string, query: ReturnType<typeof sql>) => (await as(userId, (tx) => tx.execute<{ v: T }>(query)))[0]!.v;
const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;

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
const post = (user: string, topic: string, body: string, opts: { parent?: string; also?: boolean; mentions?: string[]; files?: unknown[] } = {}) =>
  val<string>(user, sql`select app.comm_post_message(${topic}::uuid, ${body}, ${opts.parent ?? null}::uuid, ${opts.also ?? false},
    ${`{${(opts.mentions ?? []).join(",")}}`}::uuid[], ${JSON.stringify(opts.files ?? [])}::jsonb) as v`);
const readable = (user: string, conv: string) =>
  as(user, async (tx) => (await tx.execute(sql`select id from comm_messages where conversation_id = ${conv}`)).length);
const seesConversation = (user: string, conv: string) =>
  as(user, async (tx) => (await tx.execute(sql`select id from comm_conversations where id = ${conv}`)).length === 1);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of Object.keys({ owner: 1, staff: 1, staff2: 1, staff3: 1, suspended: 1, clientA: 1, clientB: 1, otherOwner: 1 }) as (keyof typeof U)[]) {
    U[k] = await t.createUser(`comm-${k.toLowerCase()}@example.com`);
  }
  agency = await val<string>(U.owner, sql`select app.create_agency('Hub Agency', 'hub-agency') as v`);
  otherAgency = await val<string>(U.otherOwner, sql`select app.create_agency('Other Agency', 'other-hub-agency') as v`);
  await t.admin.insert(agencyMembers).values([
    { agencyId: agency, userId: U.staff, role: "staff" },
    { agencyId: agency, userId: U.staff2, role: "staff" },
    { agencyId: agency, userId: U.staff3, role: "staff" },
    { agencyId: agency, userId: U.suspended, role: "staff" },
  ]);
  await t.admin.execute(sql`update memberships set role_id = (select id from roles where key = 'agency_staff' and agency_id is null)
    where agency_id = ${agency} and sub_account_id is null and user_id in (${U.staff}, ${U.staff2}, ${U.staff3}, ${U.suspended})`);
  [subA, subB] = await as(U.owner, async (tx) =>
    (await tx.insert(subAccounts).values([{ agencyId: agency, name: "Acme" }, { agencyId: agency, name: "Bravo" }]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string],
  );
  otherSub = await as(U.otherOwner, async (tx) => (await tx.insert(subAccounts).values({ agencyId: otherAgency, name: "Elsewhere" }).returning({ id: subAccounts.id }))[0]!.id);
  await t.admin.insert(subAccountMembers).values([
    { agencyId: agency, subAccountId: subA, userId: U.clientA, role: "admin" },
    { agencyId: agency, subAccountId: subB, userId: U.clientB, role: "user", modules: ["contacts"] },
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("conversations made on their own", () => {
  it("every agency gets Internal Team and every client account its chat, each with # General", async () => {
    const rows = await t.admin.execute<{ kind: string; sub: string | null; topics: number }>(sql`
      select c.kind, c.sub_account_id as sub, (select count(*)::int from comm_topics tp where tp.conversation_id = c.id and tp.is_default and tp.name = 'General') as topics
      from comm_conversations c where c.agency_id = ${agency} order by c.kind, c.sub_account_id`);
    expect([...rows].map((r) => [r.kind, r.topics])).toEqual(expect.arrayContaining([["client", 1], ["client", 1], ["internal_team", 1]]));
    expect([...rows].filter((r) => r.kind === "client").map((r) => r.sub).sort()).toEqual([subA, subB].sort());
  });

  it("the backfill is safe to run again (no duplicates)", async () => {
    const backfill = await readFile(new URL("../migrations/1455_comm_hub_backfill.sql", import.meta.url), "utf8");
    const before = await one<{ c: number; tp: number }>(sql`select (select count(*)::int from comm_conversations) as c, (select count(*)::int from comm_topics) as tp`);
    for (const stmt of backfill.split("--> statement-breakpoint")) await t.admin.execute(sql.raw(stmt));
    for (const stmt of backfill.split("--> statement-breakpoint")) await t.admin.execute(sql.raw(stmt));
    expect(await one(sql`select (select count(*)::int from comm_conversations) as c, (select count(*)::int from comm_topics) as tp`)).toEqual(before);
  });

  it("a deleted client account isn't backfilled", async () => {
    const gone = await as(U.owner, async (tx) => (await tx.insert(subAccounts).values({ agencyId: agency, name: "Gone" }).returning({ id: subAccounts.id }))[0]!.id);
    await t.admin.execute(sql`delete from comm_conversations where sub_account_id = ${gone}`);
    await t.admin.execute(sql`update sub_accounts set deleted_at = now() where id = ${gone}`);
    const backfill = await readFile(new URL("../migrations/1455_comm_hub_backfill.sql", import.meta.url), "utf8");
    for (const stmt of backfill.split("--> statement-breakpoint")) await t.admin.execute(sql.raw(stmt));
    expect((await t.admin.execute(sql`select 1 from comm_conversations where sub_account_id = ${gone}`)).length).toBe(0);
  });
});

describe("who can read", () => {
  it("signed-out visitors get nothing from any table", async () => {
    for (const table of ["comm_conversations", "comm_conversation_members", "comm_topics", "comm_messages", "comm_attachments", "comm_reads", "comm_read_marks", "comm_presence", "comm_push_queue"]) {
      expect(await pgError(withAnon(t.admin, (tx) => tx.execute(sql.raw(`select * from public.${table}`))))).toBe("42501");
    }
  });

  it("people can't write to the tables directly", async () => {
    const conv = await clientConv(subA);
    expect(await pgError(as(U.owner, (tx) => tx.execute(sql`insert into comm_topics (conversation_id, agency_id, name) values (${conv}, ${agency}, 'Sneaky')`)))).toBe("42501");
    expect(await pgError(as(U.owner, (tx) => tx.execute(sql`delete from comm_messages`)))).toBe("42501");
    expect(await pgError(as(U.owner, (tx) => tx.execute(sql`select * from comm_push_queue`)))).toBe("42501");
  });

  it("client A can't read client B's chat; the agency's team reads both", async () => {
    const a = await clientConv(subA);
    const b = await clientConv(subB);
    await post(U.clientA, await general(a), "Hello from Acme");
    await post(U.clientB, await general(b), "Hello from Bravo");
    expect(await readable(U.clientA, a)).toBe(1);
    expect(await readable(U.clientA, b)).toBe(0);
    expect(await seesConversation(U.clientA, b)).toBe(false);
    expect(await pgError(post(U.clientA, await general(b), "sneaking in"))).toBe("42501");
    expect(await readable(U.staff, a)).toBe(1);
    expect(await readable(U.staff, b)).toBe(1);
    // Another agency's owner sees neither.
    expect(await readable(U.otherOwner, a)).toBe(0);
    expect(await seesConversation(U.otherOwner, await clientConv(otherSub))).toBe(true);
  });

  it("a client never sees internal chats or Team notes", async () => {
    const team = await val<string>(U.staff, sql`select app.comm_ensure_internal_team(${agency}::uuid) as v`);
    await post(U.staff, await general(team), "Internal only");
    expect(await seesConversation(U.clientA, team)).toBe(false);
    expect(await readable(U.clientA, team)).toBe(0);
    expect(await pgError(val(U.clientA, sql`select app.comm_ensure_internal_team(${agency}::uuid) as v`))).toBe("42501");
    expect(await pgError(val(U.clientA, sql`select app.comm_hub_rail(${agency}::uuid) as v`))).toBe("42501");
    expect(await val(U.clientA, sql`select app.comm_search(${agency}::uuid, 'internal') as v`)).toEqual([]);
    await t.admin.execute(sql`insert into team_notes (agency_id, sub_account_id, title, content) values (${agency}, ${subA}, 'Secret', 'agency only')`);
    expect(await as(U.clientA, async (tx) => (await tx.execute(sql`select 1 from team_notes`)).length)).toBe(0);
  });

  it("a suspended teammate is shut out", async () => {
    const team = await val<string>(U.owner, sql`select app.comm_ensure_internal_team(${agency}::uuid) as v`);
    expect(await readable(U.suspended, team)).toBeGreaterThan(0);
    await t.admin.execute(sql`update memberships set status = 'suspended' where user_id = ${U.suspended} and agency_id = ${agency}`);
    expect(await readable(U.suspended, team)).toBe(0);
    expect(await pgError(post(U.suspended, await general(team), "still here?"))).toBe("42501");
    expect(await pgError(val(U.suspended, sql`select app.comm_hub_rail(${agency}::uuid) as v`))).toBe("42501");
  });
});

describe("groups and DMs", () => {
  let group: string;

  it("only the agency owner makes groups", async () => {
    expect(await pgError(val(U.staff, sql`select app.comm_create_group(${agency}::uuid, 'Design', ${`{${U.staff}}`}::uuid[]) as v`))).toBe("42501");
    group = await val<string>(U.owner, sql`select app.comm_create_group(${agency}::uuid, '  #Design   team ', ${`{${U.staff},${U.clientA},${U.otherOwner}}`}::uuid[]) as v`);
    expect((await one<{ name: string }>(sql`select name from comm_conversations where id = ${group}`)).name).toBe("Design team");
    // Only active agency members join: not the client, not another agency's owner.
    expect([...(await t.admin.execute<{ user_id: string }>(sql`select user_id from comm_conversation_members where conversation_id = ${group}`))].map((r) => r.user_id)).toEqual([U.staff]);
    expect(await pgError(val(U.staff, sql`select app.comm_update_group(${group}::uuid, 'Renamed') as v`))).toBe("42501");
  });

  it("a teammate outside the group can't read it", async () => {
    await post(U.staff, await general(group), "Group talk");
    expect(await readable(U.staff, group)).toBe(1);
    expect(await readable(U.staff2, group)).toBe(0);
    expect(await pgError(post(U.staff2, await general(group), "let me in"))).toBe("42501");
    expect(await val(U.staff2, sql`select app.comm_search(${agency}::uuid, 'group talk') as v`)).toEqual([]);
    expect((await val<{ id: string }[]>(U.staff2, sql`select app.comm_list_groups(${agency}::uuid) as v`)).length).toBe(0);
    expect((await val<{ id: string }[]>(U.owner, sql`select app.comm_list_groups(${agency}::uuid) as v`)).map((g) => g.id)).toEqual([group]);
    // Muting a conversation you can't read is refused, and doesn't make you a member.
    expect(await pgError(val(U.staff2, sql`select app.comm_set_muted(${group}::uuid, true) as v`))).toBe("42501");
  });

  it("an archived group is read-only", async () => {
    await val(U.owner, sql`select app.comm_archive_group(${group}::uuid, true) as v`);
    expect(await readable(U.staff, group)).toBe(1);
    expect(await pgError(post(U.staff, await general(group), "after archive"))).toBe("42501");
    await val(U.owner, sql`select app.comm_archive_group(${group}::uuid, false) as v`);
  });

  it("a DM is one per pair, and a third teammate can't see it", async () => {
    const dm = await val<string>(U.staff, sql`select app.comm_open_dm(${agency}::uuid, ${U.staff2}::uuid) as v`);
    expect(await val<string>(U.staff2, sql`select app.comm_open_dm(${agency}::uuid, ${U.staff}::uuid) as v`)).toBe(dm);
    await post(U.staff, await general(dm), "Just us");
    expect(await readable(U.staff2, dm)).toBe(1);
    expect(await readable(U.staff3, dm)).toBe(0);
    expect(await readable(U.owner, dm)).toBe(0);
    expect(await pgError(val(U.staff, sql`select app.comm_open_dm(${agency}::uuid, ${U.clientA}::uuid) as v`))).toBe("42501");
    expect(await pgError(val(U.staff, sql`select app.comm_create_topic(${dm}::uuid, 'Side topic') as v`))).toBe("42501");
  });
});

describe("topics, threads and moving", () => {
  it("operators add topics in a client's chat; the client can't", async () => {
    const conv = await clientConv(subA);
    expect(await pgError(val(U.clientA, sql`select app.comm_create_topic(${conv}::uuid, 'Ads') as v`))).toBe("42501");
    const ads = await val<string>(U.staff, sql`select app.comm_create_topic(${conv}::uuid, '#Ads') as v`);
    expect((await one<{ name: string }>(sql`select name from comm_topics where id = ${ads}`)).name).toBe("Ads");
    expect(await pgError(val(U.staff, sql`select app.comm_create_topic(${conv}::uuid, 'ads') as v`))).toBe("23505");
    expect(await pgError(val(U.staff, sql`select app.comm_rename_topic(${await general(conv)}::uuid, 'Lobby') as v`))).toBe("22023");
    expect(await pgError(val(U.staff, sql`select app.comm_archive_topic(${await general(conv)}::uuid, true) as v`))).toBe("22023");
  });

  it("thread replies stay one level deep and can also go to the topic", async () => {
    const topic = await general(await clientConv(subA));
    const root = await post(U.clientA, topic, "Can you check the page?");
    const reply = await post(U.staff, topic, "On it", { parent: root });
    const nested = await post(U.clientA, topic, "Thanks!", { parent: reply, also: true });
    const rows = await t.admin.execute<{ id: string; parent_id: string | null; also_in_topic: boolean }>(sql`select id, parent_id, also_in_topic from comm_messages where id in (${reply}, ${nested})`);
    expect([...rows].every((r) => r.parent_id === root)).toBe(true);
    expect([...rows].find((r) => r.id === nested)?.also_in_topic).toBe(true);
  });

  it("a client can't move messages; an operator's move leaves a breadcrumb", async () => {
    const conv = await clientConv(subA);
    const topic = await general(conv);
    const ads = (await one<{ id: string }>(sql`select id from comm_topics where conversation_id = ${conv} and name = 'Ads'`)).id;
    const root = await post(U.clientA, topic, "Ad budget question");
    const reply = await post(U.staff, topic, "Let's talk in Ads", { parent: root });
    expect(await pgError(val(U.clientA, sql`select app.comm_move_message(${root}::uuid, ${ads}::uuid) as v`))).toBe("42501");
    expect(await pgError(val(U.staff, sql`select app.comm_move_message(${reply}::uuid, ${ads}::uuid) as v`))).toBe("22023");
    const line = await val<string>(U.staff, sql`select app.comm_move_message(${root}::uuid, ${ads}::uuid) as v`);
    const moved = await t.admin.execute<{ topic_id: string; moved_from_topic_id: string }>(sql`select topic_id, moved_from_topic_id from comm_messages where id in (${root}, ${reply})`);
    expect([...moved].every((m) => m.topic_id === ads && m.moved_from_topic_id === topic)).toBe(true);
    const crumb = await one<{ topic_id: string; kind: string; system_event: Record<string, unknown> }>(sql`select topic_id, kind, system_event from comm_messages where id = ${line}`);
    expect(crumb).toMatchObject({ topic_id: topic, kind: "system", system_event: { type: "moved", from_name: "General", to_name: "Ads", message_id: root } });
    // The note is the team's only: row-level security hides it from the client's own session (1456).
    const seen = (u: string) => as(u, async (tx) => (await tx.execute(sql`select 1 from comm_messages where id = ${line}`)).length);
    expect(await seen(U.staff)).toBe(1);
    expect(await seen(U.clientA)).toBe(0);
    expect(await as(U.clientA, async (tx) => (await tx.execute(sql`select 1 from comm_messages where id = ${root}`)).length)).toBe(1);
  });
});

describe("files go to the client's Library", () => {
  it("a client chat's file becomes a Library file under Chat Uploads / # Topic", async () => {
    const conv = await clientConv(subA);
    const ads = (await one<{ id: string }>(sql`select id from comm_topics where conversation_id = ${conv} and name = 'Ads'`)).id;
    const path = `${subA}/chat/0b8f6a52-6d0b-4a8e-9b9e-1d2c3f4a5b6c.png`;
    await post(U.clientA, ads, "", { files: [{ bucket: "media", storage: "supabase", path, name: "logo.png", mime: "image/png", size: 1234, width: 10, height: 10 }] });
    const asset = await one<{ folder: string; parent: string }>(sql`select f.name as folder, p.name as parent from media_assets a
      join media_folders f on f.id = a.folder_id join media_folders p on p.id = f.parent_id where a.path = ${path}`);
    expect(asset).toEqual({ folder: "# Ads", parent: "Chat Uploads" });
    // Deleting it in the Library marks the chat's copy removed.
    await t.admin.execute(sql`update media_assets set deleted_at = now() where path = ${path}`);
    expect((await one<{ removed: boolean }>(sql`select removed_at is not null as removed from comm_attachments where path = ${path}`)).removed).toBe(true);
  });

  it("a path outside this chat's uploads is refused", async () => {
    const topic = await general(await clientConv(subA));
    const files = [{ bucket: "media", storage: "supabase", path: `${subB}/chat/0b8f6a52-6d0b-4a8e-9b9e-1d2c3f4a5b6d.png`, name: "x.png", mime: "image/png", size: 1 }];
    expect(await pgError(post(U.clientA, topic, "", { files }))).toBe("22023");
  });
});

describe("unread counts, the rail and push", () => {
  it("counts unread messages per person and clears them on read", async () => {
    const conv = await clientConv(subB);
    const topic = await general(conv);
    await val(U.staff2, sql`select app.comm_mark_read(${topic}::uuid) as v`);
    await post(U.clientB, topic, "Ping one");
    await post(U.clientB, topic, "Ping two");
    const rail = await val<{ clients: { conversation_id: string; unread: number }[] }>(U.staff2, sql`select app.comm_hub_rail(${agency}::uuid) as v`);
    expect(rail.clients.find((c) => c.conversation_id === conv)?.unread).toBe(2);
    await val(U.staff2, sql`select app.comm_mark_read(${topic}::uuid) as v`);
    const after = await val<{ clients: { conversation_id: string; unread: number }[] }>(U.staff2, sql`select app.comm_hub_rail(${agency}::uuid) as v`);
    expect(after.clients.find((c) => c.conversation_id === conv)?.unread).toBe(0);
  });

  it("the newest conversation moves to the top of the rail", async () => {
    await post(U.clientA, await general(await clientConv(subA)), "Bump Acme");
    let rail = await val<{ clients: { sub_account_id: string }[] }>(U.owner, sql`select app.comm_hub_rail(${agency}::uuid) as v`);
    expect(rail.clients[0]?.sub_account_id).toBe(subA);
    await post(U.clientB, await general(await clientConv(subB)), "Bump Bravo");
    rail = await val<{ clients: { sub_account_id: string }[] }>(U.owner, sql`select app.comm_hub_rail(${agency}::uuid) as v`);
    expect(rail.clients[0]?.sub_account_id).toBe(subB);
  });

  it("people in a client chat are labelled by side", async () => {
    const people = await val<{ id: string; side: string; label: string }[]>(U.clientA, sql`select app.comm_people(${await clientConv(subA)}::uuid) as v`);
    expect(people.find((p) => p.id === U.clientA)).toMatchObject({ side: "client" });
    expect(people.find((p) => p.id === U.clientA)?.label).toMatch(/^Client · /);
    expect(people.find((p) => p.id === U.staff)?.label).toMatch(/^Hub Agency · /);
    expect(await val(U.clientB, sql`select app.comm_people(${await clientConv(subA)}::uuid) as v`)).toEqual([]);
  });

  it("push goes to everyone else in the chat once, with no device keys for people", async () => {
    await t.admin.execute(sql`update comm_push_queue set claimed_at = now()`);
    await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values
      (${U.staff3}, 'https://push.example/staff3', ${"p".repeat(87)}, ${"a".repeat(22)}), (${U.clientA}, 'https://push.example/clienta', ${"q".repeat(87)}, ${"b".repeat(22)})`);
    await val(U.staff3, sql`select app.comm_set_muted(${await clientConv(subA)}::uuid, false) as v`);
    await post(U.staff, await general(await clientConv(subA)), "Your page is live");
    // Sent a couple of seconds later (so a quick edit or delete lands first).
    await t.admin.execute(sql`update comm_push_queue set created_at = now() - interval '5 seconds' where claimed_at is null`);
    const due = [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string; link: string; tag: string }>(sql`select user_id, link, tag from app.comm_push_due(50)`)))];
    const users = due.map((d) => d.user_id);
    expect(users).toContain(U.clientA);
    expect(users).toContain(U.staff3);
    expect(users).not.toContain(U.staff);
    expect(users).not.toContain(U.clientB);
    expect(due.find((d) => d.user_id === U.clientA)?.link).toMatch(new RegExp(`^/s/${subA}/team-chat\\?topic=`));
    expect(due.find((d) => d.user_id === U.staff3)?.link).toMatch(new RegExp(`^/agency/${agency}/chat\\?c=${subA}`));
    // Claimed once.
    expect([...(await withService(t.admin, (tx) => tx.execute(sql`select * from app.comm_push_due(50)`)))]).toHaveLength(0);
  });

  it("a post's own push is claimed at once (no wait for the tick), with its topic, and only once", async () => {
    await t.admin.execute(sql`update comm_push_queue set claimed_at = now()`);
    const conv = await clientConv(subA);
    const topic = await general(conv);
    const id = await post(U.staff, topic, "Invoice is ready");
    const rows = [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string; topic_id: string; tag: string; subs: unknown[] }>(sql`select user_id, topic_id, tag, subs from app.comm_push_claim(${id}::uuid)`)))];
    expect(rows.map((r) => r.user_id).sort()).toEqual([U.clientA, U.staff3].sort());
    expect(rows.every((r) => r.topic_id === topic && r.tag === `comm-${conv}`)).toBe(true);
    expect(rows.every((r) => Array.isArray(r.subs) && r.subs.length === 1)).toBe(true);
    // Claimed: neither a second claim nor the tick sends it again.
    expect([...(await withService(t.admin, (tx) => tx.execute(sql`select * from app.comm_push_claim(${id}::uuid)`)))]).toHaveLength(0);
    await t.admin.execute(sql`update comm_push_queue set created_at = now() - interval '5 seconds' where message_id = ${id}`);
    expect([...(await withService(t.admin, (tx) => tx.execute(sql`select * from app.comm_push_due(50)`)))]).toHaveLength(0);
  });

  it("the tick doesn't claim a message the post's own push may still send (the last 2 seconds)", async () => {
    await t.admin.execute(sql`update comm_push_queue set claimed_at = now()`);
    const id = await post(U.staff, await general(await clientConv(subA)), "Just now");
    expect([...(await withService(t.admin, (tx) => tx.execute(sql`select * from app.comm_push_due(50)`)))]).toHaveLength(0);
    expect([...(await withService(t.admin, (tx) => tx.execute(sql`select * from app.comm_push_claim(${id}::uuid)`)))].length).toBeGreaterThan(0);
  });

  it("looking at the topic on another device (a desktop tab, or one just closed) doesn't hold the push back", async () => {
    await t.admin.execute(sql`update comm_push_queue set claimed_at = now()`);
    const conv = await clientConv(subA);
    const topic = await general(conv);
    // The client has this very topic open somewhere (a heartbeat a moment ago).
    await val(U.clientA, sql`select app.comm_heartbeat(${agency}::uuid, ${topic}::uuid) as v`);
    expect(await one(sql`select active_topic_id from comm_presence where user_id = ${U.clientA}`)).toEqual({ active_topic_id: topic });
    const id = await post(U.staff, topic, "Are you there?");
    const rows = [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string; topic_id: string }>(sql`select user_id, topic_id from app.comm_push_claim(${id}::uuid)`)))];
    // Still sent to all their devices; each device decides for itself whether it's showing that topic (sw.js).
    expect(rows.find((r) => r.user_id === U.clientA)).toEqual({ user_id: U.clientA, topic_id: topic });
  });

  it("muted chats still hold the push back (unless mentioned)", async () => {
    await t.admin.execute(sql`update comm_push_queue set claimed_at = now()`);
    const conv = await clientConv(subA);
    await val(U.staff3, sql`select app.comm_set_muted(${conv}::uuid, true) as v`);
    try {
      const quiet = await post(U.staff, await general(conv), "Routine update");
      const quietRows = [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string }>(sql`select user_id from app.comm_push_claim(${quiet}::uuid)`)))];
      expect(quietRows.map((r) => r.user_id)).not.toContain(U.staff3);
      const loud = await post(U.staff, await general(conv), "Need you here", { mentions: [U.staff3] });
      const loudRows = [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string }>(sql`select user_id from app.comm_push_claim(${loud}::uuid)`)))];
      expect(loudRows.map((r) => r.user_id)).toContain(U.staff3);
    } finally {
      await val(U.staff3, sql`select app.comm_set_muted(${conv}::uuid, false) as v`);
    }
  });

  it("leaving a topic clears only your own presence there", async () => {
    const conv = await clientConv(subA);
    const topic = await general(conv);
    await val(U.clientA, sql`select app.comm_heartbeat(${agency}::uuid, ${topic}::uuid) as v`);
    await val(U.staff, sql`select app.comm_heartbeat(${agency}::uuid, ${topic}::uuid) as v`);
    // Another topic (a switch already moved on): nothing changes.
    await val(U.clientA, sql`select app.comm_presence_leave(${await general(await clientConv(subB))}::uuid) as v`);
    expect(await one(sql`select active_topic_id from comm_presence where user_id = ${U.clientA}`)).toEqual({ active_topic_id: topic });
    await val(U.clientA, sql`select app.comm_presence_leave(${topic}::uuid) as v`);
    expect(await one(sql`select active_topic_id from comm_presence where user_id = ${U.clientA}`)).toEqual({ active_topic_id: null });
    expect(await one(sql`select active_topic_id from comm_presence where user_id = ${U.staff}`)).toEqual({ active_topic_id: topic });
  });

  it("only the server can run the push queue", async () => {
    const grants = await one<{ anon: boolean; auth: boolean; svc: boolean }>(sql`select
      has_function_privilege('anon', 'app.comm_push_due(int)', 'execute') as anon,
      has_function_privilege('authenticated', 'app.comm_push_due(int)', 'execute') as auth,
      has_function_privilege('app_service', 'app.comm_push_due(int)', 'execute') as svc`);
    expect(grants).toEqual({ anon: false, auth: false, svc: true });
    const more = await one<Record<string, boolean>>(sql`select
      has_function_privilege('authenticated', 'app.comm_push_claim(uuid)', 'execute') as claim_auth,
      has_function_privilege('anon', 'app.comm_push_claim(uuid)', 'execute') as claim_anon,
      has_function_privilege('app_service', 'app.comm_push_claim(uuid)', 'execute') as claim_svc,
      has_function_privilege('authenticated', 'app.comm_push_rows(uuid[])', 'execute') as rows_auth,
      has_function_privilege('app_service', 'app.comm_push_rows(uuid[])', 'execute') as rows_svc,
      has_function_privilege('anon', 'app.comm_presence_leave(uuid)', 'execute') as leave_anon,
      has_function_privilege('authenticated', 'app.comm_presence_leave(uuid)', 'execute') as leave_auth`);
    expect(more).toEqual({ claim_auth: false, claim_anon: false, claim_svc: true, rows_auth: false, rows_svc: false, leave_anon: false, leave_auth: true });
    const anonFns = await one<{ n: number }>(sql`select count(*)::int as n from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app' and p.proname like 'comm\\_%' and has_function_privilege('anon', p.oid, 'execute')`);
    expect(anonFns.n).toBe(0);
  });
});

describe("direct messages with clients (1468)", () => {
  let clientA2: string;
  beforeAll(async () => {
    clientA2 = await t.createUser("comm-clienta2@example.com");
    await t.admin.insert(subAccountMembers).values({ agencyId: agency, subAccountId: subA, userId: clientA2, role: "user", modules: ["contacts"] });
  });
  const open = (by: string, sub: string, other: string) => val<string>(by, sql`select app.comm_open_client_dm(${sub}::uuid, ${other}::uuid) as v`);

  it("one per pair, from either side, and only the two of them read it (not the owner, not the client's other people)", async () => {
    const dm = await open(U.staff, subA, U.clientA);
    expect(await open(U.clientA, subA, U.staff)).toBe(dm);
    await post(U.clientA, await general(dm), "Just between us");
    await post(U.staff, await general(dm), "Of course");
    expect(await readable(U.staff, dm)).toBe(2);
    expect(await readable(U.clientA, dm)).toBe(2);
    for (const u of [U.owner, U.staff2, clientA2, U.clientB, U.otherOwner]) {
      expect(await readable(u, dm)).toBe(0);
      expect(await seesConversation(u, dm)).toBe(false);
    }
    // Search finds it for the two people only; the owner's search doesn't.
    expect((await val<{ conversation_id: string; kind: string; name: string }[]>(U.staff, sql`select app.comm_search(${agency}::uuid, 'between') as v`))
      .find((h) => h.conversation_id === dm)).toMatchObject({ kind: "client_dm", name: "comm-clienta · Acme" });
    expect((await val<{ conversation_id: string }[]>(U.owner, sql`select app.comm_search(${agency}::uuid, 'between') as v`)).map((h) => h.conversation_id)).not.toContain(dm);
    // No topics, moves or team-only lines in a DM; people are labelled as in the client's chat.
    expect(await pgError(val(U.staff, sql`select app.comm_create_topic(${dm}::uuid, 'Side topic') as v`))).toBe("42501");
    expect(await val<boolean>(U.staff, sql`select app.comm_is_operator(${dm}::uuid) as v`)).toBe(false);
    const people = await val<{ id: string; side: string; label: string }[]>(U.clientA, sql`select app.comm_people(${dm}::uuid) as v`);
    expect(people.map((p) => [p.id, p.side]).sort()).toEqual([[U.clientA, "client"], [U.staff, "agency"]].sort());
  });

  it("only between the agency's team and the client's people of that account", async () => {
    expect(await pgError(open(U.staff, subA, U.staff2))).toBe("22023");
    expect(await pgError(open(U.clientA, subA, clientA2))).toBe("22023");
    expect(await pgError(open(U.staff, subA, U.clientB))).toBe("22023");
    expect(await pgError(open(U.clientB, subA, U.staff))).toBe("42501");
    expect(await pgError(open(U.otherOwner, subA, U.clientA))).toBe("42501");
    expect(await pgError(open(U.staff, subA, U.staff))).toBe("22023");
  });

  it("the rail, the client's Messages list, unread and push", async () => {
    const dm = await open(U.staff, subA, U.clientA);
    const rail = await val<{ client_dms: { conversation_id: string; user_id: string; client_name: string; unread: number }[] }>(U.staff, sql`select app.comm_hub_rail(${agency}::uuid) as v`);
    expect(rail.client_dms.find((d) => d.conversation_id === dm)).toMatchObject({ user_id: U.clientA, client_name: "Acme" });
    expect((await val<{ client_dms: unknown[] }>(U.owner, sql`select app.comm_hub_rail(${agency}::uuid) as v`)).client_dms).toEqual([]);
    const list = await val<{ user_id: string; conversation_id: string | null; unread: number }[]>(U.clientA, sql`select app.comm_client_dms(${subA}::uuid) as v`);
    expect(list.map((x) => x.user_id).sort()).toEqual([U.owner, U.staff, U.staff2, U.staff3].sort()); // not the suspended teammate
    expect(list.find((x) => x.user_id === U.staff)?.conversation_id).toBe(dm);
    expect(list.find((x) => x.user_id === U.owner)?.conversation_id).toBeNull();
    // The team doesn't get a client's list.
    expect(await val<unknown[]>(U.staff, sql`select app.comm_client_dms(${subA}::uuid) as v`)).toEqual([]);
    expect(await val<unknown[]>(U.clientB, sql`select app.comm_client_dms(${subA}::uuid) as v`)).toEqual([]);

    await t.admin.execute(sql`update comm_push_queue set claimed_at = now()`);
    await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values
      (${U.staff}, 'https://push.example/staff-dm', ${"s".repeat(87)}, ${"d".repeat(22)}) on conflict do nothing`);
    await post(U.clientA, await general(dm), "Quick question");
    await t.admin.execute(sql`update comm_push_queue set created_at = now() - interval '5 seconds' where claimed_at is null`);
    const due = [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string; title: string; body: string; link: string }>(sql`select user_id, title, body, link from app.comm_push_due(50)`)))];
    expect(due.map((d) => d.user_id)).toEqual([U.staff]);
    expect(due[0]).toMatchObject({ title: "comm-clienta · Acme", body: "Quick question", link: `/agency/${agency}/chat?c=${subA}&dm=${U.clientA}&topic=${await general(dm)}` });
    await post(U.staff, await general(dm), "Sure");
    await t.admin.execute(sql`update comm_push_queue set created_at = now() - interval '5 seconds' where claimed_at is null`);
    const back = [...(await withService(t.admin, (tx) => tx.execute<{ user_id: string; link: string }>(sql`select user_id, link from app.comm_push_due(50)`)))];
    expect(back).toEqual([{ user_id: U.clientA, link: `/s/${subA}/team-chat?dm=${U.staff}` }]);
  });

  it("files in a DM stay private (not in the client's Library)", async () => {
    const dm = await open(U.staff, subA, U.clientA);
    const ok = `${agency}/comm/${dm}/${crypto.randomUUID()}.pdf`;
    await post(U.clientA, await general(dm), "", { files: [{ bucket: "library", storage: "supabase", path: ok, name: "brief.pdf", mime: "application/pdf", size: 10 }] });
    expect((await one<{ n: number }>(sql`select count(*)::int as n from comm_attachments where path = ${ok} and media_asset_id is null`)).n).toBe(1);
    expect(await pgError(post(U.clientA, await general(dm), "", { files: [{ bucket: "library", storage: "supabase", path: `${subA}/chat/${crypto.randomUUID()}.pdf`, name: "x.pdf", mime: "application/pdf", size: 1 }] }))).toBe("22023");
    // Once the client's person leaves the account, the DM is closed to them.
    await t.admin.execute(sql`update memberships set status = 'suspended' where user_id = ${U.clientA} and sub_account_id = ${subA}`);
    expect(await readable(U.clientA, dm)).toBe(0);
    await t.admin.execute(sql`update memberships set status = 'active' where user_id = ${U.clientA} and sub_account_id = ${subA}`);
  });
});
