import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { agencies, contacts, subAccounts, workflowEnrollments, workflows } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/** One automation run per contact and booking (migration 1542): docs/AUTOMATIONS.md "Appointments". */
let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t?.cleanup();
});

describe("automation runs about a booking", () => {
  it("a contact can have a run per booking in the same automation, but not two for one", async () => {
    const agencyId = (await t.admin.insert(agencies).values({ name: "Runs", slug: "runs" }).returning())[0]!.id;
    const subAccountId = (await t.admin.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id;
    const contactId = (await t.admin.insert(contacts).values({ agencyId, subAccountId, firstName: "Neha" }).returning())[0]!.id;
    const workflowId = (await t.admin.insert(workflows).values({ agencyId, subAccountId, name: "Booked", trigger: { type: "appointment_booked" } } as typeof workflows.$inferInsert).returning())[0]!.id;
    const run = (appointmentId: string | null) => t.admin.insert(workflowEnrollments).values({ agencyId, subAccountId, workflowId, contactId, appointmentId } as typeof workflowEnrollments.$inferInsert).onConflictDoNothing().returning();
    const [a, b] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
    expect(await run(a)).toHaveLength(1);
    expect(await run(b)).toHaveLength(1);
    expect(await run(null)).toHaveLength(1);
    expect([await run(a), await run(b), await run(null)]).toEqual([[], [], []]);
  });

  it("no function still names the old (workflow, contact) key: it would fail with no matching constraint", async () => {
    const rows = await t.admin.execute<{ name: string }>(sql`
      select p.proname as name from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('app', 'public') and p.prosrc ~* 'on\\s+conflict\\s*\\(\\s*workflow_id\\s*,\\s*contact_id\\s*\\)'`);
    expect(rows.map((r) => r.name)).toEqual([]);
  });

  it("the new functions are the server's alone", async () => {
    const names = ["workflow_run_appointment", "workflow_appointment_wait", "workflow_appointment_mark", "set_appointment_copy_event", "calendar_connection_email"];
    const rows = await t.admin.execute<{ name: string; anon: boolean; person: boolean; server: boolean }>(sql`
      select p.proname as name, has_function_privilege('anon', p.oid, 'execute') as anon,
        has_function_privilege('authenticated', p.oid, 'execute') as person, has_function_privilege('app_service', p.oid, 'execute') as server
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app' and p.proname in (${sql.join(names.map((x) => sql`${x}`), sql`, `)})`);
    expect(rows.map((r) => r.name).sort()).toEqual([...names].sort());
    for (const r of rows) expect(r).toMatchObject({ anon: false, person: false, server: true });
  });
});
