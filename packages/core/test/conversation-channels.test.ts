import { conversations, messages, withUser, type UserTx } from "@asr/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, listConversations } from "../src";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("inbox channel filter", () => {
  it("lists conversations that have a message on the channel (notes don't count)", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const thread = async (name: string, channels: string[]) => {
      const contact = await as(owner, (tx) => createContact(tx, scope, { firstName: name, email: `${name.toLowerCase()}@example.com` }));
      const [c] = await t.admin.insert(conversations).values({ agencyId, subAccountId, contactId: contact.id }).returning({ id: conversations.id });
      if (channels.length) await t.admin.insert(messages).values(channels.map((channel) => ({ agencyId, subAccountId, conversationId: c!.id, channel, direction: channel === "note" ? "note" : "inbound", body: "Hi" })));
    };
    await thread("Asha", ["email"]);
    await thread("Ravi", ["whatsapp_qr", "email"]);
    await thread("Meera", ["chat"]);
    await thread("Kavya", ["note"]);
    const names = async (channel?: "email" | "whatsapp" | "chat" | "social") =>
      (await as(owner, (tx) => listConversations(tx, subAccountId, { channel }))).map((c) => c.name).sort();
    expect(await names()).toEqual(["Asha", "Kavya", "Meera", "Ravi"]);
    expect(await names("email")).toEqual(["Asha", "Ravi"]);
    expect(await names("whatsapp")).toEqual(["Ravi"]);
    expect(await names("chat")).toEqual(["Meera"]);
    expect(await names("social")).toEqual([]);
    // Each row's channel badge: the latest message that isn't a note.
    const badge = Object.fromEntries((await as(owner, (tx) => listConversations(tx, subAccountId))).map((c) => [c.name, c.lastChannel]));
    expect([badge.Asha, badge.Meera, badge.Kavya]).toEqual(["email", "chat", null]);
    // An unknown value is ignored rather than trusted.
    expect(await as(owner, (tx) => listConversations(tx, subAccountId, { channel: "sms" as "email" }))).toHaveLength(4);
  });
});
