import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withAnon, withService, withUser } from "../src/client";
import { createTestDb, type TestDb } from "./helpers";

let t: TestDb;
beforeAll(async () => void (t = await createTestDb()));
afterAll(async () => t?.cleanup());

const n = async (q: ReturnType<typeof sql>) => Number([...(await t.admin.execute<{ n: number }>(q))][0]!.n);

// Migration 1507 (docs/ARCHITECTURE.md "The tick's schedule")
describe("app.prune_cron_history", () => {
  it("does nothing without pg_cron, then removes only runs older than it keeps, in batches", async () => {
    expect(await n(sql`select app.prune_cron_history() as n`)).toBe(0);
    await t.admin.execute(sql`create schema cron`);
    await t.admin.execute(sql`create table cron.job_run_details (runid bigint primary key, start_time timestamptz, end_time timestamptz)`);
    // One run an hour for 10 days, the newest still going (no end yet).
    await t.admin.execute(sql`insert into cron.job_run_details select 240 - i, now() - make_interval(hours => i), case when i > 0 then now() - make_interval(hours => i) end from generate_series(0, 239) i`);
    expect(await n(sql`select app.prune_cron_history(3, 100) as n`)).toBe(100);
    expect(await n(sql`select app.prune_cron_history() as n`)).toBe(240 - 100 - 72);
    expect(await n(sql`select app.prune_cron_history() as n`)).toBe(0);
    expect(await n(sql`select count(*) as n from cron.job_run_details where start_time > now() - interval '3 days'`)).toBe(72);
    // However it's called, a day always stays.
    await t.admin.execute(sql`select app.prune_cron_history(0, 100000)`);
    expect(await n(sql`select count(*) as n from cron.job_run_details`)).toBe(24);
  });

  it("nobody but the owner may call it", async () => {
    const id = await t.createUser("cron@example.com");
    const call = sql`select app.prune_cron_history()`;
    const code = (p: Promise<unknown>) => p.then(() => null, (e: { cause?: { code?: string } }) => e.cause?.code);
    expect(await code(withUser(t.admin, { sub: id }, (tx) => tx.execute(call)))).toBe("42501");
    expect(await code(withAnon(t.admin, (tx) => tx.execute(call)))).toBe("42501");
    expect(await code(withService(t.admin, (tx) => tx.execute(call)))).toBe("42501");
  });
});

// Migration 1506: an index starts with one of the foreign key's columns, so a change to the row it points to never reads the whole table.
describe("foreign keys of busy tables", () => {
  it("each to an account, a contact or a parent row has an index", async () => {
    const rows = await t.admin.execute<{ fk: string }>(sql`
      select c.conrelid::regclass::text || ' ' || c.conname as fk from pg_constraint c
      where c.contype = 'f' and c.confdeltype = 'c'
        and c.conrelid::regclass::text in ('communities', 'community_channels', 'community_posts', 'community_comments', 'community_members', 'community_levels',
          'community_member_badges', 'community_member_tiers', 'community_events', 'courses', 'course_modules', 'course_lessons', 'course_enrollments', 'lesson_progress',
          'pages', 'funnels', 'funnel_steps', 'drive_import_jobs', 'drive_import_items', 'meta_event_queue', 'media_folders', 'conversations', 'messages')
        and not exists (select 1 from pg_index i where i.indrelid = c.conrelid and i.indpred is null and i.indkey[0] = any (c.conkey))`);
    expect([...rows]).toEqual([]);
  });
});
