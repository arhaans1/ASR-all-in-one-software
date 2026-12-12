import { platformAdmins, supportMessages, supportThreads, withService, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  articlesOnlyAnswer,
  chatHistory,
  clearPlatformSupportAi,
  createAgency,
  createKbArticle,
  createSubAccount,
  getChatView,
  getPlatformSupportAi,
  handOffSupportChat,
  listClientChatAccounts,
  replyAsStaff,
  setClientChatAccounts,
  setPlatformSupportAi,
  supportChatTurn,
  supportModelForThread,
  supportSystemPrompt,
  type SupportModel,
} from "../src";

// The support chat (docs/SUPPORT.md "Support chat") against a real database, with the model faked: no AI calls.
let t: TestDb;
let staff: string;
let owner: string;
let agencyId: string;
let subId: string;
const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: user }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const deps = (userId: string, model: SupportModel | null) => ({ asUser: <T>(fn: (tx: UserTx) => Promise<T>) => as(userId, fn), service, userId, model });

beforeAll(async () => {
  t = await createTestDb();
  staff = await t.createUser("chat-staff@example.com");
  owner = await t.createUser("chat-owner@example.com");
  await t.admin.insert(platformAdmins).values({ userId: staff, role: "support" });
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Chat Agency", slug: "chat-agency" }));
  subId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Chat Client" }));
  const base = { summary: "", area: "contacts", position: 10 };
  await as(staff, async (tx) => {
    await createKbArticle(tx, { ...base, slug: "import-contacts", title: "Import contacts", audience: "account", bodyMd: "Open Contacts, then Import, and pick a CSV file.", published: true });
    await createKbArticle(tx, { ...base, slug: "agency-billing", title: "Agency billing", audience: "agency", bodyMd: "Billing for your agency plan and import of invoices.", published: true });
    await createKbArticle(tx, { ...base, slug: "draft-import", title: "Draft import notes", audience: "account", bodyMd: "Import secrets not ready.", published: false });
  });
});
afterAll(async () => {
  await t?.cleanup();
});

describe("support chat", () => {
  it("answers from published articles for the right audience, links only those, and keeps the conversation", async () => {
    const model = vi.fn<SupportModel>(async () => ({ reply: "Go to Contacts › Import and pick your CSV.", articleSlugs: ["import-contacts", "made-up", "agency-billing"], confident: true, handoff: false }));
    const first = await supportChatTurn(deps(owner, model), { scope: { agencyId, subAccountId: subId }, message: "How do I import contacts?" });
    expect(first).toMatchObject({ status: "bot", answer: { reply: "Go to Contacts › Import and pick your CSV.", confident: true }, articles: [{ slug: "import-contacts", title: "Import contacts" }] });
    const { system, messages } = model.mock.calls[0]![0];
    expect(system).toContain('slug="import-contacts"');
    expect(system).not.toContain("agency-billing"); // a client account's chat reads client-account articles
    expect(system).not.toContain("draft-import"); // never drafts
    expect(messages).toEqual([{ role: "user", content: "How do I import contacts?" }]);

    await supportChatTurn(deps(owner, model), { threadId: first.threadId, message: "And a CSV with tags?" });
    expect(model.mock.calls[1]![0].messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    const view = (await as(owner, (tx) => getChatView(tx, first.threadId)))!;
    expect(view.messages.map((m) => m.from)).toEqual(["you", "assistant", "you", "assistant"]);
    expect(view.messages[1]!.articles).toEqual([{ slug: "import-contacts", title: "Import contacts" }]);
    // Nobody else's chat: another person can't carry it on.
    const stranger = await t.createUser("chat-stranger@example.com");
    await expect(supportChatTurn(deps(stranger, model), { threadId: first.threadId, message: "hi" })).rejects.toThrow();
  });

  it("without a key, or when the model fails, lists the matching articles and offers a person; those don't count", async () => {
    const none = await supportChatTurn(deps(owner, null), { scope: { agencyId, subAccountId: null }, message: "billing import" });
    expect(none.answer).toMatchObject({ confident: false, handoff: true });
    expect(none.articles.map((a) => a.slug).sort()).toEqual(["agency-billing", "import-contacts"]); // agency chats read both
    const failing = vi.fn<SupportModel>(async () => {
      throw new Error("overloaded");
    });
    const log = vi.fn();
    const failed = await supportChatTurn({ ...deps(owner, failing), log }, { threadId: none.threadId, message: "billing?" });
    expect(failed.answer!.reply).toContain("couldn't answer that just now");
    expect(log).toHaveBeenCalled();
    const rows = await t.admin.select().from(supportMessages).where(eq(supportMessages.threadId, none.threadId));
    expect(rows.filter((m) => m.authorKind === "ai").map((m) => m.via)).toEqual(["app", "app"]);
  });

  it("once handed to a person the assistant stops; staff answer in the chat", async () => {
    const model = vi.fn<SupportModel>(async () => ({ reply: "Try Import.", articleSlugs: [], confident: false, handoff: true }));
    const chat = await supportChatTurn(deps(owner, model), { scope: { agencyId, subAccountId: subId }, message: "Import keeps failing" });
    await as(owner, (tx) => handOffSupportChat(tx, chat.threadId));
    const next = await supportChatTurn(deps(owner, model), { threadId: chat.threadId, message: "It's a 5 MB file" });
    expect(next).toMatchObject({ status: "open", answer: null });
    expect(model).toHaveBeenCalledTimes(1);
    await as(staff, (tx) => replyAsStaff(tx, chat.threadId, "Looking now"));
    const view = (await as(owner, (tx) => getChatView(tx, chat.threadId)))!;
    expect(view.messages.map((m) => m.from)).toEqual(["you", "assistant", "update", "you", "support"]);
    expect((await t.admin.select().from(supportThreads).where(eq(supportThreads.id, chat.threadId)))[0]!.kind).toBe("chat");
  });

  it("ASR's chat runs on the key the platform owner sets (else the environment's); a client account's chat never falls back to ASR's", async () => {
    vi.stubEnv("APP_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
    const admin = await t.createUser("chat-admin@example.com");
    await t.admin.insert(platformAdmins).values({ userId: admin, role: "admin" });
    const envModel = vi.fn<SupportModel>();
    const { threadId } = await supportChatTurn(deps(owner, null), { scope: { agencyId, subAccountId: null }, message: "Where is billing?" });
    expect(await supportModelForThread(service, threadId, () => envModel)).toBe(envModel);

    await expect(as(staff, (tx) => setPlatformSupportAi(tx, { provider: "openai", model: "gpt-5", apiKey: "sk-test-123456789" }))).rejects.toThrow();
    await as(admin, (tx) => setPlatformSupportAi(tx, { provider: "openai", model: "gpt-5", apiKey: "sk-test-123456789" }));
    const info = await as(staff, (tx) => getPlatformSupportAi(tx));
    expect(info).toMatchObject({ provider: "openai", model: "gpt-5" });
    expect(JSON.stringify(info)).not.toContain("sk-test-123456789");
    const fromKey = await supportModelForThread(service, threadId, () => envModel);
    expect(fromKey).toBeTypeOf("function");
    expect(fromKey).not.toBe(envModel);

    // A client account's own person, with the agency's client chat off: no model at all (never ASR's key).
    const member = await t.createUser("chat-client@example.com");
    await t.admin.execute(sql`insert into sub_account_members (sub_account_id, agency_id, user_id, role) values (${subId}::uuid, ${agencyId}::uuid, ${member}::uuid, 'user')`);
    await t.admin.execute(sql`insert into agency_support_settings (agency_id, client_chat) values (${agencyId}::uuid, true) on conflict (agency_id) do update set client_chat = true`);
    const client = await supportChatTurn(deps(member, null), { scope: { agencyId, subAccountId: subId }, message: "How do I import?" });
    expect(await supportModelForThread(service, client.threadId, () => envModel)).toBeNull();

    await as(admin, (tx) => clearPlatformSupportAi(tx));
    expect(await as(staff, (tx) => getPlatformSupportAi(tx))).toBeNull();
    vi.unstubAllEnvs();
  });

  it("the agency picks which client accounts get the client chat; their people can't change it", async () => {
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Another Client" }));
    const list = () => as(owner, (tx) => listClientChatAccounts(tx, agencyId));
    expect((await list()).every((c) => c.chat)).toBe(true);
    await as(owner, (tx) => setClientChatAccounts(tx, agencyId, [other]));
    expect(await list()).toEqual(expect.arrayContaining([{ id: subId, name: "Chat Client", chat: false }, { id: other, name: "Another Client", chat: true }]));
    const member = await t.createUser("chat-picker@example.com");
    await t.admin.execute(sql`insert into sub_account_members (sub_account_id, agency_id, user_id, role) values (${subId}::uuid, ${agencyId}::uuid, ${member}::uuid, 'admin')`);
    await expect(as(member, (tx) => setClientChatAccounts(tx, agencyId, [subId, other]))).rejects.toThrow();
    await as(owner, (tx) => setClientChatAccounts(tx, agencyId, [subId, other]));
    expect((await list()).every((c) => c.chat)).toBe(true);
  });

  it("helpers: the history starts with the person, the prompt fences articles, the fallback offers a person", () => {
    expect(chatHistory([
      { authorKind: "ai", body: "hello", internal: false },
      { authorKind: "customer", body: "q", internal: false },
      { authorKind: "staff", body: "note", internal: true },
      { authorKind: "system", body: "Passed on", internal: false },
      { authorKind: "staff", body: "a", internal: false },
    ])).toEqual([{ role: "user", content: "q" }, { role: "assistant", content: "a" }]);
    const prompt = supportSystemPrompt([{ slug: "x", title: "X", audience: "account", text: "Body" }], "account");
    expect(prompt).toContain('<article slug="x" title="X">');
    expect(articlesOnlyAnswer([], "limit").reply).toContain("today's answers");
    expect(articlesOnlyAnswer([], "no_model")).toMatchObject({ articleSlugs: [], handoff: true });
  });
});
