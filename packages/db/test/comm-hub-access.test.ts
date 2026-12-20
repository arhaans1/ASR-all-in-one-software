import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser, type UserTx } from "../src/client";
import { agencyMembers, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Client Hub access for the agency's team (1469, docs/COMM-HUB.md "Who sees which clients"): agency staff assigned to
 * some client accounts (app.assign_staff, no agency-wide membership) work with those clients in the Client Hub as the
 * agency's team: the rail lists only them, they read and post in their chats, run their projects and calls, and are
 * on the agency's side. Internal Team, groups and teammate DMs stay with agency-wide members.
 */

let t: TestDb;
const U = {} as Record<"owner" | "assigned" | "clientA" | "clientB", string>;
let agency: string;
let subA: string;
let subB: string;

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
const post = (user: string, topic: string, body: string) =>
  val<string>(user, sql`select app.comm_post_message(${topic}::uuid, ${body}, null::uuid, false, '{}'::uuid[], '[]'::jsonb) as v`);
const readable = (user: string, conv: string) =>
  as(user, async (tx) => (await tx.execute(sql`select id from comm_messages where conversation_id = ${conv}`)).length);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "assigned", "clientA", "clientB"] as const) U[k] = await t.createUser(`hub-access-${k.toLowerCase()}@example.com`);
  agency = await val<string>(U.owner, sql`select app.create_agency('Access Agency', 'access-agency') as v`);
  [subA, subB] = await as(U.owner, async (tx) =>
    (await tx.insert(subAccounts).values([{ agencyId: agency, name: "Assigned Co" }, { agencyId: agency, name: "Other Co" }]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string],
  );
  await t.admin.insert(subAccountMembers).values([
    { agencyId: agency, subAccountId: subA, userId: U.clientA, role: "admin" },
    { agencyId: agency, subAccountId: subB, userId: U.clientB, role: "admin" },
  ]);
  // On the agency's team, assigned to Assigned Co only (the Team page's "Assigned client accounts").
  await t.admin.insert(agencyMembers).values({ agencyId: agency, userId: U.assigned, role: "staff" });
  await as(U.owner, (tx) => tx.execute(sql`select app.assign_staff(${agency}, ${U.assigned}, ${subA}, (select id from roles where key = 'agency_staff' and agency_id is null))`));
  await as(U.owner, (tx) => tx.execute(sql`select app.set_agency_wide(${agency}, ${U.assigned}, null)`));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("assigned agency staff in the Client Hub", () => {
  it("open the Hub without being an agency-wide member", async () => {
    expect(await val<boolean>(U.assigned, sql`select app.is_agency_member(${agency}) as v`)).toBe(false);
    expect(await val<boolean>(U.assigned, sql`select app.comm_hub_member(${agency}) as v`)).toBe(true);
    expect(await val<boolean>(U.clientA, sql`select app.comm_hub_member(${agency}) as v`)).toBe(false);
    expect(await val<boolean>(U.assigned, sql`select app.comm_team_on(${subA}) as v`)).toBe(true);
    expect(await val<boolean>(U.assigned, sql`select app.comm_team_on(${subB}) as v`)).toBe(false);
    expect(await val<boolean>(U.clientA, sql`select app.comm_team_on(${subA}) as v`)).toBe(false);
    expect(await val<boolean>(U.owner, sql`select app.comm_team_on(${subB}) as v`)).toBe(true);
  });

  it("see only their clients in the rail, and no Internal Team, groups or teammates", async () => {
    const rail = await val<{ agency_wide: boolean; team: unknown; groups: unknown[]; teammates: unknown[]; clients: { sub_account_id: string }[] }>(U.assigned, sql`select app.comm_hub_rail(${agency}) as v`);
    expect(rail.agency_wide).toBe(false);
    expect(rail.team).toBeNull();
    expect(rail.groups).toEqual([]);
    expect(rail.teammates).toEqual([]);
    expect(rail.clients.map((c) => c.sub_account_id)).toEqual([subA]);
    const owner = await val<{ agency_wide: boolean; clients: { sub_account_id: string }[]; teammates: { user_id: string }[] }>(U.owner, sql`select app.comm_hub_rail(${agency}) as v`);
    expect(owner.agency_wide).toBe(true);
    expect(owner.clients.map((c) => c.sub_account_id).sort()).toEqual([subA, subB].sort());
    expect(await pgError(val(U.clientA, sql`select app.comm_hub_rail(${agency}) as v`))).toBe("42501");
  });

  it("read and post in their client's chat as the agency's side, and not in others", async () => {
    const convA = await clientConv(subA);
    const convB = await clientConv(subB);
    await post(U.clientA, await general(convA), "hello from the client");
    await post(U.assigned, await general(convA), "hello from the agency");
    await post(U.clientB, await general(convB), "other client");
    expect(await readable(U.assigned, convA)).toBe(2);
    expect(await readable(U.assigned, convB)).toBe(0);
    expect(await val<boolean>(U.assigned, sql`select app.comm_is_operator(${convA}::uuid) as v`)).toBe(true);
    expect(await val<boolean>(U.clientA, sql`select app.comm_is_operator(${convA}::uuid) as v`)).toBe(false);
    const sides = await t.admin.execute<{ user_id: string; side: string }>(sql`select user_id, side from app.comm_participant_ids(${convA}::uuid)`);
    const side = Object.fromEntries([...sides].map((r) => [r.user_id, r.side]));
    expect(side[U.assigned]).toBe("agency");
    expect(side[U.clientA]).toBe("client");
    expect(side[U.owner]).toBe("agency");
    const people = await val<{ id: string; side: string; label: string }[]>(U.clientA, sql`select app.comm_people(${convA}::uuid) as v`);
    expect(people.find((p) => p.id === U.assigned)).toMatchObject({ side: "agency", label: "Access Agency · Agency staff" });
  });

  it("can't open Internal Team and search finds only their clients", async () => {
    expect(await pgError(val(U.assigned, sql`select app.comm_ensure_internal_team(${agency}) as v`))).toBe("42501");
    const team = (await one<{ id: string }>(sql`select id from comm_conversations where kind = 'internal_team' and agency_id = ${agency}`)).id;
    await post(U.owner, await general(team), "hello team");
    expect(await readable(U.assigned, team)).toBe(0);
    const hits = await val<{ sub_account_id: string | null }[]>(U.assigned, sql`select app.comm_search(${agency}, 'hello') as v`);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.every((h) => h.sub_account_id === subA)).toBe(true);
  });

  it("work on their client's project as the team, and the client doesn't", async () => {
    expect(await val<boolean>(U.assigned, sql`select app.project_team_side(${subA}) as v`)).toBe(true);
    expect(await val<boolean>(U.clientA, sql`select app.project_team_side(${subA}) as v`)).toBe(false);
    expect(await val<boolean>(U.assigned, sql`select app.project_team_side(${subB}) as v`)).toBe(false);
  });

  it("are someone the client's people can message privately, and message them", async () => {
    const list = await val<{ user_id: string }[]>(U.clientA, sql`select app.comm_client_dms(${subA}) as v`);
    expect(list.map((p) => p.user_id)).toEqual(expect.arrayContaining([U.owner, U.assigned]));
    expect(await val<unknown[]>(U.assigned, sql`select app.comm_client_dms(${subA}) as v`)).toEqual([]);
    const dm = await val<string>(U.assigned, sql`select app.comm_open_client_dm(${subA}, ${U.clientA}) as v`);
    expect(dm).toMatch(/^[0-9a-f-]{36}$/);
    expect(await pgError(val(U.assigned, sql`select app.comm_open_client_dm(${subA}, ${U.owner}) as v`))).toBe("22023");
    expect(await pgError(val(U.assigned, sql`select app.comm_open_client_dm(${subB}, ${U.clientB}) as v`))).toBe("42501");
  });

  it("call the client's people from the Hub, and don't call the Account Manager themselves", async () => {
    const availability = await val<{ can_call: boolean } | null>(U.assigned, sql`select app.comm_call_availability(${subA}) as v`);
    expect(availability?.can_call ?? false).toBe(false);
    expect(await pgError(val(U.assigned, sql`select app.comm_call_start(${subA}, 'offer') as v`))).toBe("42501");
    const call = await val<string>(U.assigned, sql`select app.comm_call_client(${subA}, ${U.clientA}, 'offer') as v`);
    expect(call).toMatch(/^[0-9a-f-]{36}$/);
    expect(await pgError(val(U.owner, sql`select app.comm_call_client(${subA}, ${U.assigned}, 'offer2') as v`))).toBe("22023");
    const log = await val<{ id: string }[]>(U.assigned, sql`select app.comm_call_log(${subA}) as v`);
    expect(log.map((c) => c.id)).toContain(call);
  });
});
