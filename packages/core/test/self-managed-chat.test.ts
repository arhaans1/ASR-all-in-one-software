import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  agencyChatOff, commClientUnread, createAgency, createMyTeamChannel, createSubAccount, ensureCommClientConversation, getCallAvailability, getClientHubRail, getCommConversation, getSubAccountAccess, hasMyTeam,
  getCommHubRail, listCommClientDms, listSupportThreads, openCommClientDm, supportInboxCounts, openSupportTicket, pickCommTopic, postCommMessage, postTeamChatLine, UserFacingError,
} from "../src/index";

// A self-managed account has no Team Chat with its agency (docs/COMM-HUB.md "Self-managed accounts"), through the server
// functions; the database side is tested in packages/db/test/self-managed-chat.test.ts.
let t: TestDb;
let owner: string, mia: string, raj: string, agencyId: string, self: string, managed: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);

beforeAll(async () => {
  t = await createTestDb();
  [owner, mia, raj] = (await Promise.all(["owner", "mia", "raj"].map((n) => t.createUser(`self-core-${n}@example.com`)))) as [string, string, string];
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Self Core", slug: "self-core" }));
  self = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Solo Shop", management: "self" }));
  managed = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Managed Co" }));
  for (const subAccountId of [self, managed]) for (const userId of [mia, raj]) await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId, userId, role: "admin" });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("a self-managed account's Team Chat", () => {
  it("goes by who manages a client account, never an internal workspace, like the database's own rule", async () => {
    expect(agencyChatOff({ kind: "client", management: "self" })).toBe(true);
    expect(agencyChatOff({ kind: "client", management: "managed" })).toBe(false);
    expect(agencyChatOff({ kind: "internal", management: "self" })).toBe(false);
    for (const [sub, off] of [[self, true], [managed, false]] as const) {
      const access = (await as(mia, (tx) => getSubAccountAccess(tx, mia, sub)))!;
      expect(agencyChatOff(access.subAccount)).toBe(off);
      expect((await as(mia, (tx) => tx.execute<{ v: boolean }>(sql`select app.comm_agency_chat_off(${sub}) as v`)))[0]!.v).toBe(off);
    }
  });

  it("refuses the agency chat to both sides with a message that points at support tickets", async () => {
    for (const user of [owner, mia]) {
      await expect(as(user, (tx) => ensureCommClientConversation(tx, self))).rejects.toThrow(new UserFacingError("This account is self-managed, so it has no chat with the agency. Use Support tickets instead."));
      await expect(as(user, (tx) => openCommClientDm(tx, self, user === owner ? mia : owner))).rejects.toThrow(/self-managed/);
    }
    // The chat every new account gets exists, but nobody can read it by its id.
    const [conv] = await t.admin.execute<{ id: string }>(sql`select id from comm_conversations where kind = 'client' and sub_account_id = ${self}`);
    for (const user of [owner, mia]) if (conv) expect(await as(user, (tx) => getCommConversation(tx, conv.id))).toBeNull();
    expect(await as(mia, (tx) => listCommClientDms(tx, self))).toEqual([]);
    expect(await as(mia, (tx) => getCallAvailability(tx, self))).toBeNull();
  });

  it("keeps My team for the account's own people, and support tickets to the agency", async () => {
    expect(await as(mia, (tx) => hasMyTeam(tx, self))).toBe(true);
    expect(await as(owner, (tx) => hasMyTeam(tx, self))).toBe(false);
    const channel = await as(mia, (tx) => createMyTeamChannel(tx, self, "sales", [mia, raj]));
    const topic = pickCommTopic((await as(mia, (tx) => getCommConversation(tx, channel)))!)!;
    await as(mia, (tx) => postCommMessage(tx, { topicId: topic.id, body: "Standup at 10" }));
    expect(await as(raj, (tx) => commClientUnread(tx, self))).toEqual({ agency: 0, team: 1 });
    const ticket = await as(mia, (tx) => openSupportTicket(tx, { agencyId, subAccountId: self, subject: "Domain help", body: "Our domain shows an error" }));
    expect(ticket).toBeTruthy();
    expect((await as(owner, (tx) => tx.execute(sql`select id from support_threads where sub_account_id = ${self}`))).length).toBe(1);
  });

  it("isn't in the agency's Client Hub at all, projects included; managed clients and internal workspaces are", async () => {
    const internal = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Our Workspace" }));
    // The agency's own workspace stays, whatever its management says.
    await t.admin.execute(sql`update sub_accounts set kind = 'internal', management = 'self' where id = ${internal}`);
    for (const subAccountId of [self, managed]) await t.admin.execute(sql`insert into projects (agency_id, sub_account_id, name, status) values (${agencyId}, ${subAccountId}, 'Launch', 'in_progress')`);
    await as(mia, async (tx) => postCommMessage(tx, { topicId: pickCommTopic((await getCommConversation(tx, await ensureCommClientConversation(tx, managed)))!)!.id, body: "Hello agency" }));
    const rail = await as(owner, (tx) => getClientHubRail(tx, agencyId));
    expect(rail.clients.map((c) => c.name).sort()).toEqual(["Managed Co", "Our Workspace"]);
    expect(rail.clients.find((c) => c.sub_account_id === managed)).toMatchObject({ unread: 1, last: { body: "Hello agency" } });
    expect(rail.clients[0]).not.toHaveProperty("self_managed");
    // The stage and warning counts go by these.
    expect(Object.keys(rail.projects!)).toEqual([managed]);
    expect((await as(owner, (tx) => getCommHubRail(tx, agencyId))).clients.map((c) => c.sub_account_id)).not.toContain(self);
    // Archived ones are left out of the owner's Archived filter too.
    await t.admin.execute(sql`update projects set status = 'archived' where agency_id = ${agencyId}`);
    expect((await as(owner, (tx) => getClientHubRail(tx, agencyId))).archived_clients!.map((c) => c.sub_account_id)).toEqual([managed]);
    await t.admin.execute(sql`update projects set status = 'in_progress' where agency_id = ${agencyId}`);
  });

  it("has its support tickets on the agency's Tickets page, apart from managed clients' ones", async () => {
    await as(raj, (tx) => openSupportTicket(tx, { agencyId, subAccountId: managed, subject: "Managed question", body: "How do I add a page?" }));
    const list = (management?: "self" | "managed") => as(owner, async (tx) => (await listSupportThreads(tx, owner, { agencyId, desk: "agency", management })).map((x) => [x.subject, x.selfManaged]));
    expect(await list()).toEqual(expect.arrayContaining([["Domain help", true], ["Managed question", false]]));
    expect(await list("self")).toEqual([["Domain help", true]]);
    expect(await list("managed")).toEqual([["Managed question", false]]);
    const open = (management?: "self" | "managed") => as(owner, async (tx) => (await supportInboxCounts(tx, owner, agencyId, management)).open);
    expect([await open(), await open("self"), await open("managed")]).toEqual([2, 1, 1]);
  });

  it("posts no onboarding line into a chat nobody can open, without failing the submit; a managed account gets it", async () => {
    expect(await as(mia, (tx) => postTeamChatLine(tx, self, "Onboarding form submitted."))).toBeNull();
    expect((await t.admin.execute(sql`select m.id from comm_messages m join comm_conversations c on c.id = m.conversation_id where c.kind = 'client' and c.sub_account_id = ${self}`)).length).toBe(0);
    expect(await as(mia, (tx) => postTeamChatLine(tx, managed, "Onboarding form submitted."))).toEqual(expect.any(String));
  });
});
