import { withService, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addMemberByEmail,
  createAgency,
  createCommunity,
  createMemberPost,
  createSubAccount,
  createTeamPost,
  getCommunity,
  listPosts,
  parsePollOptions,
  setPollClosed,
  studentPolls,
  updateCommunity,
  votePoll,
} from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const server = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Lets Conceive" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("community polls", () => {
  it("reads answers one per line", () => {
    expect(parsePollOptions("")).toBeNull();
    expect(parsePollOptions(" Morning \n\nEvening\r\n")).toEqual(["Morning", "Evening"]);
    expect(() => parsePollOptions("Only one")).toThrow("at least 2");
    expect(() => parsePollOptions("a\nb\nc\nd\ne\nf\ng")).toThrow("up to 6");
    expect(() => parsePollOptions("Yes\nyes")).toThrow("different");
    expect(() => parsePollOptions(`Yes\n${"x".repeat(81)}`)).toThrow("80 characters");
  });

  it("members vote once, can change it while open, and see the results; the team sees counts and closes it", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const id = await as(owner, (tx) => createCommunity(tx, scope, "Mums Circle"));
    await as(owner, (tx) => updateCommunity(tx, subAccountId, id, { name: "Mums Circle", description: "", status: "published" }));
    const c = (await as(owner, (tx) => getCommunity(tx, subAccountId, id)))!;
    const general = c.channels.find((ch) => ch.name === "General")!;
    const asha = await as(owner, (tx) => addMemberByEmail(tx, scope, id, { email: "asha@example.com", name: "Asha" }));
    const meera = await as(owner, (tx) => addMemberByEmail(tx, scope, id, { email: "meera@example.com", name: "Meera" }));
    const other = await as(owner, (tx) => createCommunity(tx, scope, "Other"));
    const outsider = await as(owner, (tx) => addMemberByEmail(tx, scope, other, { email: "x@example.com" }));

    const postId = await as(owner, (tx) => createTeamPost(tx, scope, id, { channelId: general.id, title: "Live call time", body: "Which time suits you?", pollOptions: "Morning\nEvening\nWeekend" }));
    const plain = await as(owner, (tx) => createTeamPost(tx, scope, id, { channelId: general.id, title: "", body: "No poll here" }));

    await server((tx) => votePoll(tx, subAccountId, asha, postId, 1));
    await server((tx) => votePoll(tx, subAccountId, meera, postId, 1));
    await server((tx) => votePoll(tx, subAccountId, asha, postId, 0)); // changed her mind
    let polls = await server((tx) => studentPolls(tx, subAccountId, asha, [postId, plain]));
    expect([...polls.keys()]).toEqual([postId]);
    expect(polls.get(postId)).toEqual({ post_id: postId, options: ["Morning", "Evening", "Weekend"], counts: [1, 1, 0], total: 2, mine: 0, mine_list: [0], multiple: false, closes_at: null, closed: false });

    // Not a member of this community: no poll and no vote.
    expect((await server((tx) => studentPolls(tx, subAccountId, outsider, [postId]))).size).toBe(0);
    await expect(server((tx) => votePoll(tx, subAccountId, outsider, postId, 0))).rejects.toThrow("gone");
    await expect(server((tx) => votePoll(tx, subAccountId, asha, postId, 3))).rejects.toThrow("Pick one");
    await expect(server((tx) => votePoll(tx, subAccountId, asha, plain, 0))).rejects.toThrow("gone");

    // Taking a vote back.
    await server((tx) => votePoll(tx, subAccountId, meera, postId, null));
    polls = await server((tx) => studentPolls(tx, subAccountId, meera, [postId]));
    expect(polls.get(postId)).toMatchObject({ counts: [1, 0, 0], total: 1, mine: null });

    // The team's view, then closing it.
    const posts = await as(owner, (tx) => listPosts(tx, id));
    expect(posts.find((p) => p.id === postId)).toMatchObject({ pollOptions: ["Morning", "Evening", "Weekend"], pollClosedAt: null, pollCounts: [1, 0, 0] });
    expect(posts.find((p) => p.id === plain)).toMatchObject({ pollOptions: null, pollCounts: null });
    await as(owner, (tx) => setPollClosed(tx, subAccountId, postId, true));
    await expect(server((tx) => votePoll(tx, subAccountId, meera, postId, 2))).rejects.toThrow("closed");
    expect((await server((tx) => studentPolls(tx, subAccountId, asha, [postId]))).get(postId)).toMatchObject({ closed: true, mine: 0 });
    await expect(as(owner, (tx) => setPollClosed(tx, subAccountId, plain, true))).rejects.toThrow("gone");

    // Answers can't be changed afterwards, and members can't add polls to their own posts.
    await expect(t.admin.execute(`update community_posts set poll_options = '{A,B}' where id = '${postId}'`)).rejects.toThrow();
    const mine = await server((tx) => createMemberPost(tx, subAccountId, asha, { channelId: general.id, title: "", body: "Hi" }));
    await expect(t.admin.execute(`update community_posts set poll_options = '{A,B}' where id = '${mine}'`)).rejects.toThrow();
  });
});
