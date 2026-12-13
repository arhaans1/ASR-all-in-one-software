import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { withUser } from "../src/client";
import { subAccounts } from "../src/schema";
import { createTestDb, type TestDb } from "./helpers";

/** Group icons and channel emoji (0952/0953, docs/COMMUNITY.md "Group icon" and "Channels"): checks and the portal reads. */

let t: TestDb;
let agencyId: string;
let subId: string;
let groupId: string;
let channelId: string;
let student: string;

const one = async <T = Record<string, unknown>>(query: ReturnType<typeof sql>) => [...(await t.admin.execute(query))][0] as T;
const code = (p: Promise<unknown>) => p.then(() => undefined, (e: { code?: string; cause?: { code?: string } }) => e.cause?.code ?? e.code);

beforeAll(async () => {
  t = await createTestDb();
  const owner = await t.createUser("owner@example.com");
  agencyId = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.execute<{ id: string }>(sql`select app.create_agency('Agency', 'agency') as id`))[0]!.id);
  subId = await withUser(t.admin, { sub: owner }, async (tx) => (await tx.insert(subAccounts).values({ agencyId, name: "Client" }).returning())[0]!.id);
  groupId = (await one<{ id: string }>(sql`insert into communities (agency_id, sub_account_id, name, kind, status) values (${agencyId}, ${subId}, 'Circle', 'group', 'published') returning id`)).id;
  channelId = (await one<{ id: string }>(sql`insert into community_channels (agency_id, sub_account_id, community_id, name) values (${agencyId}, ${subId}, ${groupId}, 'Wins') returning id`)).id;
  student = (await one<{ id: string }>(sql`insert into contacts (agency_id, sub_account_id, email) values (${agencyId}, ${subId}, 'asha@example.com') returning id`)).id;
  await t.admin.execute(sql`insert into community_members (agency_id, sub_account_id, community_id, contact_id) values (${agencyId}, ${subId}, ${groupId}, ${student})`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("group icons and channel emoji", () => {
  it("take an https icon and a short emoji only", async () => {
    expect(await code(t.admin.execute(sql`update communities set icon_url = 'http://x.test/a.png' where id = ${groupId}`))).toBe("23514");
    expect(await code(t.admin.execute(sql`update community_channels set emoji = '' where id = ${channelId}`))).toBe("23514");
    expect(await code(t.admin.execute(sql`update community_channels set emoji = repeat('x', 17) where id = ${channelId}`))).toBe("23514");
  });

  it("are in the portal's reads", async () => {
    await t.admin.execute(sql`update communities set icon_url = 'https://cdn.test/sun.png' where id = ${groupId}`);
    await t.admin.execute(sql`update community_channels set emoji = '🏆' where id = ${channelId}`);
    const feed = await one<{ f: { community: { icon_url: string }; channels: { id: string; emoji: string | null }[] } }>(sql`select app.community_feed(${subId}, ${student}, ${groupId}, null, 20) as f`);
    expect(feed.f.community.icon_url).toBe("https://cdn.test/sun.png");
    expect(feed.f.channels.find((c) => c.id === channelId)!.emoji).toBe("🏆");
    const space = await one<{ s: { groups: { id: string; icon_url: string | null }[] } }>(sql`select app.student_space(${subId}, ${student}) as s`);
    expect(space.s.groups.find((g) => g.id === groupId)!.icon_url).toBe("https://cdn.test/sun.png");
  });
});
