import { withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  addLesson,
  addMemberComment,
  addModule,
  communityFeed,
  createAgency,
  createCommunity,
  createCourse,
  createMemberPost,
  createSubAccount,
  enrollByEmail,
  ensureGeneralCommunity,
  setCommunityStatus,
  studentSearch,
  updateCourse,
} from "../src";

// One search across the portal (docs/COURSES.md "Portal search"; Phase 6c): only what the member could open anyway.
let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
let asha: string;
let ravi: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const svc = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const contact = async (email: string) => (await t.admin.execute<{ id: string }>(sql`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`))[0]!.id;
const search = (who: string, q: string) => svc((tx) => studentSearch(tx, subAccountId, who, q));

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clay Studio" }));
  const mainId = (await as((tx) => ensureGeneralCommunity(tx, { agencyId, subAccountId })))!;
  const wheel = await as((tx) => createCourse(tx, scope(), "Wheel throwing"));
  await as((tx) => updateCourse(tx, subAccountId, wheel, { title: "Wheel throwing", description: "Centre the clay", coverImageUrl: "", status: "published" }));
  const mod = await as((tx) => addModule(tx, { agencyId, subAccountId }, wheel, "Basics"));
  await as((tx) => addLesson(tx, { agencyId, subAccountId }, wheel, mod, "Centring clay on the wheel"));
  const glaze = await as((tx) => createCourse(tx, scope(), "Glazing clay"));
  await as((tx) => updateCourse(tx, subAccountId, glaze, { title: "Glazing clay", description: "", coverImageUrl: "", status: "published" }));
  const gmod = await as((tx) => addModule(tx, { agencyId, subAccountId }, glaze, "Glazes"));
  await as((tx) => addLesson(tx, { agencyId, subAccountId }, glaze, gmod, "Mixing clay slips"));
  await as((tx) => createCourse(tx, scope(), "Clay draft course"));
  await as((tx) => enrollByEmail(tx, scope(), wheel, { email: "asha@example.com", name: "Asha Rao" }));
  await as((tx) => enrollByEmail(tx, scope(), glaze, { email: "ravi@example.com", name: "Ravi Clayton" }));
  asha = await contact("asha@example.com");
  ravi = await contact("ravi@example.com");

  // Asha posts in the main community; a private group's post only its members see.
  const feed = (await svc((tx) => communityFeed(tx, subAccountId, asha, mainId, null)))!;
  const post = await svc((tx) => createMemberPost(tx, subAccountId, asha, { channelId: feed.channels.find((c) => c.name === "General")!.id, title: "My first clay pot", body: "It cracked in the kiln." }));
  await svc((tx) => addMemberComment(tx, subAccountId, ravi, post as string, "Wedge the clay longer"));
  const group = await as((tx) => createCommunity(tx, scope(), "Kiln crew"));
  await as((tx) => setCommunityStatus(tx, subAccountId, group, "published"));
  const [ch] = await t.admin.execute<{ id: string }>(sql`select id from community_channels where community_id = ${group} limit 1`);
  await t.admin.execute(sql`insert into community_posts (agency_id, sub_account_id, community_id, channel_id, author_user_id, body) values (${agencyId}, ${subAccountId}, ${group}, ${ch!.id}, ${owner}, 'Secret clay recipe')`);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("Portal search", () => {
  it("finds posts, comments, members, courses and lessons the member can open", async () => {
    const r = (await search(asha, "CLAY"))!;
    expect(r.posts.map((p) => p.title)).toEqual(["My first clay pot"]);
    expect(r.posts[0]!.author.name).toContain("Asha");
    expect(r.comments.map((c) => [c.body, c.post])).toEqual([["Wedge the clay longer", "My first clay pot"]]);
    // Members by the name the portal shows (first name and last initial), never the hidden rest of the name.
    expect(r.members).toEqual([]);
    expect((await search(asha, "ravi"))!.members.map((m) => m.name)).toEqual(["Ravi C"]);
    // Published courses (with access or not), never drafts; lessons only of her own courses.
    expect(r.courses.map((c) => [c.title, c.access])).toEqual([["Glazing clay", false], ["Wheel throwing", true]]);
    expect(r.lessons.map((l) => [l.title, l.course])).toEqual([["Centring clay on the wheel", "Wheel throwing"]]);
  });

  it("wildcards are plain text, and short or unknown searches give nothing", async () => {
    expect(await search(asha, "c")).toBeNull();
    const r = (await search(asha, "%_%"))!;
    expect(r.posts.length + r.comments.length + r.members.length + r.courses.length + r.lessons.length).toBe(0);
    expect(await search(crypto.randomUUID(), "clay")).toBeNull();
  });

  it("only the server can call it", async () => {
    const member = await t.createUser("member@example.com");
    const code = await withUser(t.admin, { sub: member }, (tx) => studentSearch(tx, subAccountId, asha, "clay")).catch((e: { cause?: { code?: string } }) => e.cause?.code);
    expect(code).toBe("42501");
  });
});
