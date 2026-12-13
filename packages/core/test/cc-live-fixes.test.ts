import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberByEmail,
  communityTeamCount,
  createAgency,
  createCommunity,
  createSubAccount,
  getCommunity,
  listCommunities,
  setCommunityStatus,
  updateCommunity,
} from "../src";

// Publishing a group from its header, saving details without touching its status, and the team's count
// (docs/COMMUNITY.md "Publishing" and "Member counts").
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let groupId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
  groupId = await as((tx) => createCommunity(tx, scope(), "Inner circle"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("publishing a group", () => {
  it("publishes and goes back to Draft; saving details leaves the status alone", async () => {
    expect((await as((tx) => getCommunity(tx, subAccountId, groupId)))!.status).toBe("draft");
    await as((tx) => setCommunityStatus(tx, subAccountId, groupId, "published"));
    expect((await as((tx) => getCommunity(tx, subAccountId, groupId)))!.status).toBe("published");
    await as((tx) => updateCommunity(tx, subAccountId, groupId, { name: "Inner circle", description: "Weekly calls" }));
    const c = (await as((tx) => getCommunity(tx, subAccountId, groupId)))!;
    expect(c.status).toBe("published");
    expect(c.description).toBe("Weekly calls");
    await as((tx) => setCommunityStatus(tx, subAccountId, groupId, "draft"));
    expect((await as((tx) => getCommunity(tx, subAccountId, groupId)))!.status).toBe("draft");
  });

  it("refuses an unknown status and someone outside the account", async () => {
    await expect(as((tx) => setCommunityStatus(tx, subAccountId, groupId, "archived" as "draft"))).rejects.toThrow();
    const stranger = await t.createUser("stranger@example.com");
    await expect(withUser(t.admin, { sub: stranger }, (tx) => setCommunityStatus(tx, subAccountId, groupId, "published"))).rejects.toThrow(
      "Only admins can publish a community.",
    );
    expect((await as((tx) => getCommunity(tx, subAccountId, groupId)))!.status).toBe("draft");
  });
});

describe("member counts", () => {
  it("counts the team apart from members", async () => {
    await as((tx) => addMemberByEmail(tx, scope(), groupId, { email: "asha@example.com", name: "Asha Nair" }));
    // The team's own portal access (docs/COURSES.md "Team in the portal").
    await t.admin.execute(sql`
      with c as (insert into contacts (agency_id, sub_account_id, email, first_name) values (${agencyId}, ${subAccountId}, 'staff@example.com', 'Staff') returning id)
      insert into community_members (agency_id, sub_account_id, community_id, contact_id, source) select ${agencyId}, ${subAccountId}, ${groupId}, id, 'team' from c`);
    const row = (await as((tx) => listCommunities(tx, subAccountId))).find((c) => c.id === groupId)!;
    expect(row.members).toBe(1);
    expect(row.team).toBe(1);
    expect(await as((tx) => communityTeamCount(tx, groupId))).toBe(1);
  });
});
