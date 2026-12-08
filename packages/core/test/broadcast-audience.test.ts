import { broadcastRecipients, broadcasts, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  audienceContactIds,
  audienceSize,
  connectEmailChannel,
  createAgency,
  createBroadcast,
  createContact,
  createResendBroadcast,
  createSmartList,
  createSubAccount,
  deleteSmartList,
  getBroadcast,
  saveBroadcast,
  startBroadcast,
  type TransportFactory,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

// Broadcast audiences: a smart list, and resending an email broadcast to people who didn't open / click it.
let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const people: Record<string, string> = {};
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async () => ({ messageId: "<1@t>" }) });
const recipients = async (id: string) =>
  (await t.admin.execute<{ first_name: string }>(sql`select c.first_name from broadcast_recipients r join contacts c on c.id = r.contact_id where r.broadcast_id = ${id} order by c.first_name`)).map((r) => r.first_name);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  for (const [firstName, email, tags] of [
    ["Anu", "anu@example.com", ["vip"]],
    ["Bala", "bala@example.com", ["vip", "staff"]],
    ["Chitra", "chitra@example.com", ["vip"]],
    ["Dev", null, ["vip"]],
    ["Esha", "esha@example.com", []],
  ] as const) {
    people[firstName] = (await as(owner, (tx) => createContact(tx, scope(), { firstName, email: email ?? undefined, tags: [...tags] }))).id;
  }
  await as(owner, (tx) => connectEmailChannel(tx, scope(), { address: "hi@smile.in", displayName: null, host: "smtp.test", port: 465, user: "u", password: "p" }, transport));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("broadcast audiences", () => {
  it("send to a smart list, narrowed by the tag filters", async () => {
    const list = await as(owner, (tx) => createSmartList(tx, scope(), "VIPs", { tagsAny: ["vip"] }));
    const audience = { tags: [], excludeTags: ["staff"], smartListId: list, resend: null };
    expect(await as(owner, (tx) => audienceContactIds(tx, subAccountId, audience))).toHaveLength(4); // the list itself
    expect(await as(owner, (tx) => audienceSize(tx, subAccountId, audience))).toBe(2); // Anu and Chitra: Dev has no email, Bala is staff

    const id = await as(owner, (tx) => createBroadcast(tx, scope(), "VIP offer"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: "VIP offer", subject: "For you", body: "Hi", audience }));
    expect(await as(owner, (tx) => startBroadcast(tx, subAccountId, id, "https://app.test", null))).toBe(2);
    expect(await recipients(id)).toEqual(["Anu", "Chitra"]);
  });

  it("refuses a smart list that no longer exists, or both a list and a resend", async () => {
    const list = await as(owner, (tx) => createSmartList(tx, scope(), "Gone", { tagsAny: ["vip"] }));
    await as(owner, (tx) => deleteSmartList(tx, subAccountId, list));
    await expect(as(owner, (tx) => audienceSize(tx, subAccountId, { tags: [], excludeTags: [], smartListId: list }))).rejects.toThrow("That smart list no longer exists");
    await expect(
      as(owner, (tx) => audienceSize(tx, subAccountId, { tags: [], excludeTags: [], smartListId: list, resend: { broadcastId: list, who: "not_opened" } })),
    ).rejects.toThrow("Pick one of: a smart list, a resend or picked contacts");
  });

  it("resend to the people who didn't open, or didn't click, a sent email broadcast", async () => {
    // A sent broadcast to Anu, Chitra and Esha: Anu opened, Chitra clicked, Esha did neither.
    const [orig] = await t.admin
      .insert(broadcasts)
      .values({ agencyId, subAccountId, name: "Diwali offer", subject: "Diwali smiles", body: "Hi {{contact.first_name}}", status: "sent" })
      .returning({ id: broadcasts.id });
    for (const [name, opened, clicked] of [["Anu", true, false], ["Chitra", true, true], ["Esha", false, false]] as const) {
      const [conv] = await t.admin.execute<{ id: string }>(sql`insert into conversations (agency_id, sub_account_id, contact_id) values (${agencyId}, ${subAccountId}, ${people[name]}) returning id`);
      const [m] = await t.admin.execute<{ id: string }>(
        sql`insert into messages (agency_id, sub_account_id, conversation_id, direction, channel, subject, body, status, opened_at, clicked_at)
            values (${agencyId}, ${subAccountId}, ${conv!.id}, 'outbound', 'email', 'Diwali smiles', 'Hi', 'delivered', ${opened ? sql`now()` : null}, ${clicked ? sql`now()` : null}) returning id`,
      );
      await t.admin.insert(broadcastRecipients).values({ agencyId, subAccountId, broadcastId: orig!.id, contactId: people[name]!, email: `${name.toLowerCase()}@example.com`, status: "sent", messageId: m!.id });
    }

    const resend = await as(owner, (tx) => createResendBroadcast(tx, scope(), orig!.id, "not_opened"));
    const draft = await as(owner, (tx) => getBroadcast(tx, subAccountId, resend));
    expect(draft).toMatchObject({ name: "Diwali offer (resend: didn't open)", status: "draft", subject: "Diwali smiles", body: "Hi {{contact.first_name}}", audience: { resend: { broadcastId: orig!.id, who: "not_opened" } } });
    expect(await as(owner, (tx) => audienceSize(tx, subAccountId, draft!.audience))).toBe(1);
    expect(await as(owner, (tx) => audienceSize(tx, subAccountId, { ...draft!.audience, resend: { broadcastId: orig!.id, who: "not_clicked" } }))).toBe(2);

    await as(owner, (tx) => saveBroadcast(tx, subAccountId, resend, { name: draft!.name, subject: "Last chance: Diwali smiles", body: draft!.body, audience: draft!.audience }));
    expect(await as(owner, (tx) => startBroadcast(tx, subAccountId, resend, "https://app.test", null))).toBe(1);
    expect(await recipients(resend)).toEqual(["Esha"]);

    // Only a sent email broadcast can be resent, and only by someone who can see it.
    const draftOnly = await as(owner, (tx) => createBroadcast(tx, scope(), "Not sent"));
    await expect(as(owner, (tx) => createResendBroadcast(tx, scope(), draftOnly, "not_opened"))).rejects.toThrow("Only a sent email broadcast can be resent.");
    await expect(as(outsider, (tx) => createResendBroadcast(tx, { ...scope(), userId: outsider }, orig!.id, "not_opened"))).rejects.toThrow("Only a sent email broadcast can be resent.");
    const [row] = await t.admin.select({ n: sql<number>`count(*)::int` }).from(broadcasts).where(eq(broadcasts.subAccountId, subAccountId));
    expect(row!.n).toBe(4);
  });

  it("the database checks the contact ids belong to the broadcast's account", async () => {
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other clinic" }));
    const stranger = (await as(owner, (tx) => createContact(tx, { agencyId, subAccountId: other, userId: owner }, { firstName: "Stranger", email: "s@example.com" }))).id;
    const id = await as(owner, (tx) => createBroadcast(tx, scope(), "Ids"));
    await as(owner, (tx) => saveBroadcast(tx, subAccountId, id, { name: "Ids", subject: "S", body: "B", audience: { tags: [], excludeTags: [] } }));
    const [r] = await as(owner, (tx) => tx.execute<{ n: number }>(sql`select app.start_broadcast(${id}, 'https://app.test', null, ${`{${stranger},${people.Esha}}`}::uuid[]) as n`));
    expect(r!.n).toBe(1);
    expect(await recipients(id)).toEqual(["Esha"]);
  });
});
