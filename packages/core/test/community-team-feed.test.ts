import { withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { addTeamComment, createAgency, createCommunity, createSubAccount, createTeamPost, getCommunity, listPosts, setPostPinned } from "../src";

// The team's feed sorts and pages like the portal's (docs/COMMUNITY.md "Sorting and older posts").

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("team feed", () => {
  it("sorts by newest, activity and likes, a page at a time", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const id = await as(owner, (tx) => createCommunity(tx, scope, "Mums Circle"));
    const channelId = (await as(owner, (tx) => getCommunity(tx, subAccountId, id)))!.channels[0]!.id;
    const ids: Record<string, string> = {};
    for (const [key, hoursAgo, likes] of [["a", 50, 0], ["b", 40, 9], ["c", 30, 1], ["d", 2, 3]] as const) {
      ids[key] = await as(owner, (tx) => createTeamPost(tx, scope, id, { channelId, title: key, body: key }));
      await t.admin.execute(sql`update community_posts set created_at = now() - make_interval(hours => ${hoursAgo}), like_count = ${likes} where id = ${ids[key]}`);
    }
    await as(owner, (tx) => setPostPinned(tx, subAccountId, ids.a!, true));
    await as(owner, (tx) => addTeamComment(tx, scope, ids.c!, "Still going"));
    const names = async (view: Parameters<typeof listPosts>[3]) => (await as(owner, (tx) => listPosts(tx, id, undefined, view))).map((p) => p.title);

    expect(await names({})).toEqual(["a", "d", "c", "b"]);
    expect(await names({ sort: "active" })).toEqual(["a", "c", "d", "b"]);
    expect(await names({ sort: "top" })).toEqual(["b", "d", "c", "a"]);
    expect([...(await names({ limit: 2 })), ...(await names({ offset: 2, limit: 2 }))]).toEqual(["a", "d", "c", "b"]);
    expect(await names({ offset: -3, limit: 0 })).toEqual(["a"]);
    const c = (await as(owner, (tx) => listPosts(tx, id, undefined, { sort: "active" }))).find((p) => p.id === ids.c)!;
    expect(c.activeAt).toBeInstanceOf(Date);
    expect(c.activeAt.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });
});
