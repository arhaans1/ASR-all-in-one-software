import { agencyMembers, auditLog, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, listAuditPeople } from "../src";

// The activity page's people filter (listAuditPeople) now walks the (agency, actor) and (agency, impersonator) indexes
// one person at a time instead of reading the agency's whole log. Row-level security still applies to every row it
// reads. These tests check it lists exactly the people the previous query did (copied below), for everyone: agency
// owner and staff, a client admin who sees only their own client account's rows, a client user, and someone from
// another agency. The log has people who appear only in another client account, only as "log in as" real people,
// only in another agency, rows without an actor, and more people than one step of the walk.

let t: TestDb;
const u = {} as Record<"owner" | "staff" | "clientAdmin" | "clientUser" | "outsider", string>;
const extra: string[] = [];
let agencyId = "";
let subA = "";
let subB = "";
let otherAgency = "";
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

// listAuditPeople before the skip scan (as of #261).
const previous = (tx: UserTx, agency: string) =>
  tx.execute<{ id: string; name: string }>(sql`
    with ids as materialized (
      select distinct u.id from ${auditLog} a cross join lateral (values (a.actor_user_id), (a.impersonator_user_id)) u(id)
      where a.agency_id = ${agency}::uuid and u.id is not null)
    select p.id, coalesce(p.full_name, p.email) as name from ids join profiles p on p.id = ids.id order by 2, 1 limit 200`);

const plain = (rows: Iterable<{ id: string; name: string }>) => [...rows].map((r) => ({ id: r.id, name: r.name }));

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "clientAdmin", "clientUser", "outsider"] as const) u[k] = await t.createUser(`${k}@example.com`);
  for (let i = 0; i < 12; i++) extra.push(await t.createUser(`person${String(i).padStart(2, "0")}@example.com`));
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "Audit Co", slug: "audit-co" }));
  subA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Bakery" }));
  subB = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Arcade" }));
  otherAgency = await as(u.outsider, (tx) => createAgency(tx, { name: "Elsewhere", slug: "elsewhere" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values([
    { subAccountId: subA, agencyId, userId: u.clientAdmin, role: "admin" },
    { subAccountId: subA, agencyId, userId: u.clientUser, role: "user", modules: ["contacts"] },
    // Members of one client account or the other, so the agency can see their profiles.
    ...extra.map((userId, i) => ({ subAccountId: i % 2 ? subB : subA, agencyId, userId, role: "user" as const, modules: ["contacts"] })),
  ]);
  const row = (agency: string, sub: string | null, actor: string | null, impersonator: string | null = null) => ({
    agencyId: agency,
    subAccountId: sub,
    actorUserId: actor,
    impersonatorUserId: impersonator,
    action: "update",
    entityType: "contacts",
  });
  await t.admin.insert(auditLog).values([
    row(agencyId, subA, u.clientUser, u.staff), // "log in as" in the client admin's account
    row(agencyId, subA, extra[0]!),
    row(agencyId, subA, extra[0]!),
    row(agencyId, subA, null),
    row(agencyId, subB, extra[1]!, extra[2]!), // only in another client account, real person too
    row(agencyId, subB, extra[3]!),
    row(agencyId, null, extra[4]!), // agency-level
    row(agencyId, null, null, extra[5]!), // a real person with no actor row of their own
    ...extra.slice(6, 10).flatMap((p, i) => [row(agencyId, i % 2 ? subA : subB, p), row(agencyId, i % 2 ? subB : subA, p)]),
    row(otherAgency, null, u.outsider, extra[11]!), // another agency: never listed for this one
    row(otherAgency, null, extra[10]!),
  ]);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("activity filter people (skip scan)", () => {
  it("lists exactly the people the previous query did, for everyone, in both agencies", async () => {
    const counts: Record<string, number> = {};
    for (const [who, id] of Object.entries(u)) {
      for (const agency of [agencyId, otherAgency]) {
        const [before, after] = await as(id, async (tx) => [plain(await previous(tx, agency)), plain(await listAuditPeople(tx, agency))]);
        expect(after, `${who} in ${agency === agencyId ? "Audit Co" : "Elsewhere"}`).toEqual(before);
        if (agency === agencyId) counts[who] = after.length;
      }
    }
    // The owner sees everyone in the log; the client admin only their own account's people; outsiders none here.
    expect(counts.owner).toBeGreaterThanOrEqual(10);
    expect(counts.clientAdmin).toBeGreaterThan(0);
    expect(counts.clientAdmin).toBeLessThan(counts.owner!);
    expect(counts.outsider).toBe(0);
  });

  it("someone appearing only as the real person behind 'log in as' is listed, and nobody from another agency", async () => {
    const ids = (await as(u.owner, (tx) => listAuditPeople(tx, agencyId))).map((r) => r.id);
    expect(ids).toContain(extra[5]);
    expect(ids).toContain(extra[2]);
    expect(ids).toContain(u.staff);
    expect(ids).not.toContain(u.outsider);
    expect(ids).not.toContain(extra[10]); // members here, but in the log only for another agency
    expect(ids).not.toContain(extra[11]);
  });

  it("has the indexes it walks (migration 0281)", async () => {
    const rows = await t.admin.execute<{ indexdef: string }>(sql`select indexdef from pg_indexes where tablename = 'audit_log' order by indexname`);
    const defs = rows.map((r) => r.indexdef);
    expect(defs).toContain("CREATE INDEX audit_log_agency_actor_idx ON public.audit_log USING btree (agency_id, actor_user_id) WHERE (actor_user_id IS NOT NULL)");
    expect(defs).toContain("CREATE INDEX audit_log_agency_impersonator_idx ON public.audit_log USING btree (agency_id, impersonator_user_id) WHERE (impersonator_user_id IS NOT NULL)");
  });
});
