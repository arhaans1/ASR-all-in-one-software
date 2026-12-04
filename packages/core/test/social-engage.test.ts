import { contacts, conversations, messages, socialAccounts, socialComments, socialIdentities, socialPosts, socialPostTargets, subAccountMembers, withService, withUser, workflowEnrollments, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createContact,
  createSubAccount,
  createWorkflow,
  deliverMessage,
  deliverSocialMessage,
  encryptSecret,
  getConversation,
  handleSocialWebhook,
  listSocialPostChoices,
  mergeContacts,
  parseSocialWebhook,
  queueMessage,
  runDueWorkflows,
  runSocialInsights,
  runSocialOutbox,
  saveWorkflow,
  setWorkflowStatus,
  socialInsightsOverview,
  socialWebhookChallenge,
  subscribeSocialWebhooks,
  verifySocialSignature,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

const SECRET = "test-app-secret";
let t: TestDb;
let owner: string;
let inboxUser: string; // Conversations and contacts only (no social planner)
let otherUser: string; // another client account
let agencyId: string;
let subAccountId: string;
let otherSub: string;
let fb: string; // the Facebook Page account
let ig: string; // its Instagram account
let otherFb: string; // the same Page connected in another client account
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const run = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);

// ── A fake Graph API (no real tokens): handlers by "METHOD path"; every call is recorded ─────────────────────────────
type Call = { method: string; path: string; params: Record<string, string> };
let calls: Call[] = [];
type Handler = (c: Call) => { status?: number; body: unknown };
function graph(handlers: Record<string, Handler | unknown>) {
  return (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    const params = Object.fromEntries(method === "GET" ? url.searchParams : new URLSearchParams(String(init?.body ?? "")));
    const c: Call = { method, path: url.pathname.replace(/^\/v[\d.]+\//, ""), params };
    calls.push(c);
    const h = handlers[`${method} ${c.path}`] ?? handlers[`${method} *`];
    if (h === undefined) return Response.json({ error: { message: `no handler for ${method} ${c.path}`, code: 100 } }, { status: 400 });
    const r = typeof h === "function" ? (h as Handler)(c) : h && typeof h === "object" && "status" in h && "body" in h ? (h as { status: number; body: unknown }) : { body: h };
    return Response.json(r.body, { status: r.status ?? 200 });
  }) as unknown as typeof fetch;
}
const deps = (handlers: Record<string, Handler | unknown> = {}) => ({ fetch: graph(handlers), appSecret: SECRET });
const sign = (raw: string) => `sha256=${createHmac("sha256", SECRET).update(raw).digest("hex")}`;
const deliver = async (body: unknown, handlers: Record<string, Handler | unknown> = {}) => {
  const raw = JSON.stringify(body);
  return handleSocialWebhook(run, raw, sign(raw), deps(handlers));
};

// Webhook payloads as Meta sends them.
const fbComment = (o: { id: string; from: string; name?: string; text: string; post?: string; parent?: string }) => ({
  object: "page",
  entry: [{ id: "111", time: 1764000000, changes: [{ field: "feed", value: { item: "comment", verb: "add", comment_id: o.id, post_id: o.post ?? "111_900", parent_id: o.parent ?? o.post ?? "111_900", from: { id: o.from, name: o.name ?? "Priya Sharma" }, message: o.text, created_time: Math.floor(Date.now() / 1000), post: { permalink_url: "https://www.facebook.com/111/posts/900" } } }] }],
});
const igComment = (o: { id: string; from: string; username: string; text: string; media?: string }) => ({
  object: "instagram",
  entry: [{ id: "1781", time: Math.floor(Date.now() / 1000), changes: [{ field: "comments", value: { id: o.id, from: { id: o.from, username: o.username }, text: o.text, media: { id: o.media ?? "1795" } } }] }],
});
const messenger = (o: { mid: string; from: string; text: string; page?: string; echo?: boolean }) => ({
  object: "page",
  entry: [{ id: o.page ?? "111", time: Date.now(), messaging: [{ sender: { id: o.echo ? "111" : o.from }, recipient: { id: o.echo ? o.from : "111" }, timestamp: Date.now(), message: { mid: o.mid, text: o.text, ...(o.echo ? { is_echo: true } : {}) } }] }],
});
const igDm = (o: { mid: string; from: string; text: string; story?: "reply" | "mention" }) => ({
  object: "instagram",
  entry: [
    {
      id: "1781",
      time: Date.now(),
      messaging: [
        {
          sender: { id: o.from },
          recipient: { id: "1781" },
          timestamp: Date.now(),
          message: {
            mid: o.mid,
            text: o.text,
            ...(o.story === "reply" ? { reply_to: { story: { id: "st1", url: "https://lookaside.fbsbx.test/story.jpg" } } } : {}),
            ...(o.story === "mention" ? { attachments: [{ type: "story_mention", payload: { url: "https://lookaside.fbsbx.test/mention.jpg" } }] } : {}),
          },
        },
      ],
    },
  ],
});

const commentRow = async (externalId: string, accountId = fb) => (await t.admin.select().from(socialComments).where(and(eq(socialComments.accountId, accountId), eq(socialComments.externalId, externalId))))[0];
const identity = async (userId: string, accountId = fb) => (await t.admin.select().from(socialIdentities).where(and(eq(socialIdentities.accountId, accountId), eq(socialIdentities.externalUserId, userId))))[0];
const contactOf = async (id: string) => (await t.admin.select().from(contacts).where(eq(contacts.id, id)))[0]!;
const messageRow = async (id: string) => (await t.admin.select().from(messages).where(eq(messages.id, id)))[0]!;
const convOf = async (contactId: string) => (await t.admin.select().from(conversations).where(eq(conversations.contactId, contactId)))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  inboxUser = await t.createUser("inbox@example.com");
  otherUser = await t.createUser("other@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  otherSub = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(subAccountMembers).values([
    { agencyId, subAccountId, userId: inboxUser, role: "user", modules: ["conversations", "contacts"] },
    { agencyId, subAccountId: otherSub, userId: otherUser, role: "admin" },
  ]);
  const token = encryptSecret("page-token-111");
  const [a, b, c] = await t.admin
    .insert(socialAccounts)
    .values([
      { agencyId, subAccountId, platform: "facebook", externalId: "111", pageId: "111", name: "Smile Dental", encryptedToken: token, connectedBy: owner },
      { agencyId, subAccountId, platform: "instagram", externalId: "1781", pageId: "111", name: "Smile Dental IG", username: "smiledental", encryptedToken: token, connectedBy: owner },
      { agencyId, subAccountId: otherSub, platform: "facebook", externalId: "111", pageId: "111", name: "Smile Dental", encryptedToken: token, connectedBy: owner },
    ])
    .returning({ id: socialAccounts.id });
  fb = a!.id;
  ig = b!.id;
  otherFb = c!.id;
});

afterAll(async () => {
  await t?.cleanup();
});

describe("webhook checks", () => {
  it("answers Meta's subscription check only with the verify token from the env", () => {
    const env = { SOCIAL_META_VERIFY_TOKEN: "verify-me" };
    expect(socialWebhookChallenge("subscribe", "verify-me", env)).toBe(true);
    expect(socialWebhookChallenge("subscribe", "wrong", env)).toBe(false);
    expect(socialWebhookChallenge("unsubscribe", "verify-me", env)).toBe(false);
    expect(socialWebhookChallenge("subscribe", "verify-me", {})).toBe(false);
    expect(socialWebhookChallenge("subscribe", null, env)).toBe(false);
  });

  it("checks X-Hub-Signature-256 against the app secret and rejects anything else", async () => {
    const raw = JSON.stringify(messenger({ mid: "m.sig", from: "5001", text: "hi" }));
    expect(verifySocialSignature(raw, sign(raw), SECRET)).toBe(true);
    expect(verifySocialSignature(raw, sign(raw).replace("sha256=", "sha1="), SECRET)).toBe(false);
    expect(verifySocialSignature(`${raw} `, sign(raw), SECRET)).toBe(false);
    expect(verifySocialSignature(raw, null, SECRET)).toBe(false);
    expect(await handleSocialWebhook(run, raw, "sha256=00", deps())).toEqual({ ok: false, recorded: 0 });
    expect(await handleSocialWebhook(run, raw, sign(raw), { ...deps(), appSecret: null })).toMatchObject({ ok: false });
    expect(await t.admin.select().from(messages).where(eq(messages.providerMessageId, `${fb}:m.sig`))).toHaveLength(0);
    // Signed but not JSON: accepted (so Meta doesn't retry) and ignored.
    expect(await handleSocialWebhook(run, "not json", sign("not json"), deps())).toEqual({ ok: true, recorded: 0 });
  });

  it("parses comments, DMs and story events, and leaves out echoes, edits and the Page's own comments", () => {
    expect(parseSocialWebhook(fbComment({ id: "111_900_1", from: "5001", text: "Price?" }))).toMatchObject([{ platform: "facebook", kind: "comment", entryId: "111", userId: "5001", commentId: "111_900_1", postId: "111_900", parentId: null, text: "Price?" }]);
    expect(parseSocialWebhook(fbComment({ id: "111_900_2", from: "111", text: "Thanks!" }))).toEqual([]);
    const edited = fbComment({ id: "111_900_3", from: "5001", text: "x" });
    edited.entry[0]!.changes[0]!.value.verb = "edited";
    expect(parseSocialWebhook(edited)).toEqual([]);
    expect(parseSocialWebhook(igComment({ id: "1796", from: "6001", username: "riya", text: "Nice" }))).toMatchObject([{ platform: "instagram", kind: "comment", username: "riya", postId: "1795" }]);
    expect(parseSocialWebhook(messenger({ mid: "m.1", from: "5001", text: "hello" }))).toMatchObject([{ kind: "dm", mid: "m.1" }]);
    expect(parseSocialWebhook(messenger({ mid: "m.2", from: "5001", text: "our reply", echo: true }))).toEqual([]);
    expect(parseSocialWebhook(igDm({ mid: "ig.1", from: "6001", text: "love it", story: "reply" }))).toMatchObject([{ kind: "story_reply", mediaUrl: "https://lookaside.fbsbx.test/story.jpg" }]);
    expect(parseSocialWebhook(igDm({ mid: "ig.2", from: "6001", text: "", story: "mention" }))).toMatchObject([{ kind: "story_mention" }]);
    expect(parseSocialWebhook({ object: "whatsapp_business_account", entry: [] })).toEqual([]);
    expect(parseSocialWebhook("nonsense")).toEqual([]);
  });
});

describe("comments and DMs in Conversations", () => {
  it("records a Facebook comment on a new contact, once, in every client account that connected the Page", async () => {
    const r = await deliver(fbComment({ id: "111_900_10", from: "5001", name: "Priya Sharma", text: "What's the price?" }));
    expect(r).toEqual({ ok: true, recorded: 2 });
    const c = await commentRow("111_900_10");
    expect(c).toMatchObject({ subAccountId, postExternalId: "111_900", body: "What's the price?", permalink: "https://www.facebook.com/111/posts/900" });
    const person = await contactOf(c!.contactId);
    expect(person).toMatchObject({ firstName: "Priya", lastName: "Sharma", source: "Facebook" });
    const m = await messageRow(c!.messageId!);
    expect(m).toMatchObject({ channel: "facebook", direction: "inbound", body: "What's the price?", providerMessageId: `${fb}:111_900_10` });
    expect(m.social).toMatchObject({ kind: "comment", accountId: fb, commentId: c!.id, postExternalId: "111_900" });
    expect(await commentRow("111_900_10", otherFb)).toMatchObject({ subAccountId: otherSub });
    // Meta delivers again: nothing new.
    expect(await deliver(fbComment({ id: "111_900_10", from: "5001", text: "What's the price?" }))).toEqual({ ok: true, recorded: 0 });
    expect(await t.admin.select().from(socialComments).where(eq(socialComments.externalId, "111_900_10"))).toHaveLength(2);
  });

  it("matches the same person again, and names a new DM sender from their Messenger profile", async () => {
    await deliver(fbComment({ id: "111_901_1", from: "5001", text: "Also, do you open Sundays?", post: "111_901" }));
    const first = await commentRow("111_900_10");
    const second = await commentRow("111_901_1");
    expect(second!.contactId).toBe(first!.contactId);

    calls = [];
    await deliver(messenger({ mid: "m.10", from: "5002", text: "Hi, can I book?" }), { "GET 5002": { first_name: "Arjun", last_name: "Mehta" } });
    expect(calls.map((c) => c.path)).toEqual(["5002", "5002"]); // looked up once per client account
    const who = await identity("5002");
    expect(who).toMatchObject({ name: "Arjun Mehta" });
    expect(who!.lastInboundDmAt).not.toBeNull();
    expect(await contactOf(who!.contactId)).toMatchObject({ firstName: "Arjun", lastName: "Mehta" });
    // Known now: no second lookup.
    calls = [];
    await deliver(messenger({ mid: "m.11", from: "5002", text: "Tomorrow 5pm?" }));
    expect(calls).toHaveLength(0);
    // A lookup that fails still records the message, under a placeholder name.
    await deliver(messenger({ mid: "m.12", from: "5003", text: "hello" }), { "GET 5003": { status: 400, body: { error: { message: "no", code: 100 } } } });
    expect(await contactOf((await identity("5003"))!.contactId)).toMatchObject({ firstName: "Facebook", lastName: "user" });
  });

  it("records Instagram comments and DMs, and story replies and mentions with their media", async () => {
    await deliver(igComment({ id: "1796", from: "6001", username: "riya.k", text: "Is this available?" }));
    const c = await commentRow("1796", ig);
    expect(await contactOf(c!.contactId)).toMatchObject({ firstName: "@riya.k", source: "Instagram" });
    await deliver(igDm({ mid: "ig.10", from: "6001", text: "Loved this!", story: "reply" }), { "GET 6001": { username: "riya.k" } });
    await deliver(igDm({ mid: "ig.11", from: "6001", text: "", story: "mention" }));
    const msgs = await t.admin.select().from(messages).where(eq(messages.conversationId, (await convOf(c!.contactId)).id));
    expect(msgs.map((m) => m.social?.kind).sort()).toEqual(["comment", "story_mention", "story_reply"]);
    const mention = msgs.find((m) => m.social?.kind === "story_mention")!;
    expect(mention.body).toBe("(mentioned you in their story)");
    expect(mention.social?.mediaUrl).toBe("https://lookaside.fbsbx.test/mention.jpg");
  });

  it("shows the thread's comments and DM windows to someone with Conversations, and nothing to other accounts", async () => {
    const c = await commentRow("111_900_10");
    const conv = await convOf(c!.contactId);
    const view = await as(inboxUser, (tx) => getConversation(tx, subAccountId, conv.id));
    expect(view!.social.comments[c!.messageId!]).toMatchObject({ commentId: c!.id, platform: "facebook", canPrivateReply: true, replied: false });
    expect(view!.messages.find((m) => m.id === c!.messageId)?.social?.kind).toBe("comment");
    expect(await as(otherUser, (tx) => tx.select().from(socialComments).where(eq(socialComments.subAccountId, subAccountId)))).toHaveLength(0);
    expect(await as(otherUser, (tx) => tx.select().from(socialIdentities).where(eq(socialIdentities.subAccountId, subAccountId)))).toHaveLength(0);
  });
});

describe("replying from the inbox", () => {
  const sendAs = async (userId: string, conversationId: string, data: Parameters<typeof queueMessage>[3], handlers: Record<string, Handler | unknown>) => {
    const queued = await as(userId, (tx) => queueMessage(tx, { agencyId, subAccountId, userId }, conversationId, data));
    return run((tx) => deliverMessage(tx, queued!, { fetch: graph(handlers) }));
  };

  it("posts a public reply under a Facebook comment and an Instagram comment", async () => {
    const c = await commentRow("111_900_10");
    const conv = await convOf(c!.contactId);
    calls = [];
    expect(await sendAs(inboxUser, conv.id, { channel: "facebook", body: "It's ₹999. DM us to book!", social: { kind: "comment_reply", commentId: c!.id } }, { "POST 111_900_10/comments": { id: "111_900_99" } })).toBe("sent");
    expect(calls[0]!.params.message).toBe("It's ₹999. DM us to book!");
    expect((await commentRow("111_900_10"))!.repliedAt).not.toBeNull();
    const sent = (await t.admin.select().from(messages).where(eq(messages.providerMessageId, `${fb}:111_900_99`)))[0]!;
    expect(sent).toMatchObject({ direction: "outbound", status: "sent", channel: "facebook" });

    const igc = await commentRow("1796", ig);
    const igConv = await convOf(igc!.contactId);
    calls = [];
    expect(await sendAs(owner, igConv.id, { channel: "instagram", body: "Yes!", social: { kind: "comment_reply", commentId: igc!.id } }, { "POST 1796/replies": { id: "1799" } })).toBe("sent");
    expect(calls[0]!.path).toBe("1796/replies");
  });

  it("sends one private reply per comment, links the commenter's Messenger id, and refuses a second", async () => {
    const c = await commentRow("111_901_1");
    const conv = await convOf(c!.contactId);
    calls = [];
    expect(await sendAs(inboxUser, conv.id, { channel: "facebook", body: "Sending you the price list.", social: { kind: "private_reply", commentId: c!.id } }, { "POST 111/messages": { recipient_id: "7007", message_id: "m.out.1" } })).toBe("sent");
    expect(JSON.parse(calls[0]!.params.recipient!)).toEqual({ comment_id: "111_901_1" });
    expect(JSON.parse(calls[0]!.params.message!)).toEqual({ text: "Sending you the price list." });
    expect(calls[0]!.params.messaging_type).toBe("RESPONSE");
    expect((await commentRow("111_901_1"))!.privateRepliedAt).not.toBeNull();
    expect((await identity("7007"))!.contactId).toBe(c!.contactId);
    expect(await errorOf(as(inboxUser, (tx) => queueMessage(tx, { agencyId, subAccountId, userId: inboxUser }, conv.id, { channel: "facebook", body: "again", social: { kind: "private_reply", commentId: c!.id } })))).toMatch(/already/i);
  });

  it("refuses a private reply after 7 days, and a DM outside the 24-hour window (no cold DMs)", async () => {
    await deliver(fbComment({ id: "111_902_1", from: "5004", name: "Old Comment", text: "hi", post: "111_902" }));
    const c = await commentRow("111_902_1");
    await t.admin.update(socialComments).set({ commentedAt: sql`now() - interval '8 days'` }).where(eq(socialComments.id, c!.id));
    const conv = await convOf(c!.contactId);
    expect(await errorOf(as(owner, (tx) => queueMessage(tx, { agencyId, subAccountId, userId: owner }, conv.id, { channel: "facebook", body: "late", social: { kind: "private_reply", commentId: c!.id } })))).toMatch(/7 days/);
    // Commented but never messaged: no DM.
    expect(await errorOf(as(owner, (tx) => queueMessage(tx, { agencyId, subAccountId, userId: owner }, conv.id, { channel: "facebook", body: "cold", social: { kind: "dm", accountId: fb } })))).toMatch(/24 hours/);
    // A sender whose last message is 2 days old: closed too.
    const who = await identity("5003");
    await t.admin.update(socialIdentities).set({ lastInboundDmAt: sql`now() - interval '2 days'` }).where(eq(socialIdentities.id, who!.id));
    const conv3 = await convOf(who!.contactId);
    expect(await errorOf(as(owner, (tx) => queueMessage(tx, { agencyId, subAccountId, userId: owner }, conv3.id, { channel: "facebook", body: "late", social: { kind: "dm", accountId: fb } })))).toMatch(/24 hours/);
    // And the database says the same if the window closed after queueing.
    const [m] = await t.admin
      .insert(messages)
      .values({ agencyId, subAccountId, conversationId: conv3.id, direction: "outbound", channel: "facebook", body: "sneaky", status: "queued", social: { kind: "dm", accountId: fb } })
      .returning({ id: messages.id });
    expect(await run((tx) => deliverSocialMessage(tx, m!.id, deps()))).toBe("failed");
    expect((await messageRow(m!.id)).error).toMatch(/24 hours/);
  });

  it("DMs inside the window, keeps a rate-limited send queued, and retries it from the outbox", async () => {
    const who = await identity("5002");
    const conv = await convOf(who!.contactId);
    const queued = await as(inboxUser, (tx) => queueMessage(tx, { agencyId, subAccountId, userId: inboxUser }, conv.id, { channel: "facebook", body: "See you at 5!", social: { kind: "dm", accountId: fb } }));
    expect(await run((tx) => deliverSocialMessage(tx, queued!.messageId, deps({ "POST 111/messages": { status: 400, body: { error: { message: "Too many calls", code: 613 } } } })))).toBe("queued");
    const waiting = await messageRow(queued!.messageId);
    expect(waiting.status).toBe("queued");
    expect(waiting.social?.tries).toBe(1);
    // Not due yet.
    expect((await runSocialOutbox(run, deps())).claimed).toBe(0);
    await t.admin.update(messages).set({ social: sql`social || jsonb_build_object('nextAt', now() - interval '1 second')` }).where(eq(messages.id, queued!.messageId));
    calls = [];
    expect(await runSocialOutbox(run, deps({ "POST 111/messages": { recipient_id: "5002", message_id: "m.out.2" } }))).toMatchObject({ claimed: 1, sent: 1 });
    expect(JSON.parse(calls[0]!.params.recipient!)).toEqual({ id: "5002" });
    expect((await messageRow(queued!.messageId)).status).toBe("sent");
  });

  it("marks the account for reconnecting when Meta says the token is no longer valid", async () => {
    const who = await identity("5002");
    const conv = await convOf(who!.contactId);
    const queued = await as(owner, (tx) => queueMessage(tx, { agencyId, subAccountId, userId: owner }, conv.id, { channel: "facebook", body: "ping", social: { kind: "dm", accountId: fb } }));
    expect(await run((tx) => deliverSocialMessage(tx, queued!.messageId, deps({ "POST 111/messages": { status: 400, body: { error: { message: "Session expired", code: 190 } } } })))).toBe("failed");
    expect((await t.admin.select().from(socialAccounts).where(eq(socialAccounts.id, fb)))[0]!.status).toBe("error");
    await t.admin.update(socialAccounts).set({ status: "connected", lastError: null }).where(eq(socialAccounts.id, fb));
  });
});

describe("workflow triggers and steps", () => {
  const wfWith = async (name: string, trigger: Parameters<typeof saveWorkflow>[3]["trigger"], steps: Parameters<typeof saveWorkflow>[3]["steps"]) => {
    const wf = await as(owner, (tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, name));
    await as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name, trigger, steps }));
    await as(owner, (tx) => setWorkflowStatus(tx, subAccountId, wf, "active"));
    return wf;
  };
  const enrolled = (wf: string) => t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, wf));

  it("keyword comments on a picked post: reply publicly, private-reply once, tag and create a deal", async () => {
    const wf = await wfWith(
      "Price comments",
      { type: "social_comment_keyword", platform: "facebook", accountId: null, postIds: ["900"], keywords: ["price", "cost"] },
      [
        { id: "a", type: "social_reply_comment", body: "Sent you a DM, {{contact.first_name}}!" },
        { id: "b", type: "social_private_reply", body: "Here's the price list." },
        { id: "c", type: "social_private_reply", body: "A second one is skipped." },
        { id: "d", type: "add_tag", tag: "price-lead" },
      ],
    );
    const any = await wfWith("Any comment", { type: "social_comment", platform: null, accountId: null, postIds: [] }, [{ id: "a", type: "add_tag", tag: "commented" }]);
    await deliver(fbComment({ id: "111_900_20", from: "5010", name: "Kavya Rao", text: "What's the PRICE please?" }));
    await deliver(fbComment({ id: "111_900_21", from: "5011", name: "No Match", text: "Nice photo" }));
    await deliver(fbComment({ id: "111_903_1", from: "5012", name: "Other Post", text: "price?", post: "111_903" }));
    const e = await enrolled(wf);
    expect(e).toHaveLength(1);
    expect(e[0]!.context).toMatchObject({ social: { platform: "facebook", post_id: "111_900", kind: "comment" } });
    expect(await enrolled(any)).toHaveLength(3);

    calls = [];
    await runDueWorkflows(run, {
      fetch: graph({
        "POST 111_900_20/comments": { id: "111_900_77" },
        "POST 111/messages": { recipient_id: "8008", message_id: "m.wf.1" },
      }),
    });
    expect(calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST 111_900_20/comments", "POST 111/messages"]);
    expect(calls[0]!.params.message).toBe("Sent you a DM, Kavya!");
    const c = await commentRow("111_900_20");
    expect(c!.repliedAt).not.toBeNull();
    expect(c!.privateRepliedAt).not.toBeNull();
    expect((await contactOf(c!.contactId)).tags).toEqual(expect.arrayContaining(["price-lead", "commented"]));
    const [done] = await enrolled(wf);
    expect(done!.status).toBe("completed");
  });

  it("DM and Instagram story triggers, with a DM step that only sends inside the window", async () => {
    const dm = await wfWith("DMs", { type: "social_dm", platform: "facebook", accountId: fb }, [{ id: "a", type: "social_send_dm", body: "Thanks for writing! We'll reply soon." }]);
    const story = await wfWith("Story mentions", { type: "instagram_story", accountId: null, kind: "story_mention" }, [{ id: "a", type: "add_tag", tag: "mentioned-us" }]);
    const reply = await wfWith("Reply step without a comment", { type: "social_dm", platform: null, accountId: null }, [{ id: "a", type: "social_reply_comment", body: "x" }]);
    await deliver(messenger({ mid: "m.30", from: "5020", text: "Hello!" }), { "GET 5020": { name: "Neha Gupta" } });
    await deliver(igDm({ mid: "ig.30", from: "6020", text: "", story: "mention" }), { "GET 6020": { username: "neha.g" } });
    await deliver(igDm({ mid: "ig.31", from: "6021", text: "wow", story: "reply" }), { "GET 6021": { username: "someone" } });
    expect(await enrolled(dm)).toHaveLength(1);
    expect(await enrolled(story)).toHaveLength(1);
    expect(await enrolled(reply)).toHaveLength(1); // story events don't fire "New DM"
    calls = [];
    await runDueWorkflows(run, { fetch: graph({ "POST 111/messages": { recipient_id: "5020", message_id: "m.wf.2" } }) });
    expect(calls).toHaveLength(1);
    expect(JSON.parse(calls[0]!.params.recipient!)).toEqual({ id: "5020" });
    const [r] = await enrolled(reply);
    expect(r!.status).toBe("completed");
    const events = await t.admin.execute<{ kind: string; detail: string }>(sql`select kind, detail from workflow_events where enrollment_id = ${r!.id} order by created_at`);
    expect(events.find((x) => x.kind === "skipped")?.detail).toMatch(/comment/i);
  });

  it("a DM step outside the window is skipped, not sent", async () => {
    const wf = await wfWith("Tag then DM", { type: "tag_added", tag: "follow-up" }, [{ id: "a", type: "social_send_dm", body: "Following up" }]);
    const who = await identity("5003"); // last DM 2 days ago
    await as(owner, (tx) => tx.update(contacts).set({ tags: ["follow-up"] }).where(eq(contacts.id, who!.contactId)));
    const kavya = (await commentRow("111_900_20"))!.contactId; // commented, never DM'd
    await as(owner, (tx) => tx.update(contacts).set({ tags: sql`array_append(tags, 'follow-up')` }).where(eq(contacts.id, kavya)));
    calls = [];
    await runDueWorkflows(run, { fetch: graph({}) });
    expect(calls).toHaveLength(0);
    for (const e of await enrolled(wf)) {
      const events = await t.admin.execute<{ kind: string }>(sql`select kind from workflow_events where enrollment_id = ${e.id}`);
      expect(events.map((x) => x.kind)).toContain("skipped");
    }
  });

  it("validates trigger settings", async () => {
    const wf = await as(owner, (tx) => createWorkflow(tx, { agencyId, subAccountId, userId: owner }, "Bad"));
    expect(await errorOf(as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Bad", trigger: { type: "social_comment_keyword", platform: null, accountId: null, postIds: [], keywords: [] }, steps: [] })))).toMatch(/keyword/i);
    expect(await errorOf(as(owner, (tx) => saveWorkflow(tx, subAccountId, wf, { name: "Bad", trigger: { type: "social_comment", platform: null, accountId: null, postIds: ["abc"] }, steps: [] })))).toMatch(/Post ids/);
  });
});

describe("contacts", () => {
  it("merging contacts moves their Facebook / Instagram identities and comments", async () => {
    const { id: keep } = await as(owner, (tx) => createContact(tx, { agencyId, subAccountId, userId: owner }, { firstName: "Priya", lastName: "S", email: "priya@example.com" }));
    const c = await commentRow("111_900_10");
    await as(owner, (tx) => mergeContacts(tx, keep, [c!.contactId]));
    expect((await commentRow("111_900_10"))!.contactId).toBe(keep);
    expect((await identity("5001"))!.contactId).toBe(keep);
  });
});

describe("webhook subscriptions and insights", () => {
  it("subscribes Pages to feed and messages and records the result", async () => {
    calls = [];
    const r = await subscribeSocialWebhooks(run, subAccountId, { ...deps({ "POST 111/subscribed_apps": { success: true } }) });
    expect(r).toEqual({ on: 1, failed: 0, errors: [] });
    expect(calls[0]!.params.subscribed_fields).toBe("feed,messages");
    const rows = await t.admin.select().from(socialAccounts).where(eq(socialAccounts.subAccountId, subAccountId));
    expect(rows.every((a) => a.webhooksStatus === "on")).toBe(true);
    const bad = await subscribeSocialWebhooks(run, subAccountId, { ...deps({ "POST 111/subscribed_apps": { status: 403, body: { error: { message: "Missing pages_manage_metadata", code: 200 } } } }) });
    expect(bad.failed).toBe(1);
    expect((await t.admin.select().from(socialAccounts).where(eq(socialAccounts.id, fb)))[0]).toMatchObject({ webhooksStatus: "error", webhooksError: expect.stringContaining("pages_manage_metadata") });
  });

  it("reads post insights (leaving out metrics Meta refuses) and follower counts, and shows them in the overview", async () => {
    const [post] = await t.admin.insert(socialPosts).values({ agencyId, subAccountId, status: "posted", body: "Summer offer", scheduledAt: new Date(), createdBy: owner }).returning({ id: socialPosts.id });
    await t.admin.insert(socialPostTargets).values([
      { agencyId, subAccountId, postId: post!.id, accountId: fb, status: "posted", externalId: "111_900", postedAt: new Date() },
      { agencyId, subAccountId, postId: post!.id, accountId: ig, status: "posted", externalId: "1795", postedAt: new Date() },
    ]);
    const handlers = {
      "GET 111_900/insights": (c: Call) =>
        c.params.metric!.includes(",")
          ? { status: 400, body: { error: { message: "(#100) The value must be a valid insights metric", code: 100 } } }
          : c.params.metric === "post_impressions_unique"
            ? { body: { data: [{ name: "post_impressions_unique", values: [{ value: 420 }] }] } }
            : c.params.metric === "post_impressions"
              ? { body: { data: [{ name: "post_impressions", values: [{ value: 610 }] }] } }
              : { status: 400, body: { error: { message: "(#100) invalid metric", code: 100 } } },
      "GET 111_900": { shares: { count: 3 }, comments: { summary: { total_count: 5 } }, reactions: { summary: { total_count: 12 } } },
      "GET 1795/insights": { data: [{ name: "reach", values: [{ value: 900 }] }, { name: "views", values: [{ value: 1500 }] }, { name: "total_interactions", values: [{ value: 64 }] }, { name: "saved", values: [{ value: 4 }] }] },
      "GET 1795": { like_count: 50, comments_count: 10 },
      "GET 111": { followers_count: 2500, fan_count: 2400 },
      "GET 1781": { followers_count: 4100 },
    };
    const r = await runSocialInsights(run, { ...deps(handlers), limit: 10 });
    expect(r).toMatchObject({ posts: 2, failed: 0 });
    const targets = await t.admin.select().from(socialPostTargets).where(eq(socialPostTargets.postId, post!.id));
    const fbT = targets.find((x) => x.accountId === fb)!;
    expect(fbT.insights).toMatchObject({ reach: 420, impressions: 610, likes: 12, comments: 5, shares: 3 });
    expect(fbT.insights?.clicks).toBeNull(); // refused metric: left out
    expect(targets.find((x) => x.accountId === ig)!.insights).toMatchObject({ reach: 900, impressions: 1500, engagement: 64, likes: 50, comments: 10, saves: 4 });
    const accts = await t.admin.select().from(socialAccounts).where(eq(socialAccounts.subAccountId, subAccountId));
    expect(accts.find((a) => a.id === fb)!.followersCount).toBe(2500);
    expect(accts.find((a) => a.id === ig)!.followersCount).toBe(4100);
    // Not due again straight away.
    expect((await runSocialInsights(run, { ...deps(handlers) })).posts).toBe(0);

    const overview = await as(owner, (tx) => socialInsightsOverview(tx, subAccountId, 30));
    expect(overview.accounts.find((a) => a.id === ig)).toMatchObject({ followers: 4100, posts: 1, reach: 900 });
    expect(overview.posts).toHaveLength(2);
    expect(await as(owner, (tx) => listSocialPostChoices(tx, subAccountId))).toEqual(expect.arrayContaining([expect.objectContaining({ id: "111_900", label: "Summer offer" })]));
    // Another client account sees none of it.
    expect((await as(otherUser, (tx) => socialInsightsOverview(tx, subAccountId, 30))).posts).toHaveLength(0);
  });

  it("stops on a rate limit and keeps the last numbers with the error", async () => {
    const [post] = await t.admin.insert(socialPosts).values({ agencyId, subAccountId, status: "posted", body: "Another", scheduledAt: new Date(), createdBy: owner }).returning({ id: socialPosts.id });
    await t.admin.insert(socialPostTargets).values({ agencyId, subAccountId, postId: post!.id, accountId: ig, status: "posted", externalId: "1797", postedAt: new Date(), insights: { reach: 5 } });
    const r = await runSocialInsights(run, { ...deps({ "GET 1797/insights": { status: 400, body: { error: { message: "Application request limit reached", code: 4 } } } }), postId: post!.id });
    expect(r.rateLimited).toBe(true);
    const [row] = await t.admin.select().from(socialPostTargets).where(eq(socialPostTargets.postId, post!.id));
    expect(row!.insights).toMatchObject({ reach: 5, error: expect.stringContaining("limit") });
  });
});
