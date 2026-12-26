import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { withUser, type UserTx } from "../src/client";
import { agencyMembers, projects, subAccountMembers, subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/**
 * Archived clients (1524, docs/COMM-HUB.md "Archived clients"): a client whose projects are all archived leaves the
 * Client Hub for everyone but the agency's owners, and only they archive a project or bring it back.
 */

let t: TestDb;
const TEAM = ["admin", "manager", "staff", "assigned", "biller"] as const;
const U = {} as Record<"owner" | (typeof TEAM)[number] | "client", string>;
let agency: string;
let sub: string; // Arali: its only project is archived in most tests
let other: string;
let project: string;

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
type Rail = { can_archive: boolean; clients: { sub_account_id: string; name: string; unread: number }[]; archived_clients: { sub_account_id: string; unread: number }[]; client_dms: { sub_account_id: string }[] };
const rail = (user: string) => val<Rail>(user, sql`select app.comm_hub_rail(${agency}) as v`);
const ids = (rows: { sub_account_id: string }[]) => rows.map((r) => r.sub_account_id);
const status = async (id = project) => (await one<{ status: string }>(sql`select status from projects where id = ${id}`)).status;
const move = (user: string, to: string, id = project) => as(user, (tx) => tx.update(projects).set({ status: to }).where(eq(projects.id, id)).returning({ id: projects.id }));
const arrange = (to: string) => t.admin.update(projects).set({ status: to }).where(eq(projects.id, project));
const conv = async (kind = "client") => (await one<{ id: string }>(sql`select id from comm_conversations where kind = ${kind} and sub_account_id = ${sub}`)).id;
const general = async (id: string) => (await one<{ id: string }>(sql`select id from comm_topics where conversation_id = ${id} and is_default`)).id;
const post = async (user: string, body: string, kind = "client") =>
  val<string>(user, sql`select app.comm_post_message(${await general(await conv(kind))}::uuid, ${body}, null::uuid, false, '{}'::uuid[], '[]'::jsonb) as v`);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", ...TEAM, "client"] as const) U[k] = await t.createUser(`archive-${k}@example.com`);
  agency = await val<string>(U.owner, sql`select app.create_agency('Archive Agency', 'archive-agency') as v`);
  [sub, other] = await as(U.owner, async (tx) =>
    (await tx.insert(subAccounts).values([{ agencyId: agency, name: "Arali Workshops" }, { agencyId: agency, name: "Other Co" }]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string],
  );
  await t.admin.insert(subAccountMembers).values({ agencyId: agency, subAccountId: sub, userId: U.client, role: "admin" });
  await t.admin.insert(agencyMembers).values(TEAM.map((k) => ({ agencyId: agency, userId: U[k], role: "staff" as const })));
  const role = (user: string, key: string) =>
    t.admin.execute(sql`update memberships set role_id = (select id from roles where key = ${key} and agency_id is null), data_scope = 'all' where user_id = ${user} and agency_id = ${agency} and sub_account_id is null`);
  await role(U.admin, "agency_admin");
  await role(U.manager, "agency_manager");
  // A custom role with everything the owner has, billing included, is still not the owner.
  await t.admin.execute(sql`with r as (insert into roles (agency_id, level, name, rank) values (${agency}, 'agency', 'Operator', 600) returning id),
    p as (insert into role_permissions (role_id, permission_key) select r.id, rp.permission_key from r, role_permissions rp join roles o on o.id = rp.role_id where o.key = 'agency_owner' and o.agency_id is null returning 1)
    update memberships set role_id = (select id from r) where user_id = ${U.biller} and agency_id = ${agency} and sub_account_id is null`);
  // Assigned to Arali only, no agency-wide membership.
  await as(U.owner, (tx) => tx.execute(sql`select app.assign_staff(${agency}, ${U.assigned}, ${sub}, (select id from roles where key = 'agency_staff' and agency_id is null))`));
  await as(U.owner, (tx) => tx.execute(sql`select app.set_agency_wide(${agency}, ${U.assigned}, null)`));
  project = (await as(U.owner, (tx) => tx.insert(projects).values({ agencyId: agency, subAccountId: sub, name: "CAM Funnel", status: "in_progress", operatorId: U.admin }).returning({ id: projects.id })))[0]!.id;
  await as(U.owner, (tx) => tx.insert(projects).values({ agencyId: agency, subAccountId: other, name: "Site", status: "launched" }));
  await rail(U.owner);
  for (const s of [sub, other]) await val(U.owner, sql`select app.comm_ensure_client_conversation(${s}) as v`);
  await val(U.admin, sql`select app.comm_open_client_dm(${sub}, ${U.client}) as v`);
  await post(U.client, "workshop pricing question");
  await post(U.client, "private workshop note", "client_dm");
});

beforeEach(() => arrange("in_progress"));
afterAll(async () => {
  await t?.cleanup();
});

describe("who archives", () => {
  it("only the Agency owner role, not a custom role with billing.manage", async () => {
    expect(await val<boolean>(U.owner, sql`select app.can_archive_projects(${agency}) as v`)).toBe(true);
    expect(await val<boolean>(U.biller, sql`select app.is_agency_owner(${agency}) as v`)).toBe(true);
    for (const k of [...TEAM, "client"] as const) expect(await val<boolean>(U[k], sql`select app.can_archive_projects(${agency}) as v`), k).toBe(false);
  });

  it("the team can move a project but not archive it, add one archived, or touch an archived one", async () => {
    for (const k of ["admin", "biller"] as const) {
      expect(await move(U[k], "on_hold"), k).toHaveLength(1);
      expect(await pgError(move(U[k], "archived")), k).toBe("42501");
      expect(await pgError(as(U[k], (tx) => tx.insert(projects).values({ agencyId: agency, subAccountId: other, name: "Old", status: "archived" }))), k).toBe("42501");
    }
    expect(await status()).toBe("on_hold");
    expect(await move(U.owner, "archived")).toHaveLength(1);
    for (const k of TEAM) {
      expect(await move(U[k], "in_progress"), k).toEqual([]);
      expect(await as(U[k], (tx) => tx.delete(projects).where(eq(projects.id, project)).returning()), k).toEqual([]);
      // Nor bring the client back with a new project.
      expect(await pgError(as(U[k], (tx) => tx.insert(projects).values({ agencyId: agency, subAccountId: sub, name: "Again" }))), k).toBe("42501");
    }
    expect(await status()).toBe("archived");
    expect(await move(U.owner, "in_progress")).toHaveLength(1);
    expect(await status()).toBe("in_progress");
  });

  it("an archived project of a client that still has a live one stays the owner's to change", async () => {
    const [old] = await t.admin.insert(projects).values({ agencyId: agency, subAccountId: sub, name: "Old funnel", status: "archived" }).returning({ id: projects.id });
    expect(ids((await rail(U.staff)).clients)).toContain(sub);
    expect(await move(U.admin, "in_progress", old!.id)).toEqual([]);
    expect(await move(U.admin, "launched")).toHaveLength(1);
    await as(U.owner, (tx) => tx.delete(projects).where(and(eq(projects.id, old!.id), eq(projects.status, "archived"))));
    expect((await one<{ n: number }>(sql`select count(*)::int as n from projects where sub_account_id = ${sub}`)).n).toBe(1);
  });
});

describe("an archived client in the Client Hub", () => {
  it("leaves every list; only the owner has it, under Archived, and it comes back when unarchived", async () => {
    expect(ids((await rail(U.owner)).clients).sort()).toEqual([sub, other].sort());
    expect((await rail(U.owner)).archived_clients).toEqual([]);
    expect(ids((await rail(U.admin)).client_dms)).toEqual([sub]);
    // As if it had been archived before this was deployed: nothing but the project's status.
    await arrange("archived");
    const owner = await rail(U.owner);
    expect(owner.can_archive).toBe(true);
    expect(ids(owner.clients)).toEqual([other]);
    expect(ids(owner.archived_clients)).toEqual([sub]);
    expect(owner.archived_clients[0]!.unread).toBe(1);
    expect(owner.archived_clients[0]).not.toHaveProperty("archived");
    for (const k of TEAM) {
      const r = await rail(U[k]);
      expect(r.can_archive, k).toBe(false);
      expect(r.archived_clients, k).toEqual([]);
      expect(ids(r.clients), k).toEqual(k === "assigned" ? [] : [other]);
      expect(r.client_dms, k).toEqual([]);
    }
    await move(U.owner, "in_progress");
    expect(ids((await rail(U.staff)).clients)).toContain(sub);
    expect((await rail(U.owner)).archived_clients).toEqual([]);
  });

  it("is closed to the team by link, id, search and post; the owner and the client's own people keep it", async () => {
    const chat = await conv();
    const read = (user: string) => as(user, async (tx) => (await tx.execute(sql`select id from comm_messages where conversation_id = ${chat}`)).length);
    const found = async (user: string) => (await val<unknown[]>(user, sql`select app.comm_search(${agency}, 'workshop') as v`)).length;
    expect(await read(U.staff)).toBe(1);
    expect(await found(U.admin)).toBe(2);
    await arrange("archived");
    for (const k of TEAM) {
      expect(await read(U[k]), k).toBe(0);
      expect(await found(U[k]), k).toBe(0);
      expect(await val<boolean>(U[k], sql`select app.comm_team_on(${sub}) as v`), k).toBe(false);
      expect(await pgError(val(U[k], sql`select app.comm_ensure_client_conversation(${sub}) as v`)), k).toBe("42501");
      expect(await pgError(val(U[k], sql`select app.comm_open_client_dm(${sub}, ${U.client}) as v`)), k).toBe("42501");
      expect(await pgError(post(U[k], "hi")), k).toBe("42501");
    }
    expect(await pgError(post(U.admin, "hi", "client_dm"))).toBe("42501");
    expect(await read(U.owner)).toBe(1);
    expect(await found(U.owner)).toBe(0); // not in the search either
    await post(U.owner, "wrapping up");
    await post(U.client, "thanks");
    expect(await read(U.client)).toBe(3);
  });

  it("sends its messages to the owner's devices only", async () => {
    for (const k of ["owner", "admin", "assigned"] as const) {
      await t.admin.execute(sql`insert into push_subscriptions (user_id, endpoint, p256dh, auth) values (${U[k]}, ${`https://push.example.com/${k}`}, repeat('k', 87), repeat('a', 22))`);
    }
    const pushed = async (id: string) => [...(await t.admin.execute<{ user_id: string }>(sql`select user_id from app.comm_push_rows(array[${id}]::uuid[])`))].map((r) => r.user_id).sort();
    const id = await post(U.client, "anyone there?");
    expect(await pushed(id)).toEqual([U.owner, U.admin, U.assigned].sort());
    await arrange("archived");
    expect(await pushed(id)).toEqual([U.owner]);
    const sees = async (owner: string) => (await one<{ v: boolean }>(sql`select app.comm_webhook_sees(${agency}, ${owner}, ${await conv()}, 'client') as v`)).v;
    expect(await sees(U.admin)).toBe(false);
    expect(await sees(U.owner)).toBe(true);
  });

  it("clients without projects and the agency's own workspace aren't archived clients", async () => {
    const [none, own] = await as(U.owner, async (tx) =>
      (await tx.insert(subAccounts).values([{ agencyId: agency, name: "No project" }, { agencyId: agency, name: "Our workspace", kind: "internal" }]).returning({ id: subAccounts.id })).map((r) => r.id) as [string, string],
    );
    await t.admin.insert(projects).values({ agencyId: agency, subAccountId: own, name: "Internal", status: "archived" });
    expect(ids((await rail(U.staff)).clients)).toEqual(expect.arrayContaining([none, own]));
  });
});
