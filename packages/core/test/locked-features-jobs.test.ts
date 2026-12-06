import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, setSubAccountFeature } from "../src";

// A locked or hidden feature stops its background jobs too: the work waits and resumes when it's turned back on.
let t: TestDb;
let owner: string;
let agencyId: string;
let on: string; // every feature enabled
let off: string; // the feature under test locked
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const lock = (feature: string, state: "locked" | "hidden" | null) => as((tx) => setSubAccountFeature(tx, off, feature, state));
const one = async <T>(q: ReturnType<typeof sql>) => (await t.admin.execute<T & Record<string, unknown>>(q))[0]!;
const contact = async (sub: string, name: string) =>
  (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, first_name, email) values (${agencyId}, ${sub}, ${name}, ${`${name.toLowerCase()}@lead.test`}) returning id`)).id;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  on = await as((tx) => createSubAccount(tx, { agencyId, name: "Open Co" }));
  off = await as((tx) => createSubAccount(tx, { agencyId, name: "Locked Co" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("background jobs follow feature states", () => {
  it("automations: no new runs while locked, runs in progress pause, and both resume when it's back on", async () => {
    const wf: Record<string, string> = {};
    const ct: Record<string, string> = {};
    for (const [k, sub] of Object.entries({ on, off })) {
      wf[k] = (await one<{ id: string }>(sql`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps)
        values (${agencyId}, ${sub}, 'Welcome', 'active', '{"type":"tag_added","tag":"vip"}'::jsonb, '[{"id":"s1","type":"add_tag","tag":"done"}]'::jsonb) returning id`)).id;
      ct[k] = await contact(sub, `Lead${k}`);
    }
    const enrolled = async (k: string) => (await one<{ n: number }>(sql`select count(*)::int as n from workflow_enrollments where workflow_id = ${wf[k]}`)).n;
    const claim = async () => (await t.admin.execute<{ sub_account_id: string }>(sql`select sub_account_id from app.claim_due_enrollments(50)`)).map((r) => r.sub_account_id);

    // A run started while Automations was on…
    await t.admin.execute(sql`select app.enroll_contact(${off}, ${ct.off}, 'tag_added', null, 'vip')`);
    expect(await enrolled("off")).toBe(1);
    await lock("automations", "locked");
    // …pauses; a trigger while it's locked starts nothing (and doesn't fail the action that fired it).
    await t.admin.execute(sql`delete from workflow_enrollments where workflow_id = ${wf.off}`);
    await t.admin.execute(sql`select app.enroll_contact(${off}, ${ct.off}, 'tag_added', null, 'vip')`);
    expect(await enrolled("off")).toBe(0);
    await lock("automations", null);
    await t.admin.execute(sql`select app.enroll_contact(${off}, ${ct.off}, 'tag_added', null, 'vip')`);
    await t.admin.execute(sql`select app.enroll_contact(${on}, ${ct.on}, 'tag_added', null, 'vip')`);
    expect([await enrolled("on"), await enrolled("off")]).toEqual([1, 1]);

    await lock("automations", "hidden");
    expect(await claim()).toEqual([on]);
    await lock("automations", null);
    expect(await claim()).toEqual([off]);
  });

  it("broadcasts and Send later messages wait while Conversations is locked", async () => {
    const queue = async (sub: string) => {
      const c = await contact(sub, `Reader${sub.slice(0, 4)}`);
      const b = (await one<{ id: string }>(sql`insert into broadcasts (agency_id, sub_account_id, name, subject, body, status, started_at)
        values (${agencyId}, ${sub}, 'News', 'Hi', 'Hello', 'sending', now()) returning id`)).id;
      await t.admin.execute(sql`insert into broadcast_recipients (agency_id, sub_account_id, broadcast_id, contact_id, email) values (${agencyId}, ${sub}, ${b}, ${c}, 'r@lead.test')`);
      const conv = (await one<{ id: string }>(sql`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${sub}, ${c}) returning id`)).id;
      await t.admin.execute(sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, scheduled_for)
        values (${agencyId}, ${sub}, ${conv}, 'outbound', 'email', 'Later', 'See you', 'scheduled', now() - interval '1 minute')`);
    };
    await queue(on);
    await queue(off);
    const broadcasts = async () => (await t.admin.execute<{ sub_account_id: string }>(sql`select sub_account_id from app.claim_broadcast_batch(50)`)).map((r) => r.sub_account_id);
    const later = async () => (await t.admin.execute<{ sub_account_id: string }>(sql`select sub_account_id from app.messages_scheduled_due(50)`)).map((r) => r.sub_account_id);

    await lock("conversations", "locked");
    expect(await broadcasts()).toEqual([on]);
    expect(await later()).toEqual([on]);
    await lock("conversations", null);
    expect(await broadcasts()).toEqual([off]);
    expect(await later()).toEqual([off]);
  });

  it("webinar reminders aren't sent while Webinars is locked", async () => {
    for (const sub of [on, off]) {
      const c = await contact(sub, `Viewer${sub.slice(0, 4)}`);
      const w = (await one<{ id: string }>(sql`insert into webinars (agency_id, sub_account_id, title, status) values (${agencyId}, ${sub}, 'Masterclass', 'published') returning id`)).id;
      await t.admin.execute(sql`insert into webinar_registrations (agency_id, sub_account_id, webinar_id, contact_id, session_at) values (${agencyId}, ${sub}, ${w}, ${c}, now() + interval '2 days')`);
    }
    const due = async () => [...new Set((await t.admin.execute<{ sub_account_id: string }>(sql`select sub_account_id from app.webinar_due_reminders(50)`)).map((r) => r.sub_account_id))];
    await lock("webinars", "locked");
    expect(await due()).toEqual([on]);
    await lock("webinars", null);
    expect((await due()).sort()).toEqual([on, off].sort());
  });

  it("scheduled social posts wait while the Social planner is locked", async () => {
    for (const [i, sub] of [on, off].entries()) {
      const acc = (await one<{ id: string }>(sql`insert into social_accounts (agency_id, sub_account_id, platform, external_id, page_id, name, encrypted_token)
        values (${agencyId}, ${sub}, 'facebook', ${`1000${i}`}, ${`2000${i}`}, 'Page', 'sealed') returning id`)).id;
      const post = (await one<{ id: string }>(sql`insert into social_posts (agency_id, sub_account_id, body, status, scheduled_at)
        values (${agencyId}, ${sub}, 'Hello', 'scheduled', now() - interval '1 minute') returning id`)).id;
      await t.admin.execute(sql`insert into social_post_targets (agency_id, sub_account_id, post_id, account_id) values (${agencyId}, ${sub}, ${post}, ${acc})`);
    }
    const claim = async () => (await t.admin.execute<{ sub_account_id: string }>(sql`select sub_account_id from app.social_publish_claim(10, null)`)).map((r) => r.sub_account_id);
    await lock("social", "locked");
    expect(await claim()).toEqual([on]);
    await lock("social", null);
    expect(await claim()).toEqual([off]);
  });
});
