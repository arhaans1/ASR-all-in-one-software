import { withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, listConversations, openConversation, queueMessage } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const found = async (q: string) => (await as((tx) => listConversations(tx, subAccountId, { q }))).map((r) => r.name);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  const kavya = await as((tx) => createContact(tx, scope(), { firstName: "Kavya", lastName: "Iyer", phone: "98450 77777" }));
  const conv = await as((tx) => openConversation(tx, scope(), kavya.id));
  await as((tx) => queueMessage(tx, scope(), conv, { channel: "note", body: "Asked about teeth whitening" }));
  await as((tx) => queueMessage(tx, scope(), conv, { channel: "note", body: "Prefers mornings" }));
  const other = await as((tx) => createContact(tx, scope(), { firstName: "Rohan", lastName: "Mehta", phone: "+919800011111" }));
  await as((tx) => openConversation(tx, scope(), other.id));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Conversations search", () => {
  it("finds a thread by full name, by the phone typed with spaces or dashes, and by any message in it", async () => {
    expect(await found("Kavya")).toEqual(["Kavya Iyer"]);
    expect(await found("kavya  iyer")).toEqual(["Kavya Iyer"]);
    expect(await found("98450 77777")).toEqual(["Kavya Iyer"]);
    expect(await found("+91-98450-77777")).toEqual(["Kavya Iyer"]);
    expect(await found("9845077777")).toEqual(["Kavya Iyer"]);
    // An older message, not the latest preview.
    expect(await found("whitening")).toEqual(["Kavya Iyer"]);
    expect(await found("Prefers")).toEqual(["Kavya Iyer"]);
    expect(await found("nobody")).toEqual([]);
    // Short digit runs don't turn into a phone search that matches everyone.
    expect((await found("98")).sort()).toEqual(["Kavya Iyer", "Rohan Mehta"]);
    expect(await found("100%")).toEqual([]);
  });
});
