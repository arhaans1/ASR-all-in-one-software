import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createProject,
  createSubAccount,
  ensureCommClientConversation,
  getCommConversation,
  getOnboardingLock,
  listCommMessages,
  ONBOARDING_CHAT,
  pickCommTopic,
  postCommMessage,
  saveIntakeSection,
  setOnboardingLock,
  submitOnboarding,
} from "../src";

// docs/ONBOARDING-REVAMP.md "Onboarding lock" and "Team Chat note on submit": a locked client keeps Team Chat (and only
// that, besides onboarding), and their first submit posts one line there from their own account.

let t: TestDb;
let owner: string;
let client: string;
let agencyId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const can = (userId: string, sub: string, key: string) => as(userId, async (tx) => (await tx.execute<{ ok: boolean }>(sql`select app.can(${sub}::uuid, ${key}) as ok`))[0]!.ok);
const scope = (sub: string, userId: string) => ({ agencyId, subAccountId: sub, userId });
const chatLines = (sub: string) =>
  t.admin.execute<{ author: string; body: string }>(sql`
    select m.author_user_id as author, m.body from public.comm_messages m join public.comm_conversations c on c.id = m.conversation_id
    where c.sub_account_id = ${sub}::uuid and c.kind = 'client' and m.kind = 'user' order by m.created_at`);

async function lockedAccount(name: string, opts: { pendingStep?: boolean } = {}) {
  const sub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name }));
  await t.admin.insert(subAccountMembers).values({ subAccountId: sub, agencyId, userId: client, role: "user", modules: ["onboarding", "contacts"] });
  await t.admin.execute(sql`insert into public.contacts (agency_id, sub_account_id, first_name) values (${agencyId}::uuid, ${sub}::uuid, 'Asha')`);
  if (opts.pendingStep) {
    await as(owner, (tx) => createProject(tx, scope(sub, owner), { name: "Launch", status: "onboarding", operatorId: owner, funnelType: "CAM", driveFolderUrl: "", assetsFolderUrl: "", startVideoUrl: "", worksheetUrl: "" }));
    // A required onboarding step the client hasn't done yet.
    await t.admin.execute(sql`
      insert into public.project_tasks (agency_id, sub_account_id, project_id, phase_id, name, owner, is_onboarding)
      select p.agency_id, p.sub_account_id, p.project_id, p.id, 'Send the brand guide', 'client', true
      from public.project_phases p where p.sub_account_id = ${sub}::uuid order by p.position limit 1`);
  }
  await as(owner, (tx) => setOnboardingLock(tx, sub, "locked"));
  return sub;
}

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("chat-lock-owner@example.com");
  client = await t.createUser("chat-lock-client@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Chat Lock Agency", slug: "chat-lock-agency" }));
  // One optional step of the agency's own, so without a project the submitted form alone completes onboarding.
  await t.admin.execute(sql`
    insert into public.agency_delivery (agency_id, onboarding_steps)
    values (${agencyId}::uuid, '[{"key":"step_call","kind":"custom","name":"Book a call","required":false}]'::jsonb)
    on conflict (agency_id) do update set onboarding_steps = excluded.onboarding_steps`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Team Chat while onboarding is locked", () => {
  it("a locked client can open and post in Team Chat, while every other module stays refused", async () => {
    const sub = await lockedAccount("Chatty Clinic");
    expect(await can(client, sub, "contacts.view")).toBe(false);
    expect(await as(client, async (tx) => Number((await tx.execute<{ n: number }>(sql`select count(*)::int as n from public.contacts where sub_account_id = ${sub}::uuid`))[0]!.n))).toBe(0);

    const posted = await as(client, async (tx) => {
      const conversation = (await getCommConversation(tx, await ensureCommClientConversation(tx, sub)))!;
      expect(conversation.canPost).toBe(true);
      const topic = pickCommTopic(conversation)!;
      await postCommMessage(tx, { topicId: topic.id, body: "Where do I find my brand colours?" });
      return listCommMessages(tx, topic.id, { isOperator: false });
    });
    expect(posted.messages.map((m) => m.body)).toContain("Where do I find my brand colours?");
    expect(await chatLines(sub)).toEqual([{ author: client, body: "Where do I find my brand colours?" }]);
    // Still locked for everything else.
    expect(await can(client, sub, "contacts.view")).toBe(false);
    expect((await as(owner, (tx) => getOnboardingLock(tx, sub)))!.lock).toBe("locked");
  });
});

describe("Team Chat note when the client submits onboarding", () => {
  it("the client's first submit that completes onboarding posts one line from them; re-saves and re-submits post nothing", async () => {
    const sub = await lockedAccount("Submit Clinic");
    await as(client, (tx) => saveIntakeSection(tx, scope(sub, client), "contact", { firstName: "Asha" }));
    expect(await chatLines(sub)).toEqual([]);

    const r = await as(client, (tx) => submitOnboarding(tx, scope(sub, client), { clientSide: true }));
    expect(r).toMatchObject({ status: "submitted", complete: true, unlocked: true, firstSubmit: true, chatMessageId: expect.any(String) });
    expect(await chatLines(sub)).toEqual([{ author: client, body: ONBOARDING_CHAT.completed }]);
    expect(ONBOARDING_CHAT.completed).toBe("Onboarding submitted and completed.");
    // The team's email alert is still there, as before.
    expect(Number((await t.admin.execute<{ n: number }>(sql`select count(*)::int as n from public.team_notifications where sub_account_id = ${sub}::uuid and kind = 'onboarding_complete'`))[0]!.n)).toBe(1);

    // Editing an answer and submitting again: no second line.
    await as(client, (tx) => saveIntakeSection(tx, scope(sub, client), "contact", { firstName: "Asha R" }));
    const again = await as(client, (tx) => submitOnboarding(tx, scope(sub, client), { clientSide: true }));
    expect(again).toMatchObject({ firstSubmit: false, complete: true, unlocked: false, chatMessageId: null });
    expect(await chatLines(sub)).toHaveLength(1);
  });

  it("says steps are still to do when the form is in but the checklist isn't, and then completes once", async () => {
    const sub = await lockedAccount("Pending Clinic", { pendingStep: true });
    const r = await as(client, (tx) => submitOnboarding(tx, scope(sub, client), { clientSide: true }));
    expect(r).toMatchObject({ firstSubmit: true, complete: false, unlocked: false, chatMessageId: expect.any(String) });
    expect(await chatLines(sub)).toEqual([{ author: client, body: ONBOARDING_CHAT.pending }]);
    // Re-submitting with steps still open: nothing new.
    await as(client, (tx) => submitOnboarding(tx, scope(sub, client), { clientSide: true }));
    expect(await chatLines(sub)).toHaveLength(1);

    // The remaining steps get done; the next submit completes onboarding and says so, once.
    await t.admin.execute(sql`update public.project_tasks set done = true where sub_account_id = ${sub}::uuid and is_onboarding`);
    const done = await as(client, (tx) => submitOnboarding(tx, scope(sub, client), { clientSide: true }));
    expect(done).toMatchObject({ firstSubmit: false, complete: true, unlocked: true, chatMessageId: expect.any(String) });
    expect((await chatLines(sub)).map((l) => l.body)).toEqual([ONBOARDING_CHAT.pending, ONBOARDING_CHAT.completed]);
    await as(client, (tx) => submitOnboarding(tx, scope(sub, client), { clientSide: true }));
    expect(await chatLines(sub)).toHaveLength(2);
  });

  it("the agency's team submitting for the client posts nothing", async () => {
    const sub = await lockedAccount("Team Clinic");
    const r = await as(owner, (tx) => submitOnboarding(tx, scope(sub, owner), { clientSide: false }));
    expect(r).toMatchObject({ firstSubmit: true, complete: true, unlocked: true, chatMessageId: null });
    expect(await chatLines(sub)).toEqual([]);
  });
});
