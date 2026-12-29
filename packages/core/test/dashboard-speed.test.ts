import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, dashboardLeads, dashboardNumbers, DASHBOARD_WIDGETS, loadDashboard, type DashboardWidget } from "../src";

// A big account's Dashboard (docs/REPORTING.md "Dashboard", "Speed"): 17,000 contacts, read as a person with row-level security.

let t: TestDb;
let owner: string;
let limited: string;
let sub: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn, sub);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  limited = await t.createUser("limited@example.com");
  const agencyId = await as(owner, (tx) => createAgency(tx, { name: "Big", slug: "big" }));
  sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Workshops" }));
  const small = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Small" }));
  await t.admin.insert(subAccountMembers).values([{ subAccountId: sub, agencyId, userId: limited, role: "user", modules: ["contacts"] }]);
  await t.admin.transaction(async (tx) => {
    await tx.execute(sql`set local session_replication_role = replica`); // no triggers: only the rows matter here
    for (const [id, n] of [[sub, 17_000], [small, 300]] as const)
      await tx.execute(sql`insert into contacts (agency_id, sub_account_id, first_name, created_at)
        select ${agencyId}, ${id}, 'P' || i, now() - i * interval '10 minutes' from generate_series(0, ${n}::int - 1) i`);
  });
  await t.admin.execute(sql`analyze contacts`);
}, 120_000);

afterAll(async () => {
  await t?.cleanup();
});

/** The plans of the queries a loader sends (it gets no rows). */
async function plans(load: (tx: UserTx) => Promise<unknown>): Promise<string[]> {
  const out: string[] = [];
  await as(owner, async (tx) => {
    const explain = {
      execute: async (q: SQL) => {
        const rows = await tx.execute<{ "QUERY PLAN": string }>(sql`explain (analyze, costs off, timing off) ${q}`);
        out.push(rows.map((r) => r["QUERY PLAN"]).join("\n"));
        return [];
      },
    };
    await load(explain as unknown as UserTx);
  });
  return out;
}

describe("the Dashboard on a big account", () => {
  it("reads the newest contacts and today's from the index, without going through or sorting the rest", async () => {
    const read = await plans((tx) => dashboardLeads(tx, sub));
    expect(read).toHaveLength(2);
    expect(read[1]).toContain("contacts_sub_account_created_asc_idx");
    for (const plan of read) {
      expect(plan).toContain("contacts_sub_account_created_");
      expect(plan).not.toContain("Seq Scan on contacts");
      expect(plan).not.toContain("Sort Key");
      // Rows read from contacts: today's (at most 144) or the first five.
      for (const [, rows] of plan.matchAll(/on contacts \(actual rows=(\d+)/g)) expect(Number(rows)).toBeLessThanOrEqual(145);
    }
  });

  it("counts Your numbers without reading automations, messages or webinars", async () => {
    const [plan, ...more] = await plans((tx) => dashboardNumbers(tx, sub, 7));
    expect(more).toHaveLength(0);
    expect(plan).not.toMatch(/workflow_events|messages|webinar_registrations|form_submissions|Seq Scan on contacts/);
    expect(plan).toMatch(/contacts_sub_account_created/);
  });

  it("loads the shown widgets in one transaction, and only those", async () => {
    const all = new Set<DashboardWidget>(DASHBOARD_WIDGETS.map((w) => w.key));
    const q = { userId: owner, range: 30, widgets: all };
    const d = await as(owner, (tx) => loadDashboard(tx, sub, q));
    expect(d.leads!.latest.map((l) => l.name)).toEqual(["P0", "P1", "P2", "P3", "P4"]);
    expect(d.numbers!.newContacts).toBeGreaterThan(4000);
    expect([d.tasks!.counts.open, d.appointments!.total, d.conversations!.total, d.deals!.open]).toEqual([0, 0, 0, 0]);
    const some = await as(owner, (tx) => loadDashboard(tx, sub, { ...q, widgets: new Set<DashboardWidget>(["leads"]) }));
    expect(some).toMatchObject({ numbers: null, tasks: null, appointments: null, conversations: null, deals: null });
    // As a person without the other modules, row-level security still decides.
    const his = await as(limited, (tx) => loadDashboard(tx, sub, { ...q, userId: limited }));
    expect(his.leads!.latest).toHaveLength(5);
  });
});
