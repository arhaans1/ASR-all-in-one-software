import { messages, profiles, subAccountMembers, teamNotifications, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createContact, createSubAccount, listTeamNotifications, openConversation, queueMessage } from "../src";
import { mentionedTeam } from "../src/note-mentions";

const team = [
  { userId: "a", name: "Asha" },
  { userId: "b", name: "Asha Rao" },
  { userId: "c", name: "Ravi Kumar" },
  { userId: "d", name: "" },
];

describe("mentionedTeam", () => {
  it("finds whole names after @, any case, longest first", () => {
    expect(mentionedTeam("@asha rao please call back, cc @Ravi Kumar.", team).sort()).toEqual(["b", "c"]);
    expect(mentionedTeam("Thanks @Asha!", team)).toEqual(["a"]);
    expect(mentionedTeam("@Asha and @Asha Rao", team).sort()).toEqual(["a", "b"]);
  });
  it("ignores partial names, plain text and empty names", () => {
    expect(mentionedTeam("@Ashalata called", team)).toEqual([]);
    expect(mentionedTeam("Asha Rao called", team)).toEqual([]);
    expect(mentionedTeam("email me at x@y.com @", team)).toEqual([]);
  });
});

describe("notes that mention teammates", () => {
  let t: TestDb;
  let owner: string;
  let sam: string;
  let priya: string;
  let agencyId: string;
  let subAccountId: string;
  const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

  beforeAll(async () => {
    t = await createTestDb();
    owner = await t.createUser("owner@example.com");
    sam = await t.createUser("sam@example.com");
    priya = await t.createUser("priya@example.com");
    for (const [id, name] of [[owner, "Olivia Owner"], [sam, "Sam Shah"], [priya, "Priya Nair"]] as const) await t.admin.update(profiles).set({ fullName: name }).where(eq(profiles.id, id));
    agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
    subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
    await t.admin.insert(subAccountMembers).values([
      { subAccountId, agencyId, userId: sam, role: "user", modules: ["conversations", "contacts"] },
      // Priya can't open conversations: she isn't told about notes.
      { subAccountId, agencyId, userId: priya, role: "user", modules: ["contacts"] },
    ]);
  });
  afterAll(async () => {
    await t?.cleanup();
  });

  it("alerts the people a note names who can open conversations, once, never the writer", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const contact = (await as(owner, (tx) => createContact(tx, scope, { firstName: "Meera", lastName: "Iyer" }))).id;
    const conv = await as(owner, (tx) => openConversation(tx, scope, contact));
    await as(owner, (tx) => queueMessage(tx, scope, conv, { channel: "note", body: "@sam shah can you call her back? cc @Priya Nair @Olivia Owner" }));

    const alerts = await as(sam, (tx) => listTeamNotifications(tx, subAccountId, sam));
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({ kind: "note_mention", title: "Olivia Owner mentioned you in a note" });
    expect(alerts[0]!.body).toContain('About Meera Iyer: "@sam shah can you call her back?');
    expect(alerts[0]!.link).toMatch(new RegExp(`^/s/${subAccountId}/conversations\\?c=${conv}#note-`));
    const all = await t.admin.select({ userId: teamNotifications.userId }).from(teamNotifications).where(eq(teamNotifications.kind, "note_mention"));
    expect(all.map((a) => a.userId)).toEqual([sam]);

    // Announced once; and nobody can announce someone else's note.
    const [note] = await t.admin.select({ id: messages.id }).from(messages).where(eq(messages.conversationId, conv));
    const again = (userId: string) => as(userId, (tx) => tx.execute<{ n: number }>(sql`select app.notify_note_mentions(${note!.id}::uuid, ${`{${sam}}`}::uuid[]) as n`));
    expect((await again(owner))[0]!.n).toBe(0);
    await t.admin.delete(teamNotifications);
    expect((await again(sam))[0]!.n).toBe(0);
    expect((await again(priya))[0]!.n).toBe(0);
  });
});
