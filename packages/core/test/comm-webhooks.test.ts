import { agencyMembers, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { createHmac, randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  canManageAgencyWebhooks,
  createAgency,
  createCommWebhook,
  createSubAccount,
  deleteCommWebhook,
  deliverCommWebhook,
  getCommWebhook,
  listCommWebhooks,
  rotateCommWebhookSecret,
  runCommWebhooks,
  sendCommWebhookTest,
  signCommWebhook,
  updateCommWebhook,
  type CommWebhookInput,
} from "../src";

/**
 * Outbound Team Chat webhooks (docs/COMM-HUB.md "Webhooks") end to end on a real database: who may set one up, which
 * messages each one gets (nothing else causes a request), and the signed request itself.
 */
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
const U = {} as Record<"owner" | "staff" | "staff2" | "assigned" | "clientA" | "clientB" | "outsider", string>;
let agency: string;
let otherAgency: string;
let otherSub: string;
let subA: string;
let subB: string;
const ORIGIN = "https://crm.example.com";
const HOOK = "https://hooks.example.com/in";
const lookup = async () => ["93.184.216.34"];

const as = <T>(user: string, fn: (tx: UserTx) => Promise<T>, imp?: string) => withUser(t.admin, { sub: user, ...(imp ? { imp } : {}) }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const rows = async <T = Record<string, unknown>>(q: ReturnType<typeof sql>) => [...(await t.admin.execute(q))] as T[];
const val = async <T>(user: string, q: ReturnType<typeof sql>) => (await as(user, (tx) => tx.execute<{ v: T }>(q)))[0]!.v;

const hook = (user: string, input: Partial<CommWebhookInput> = {}, kind: "personal" | "agency" = "personal", ag = agency) =>
  as(user, (tx) => createCommWebhook(tx, { agencyId: ag, userId: user }, kind, { name: "Bot", url: HOOK, ...input }, { lookup }));
const convOf = async (sub: string) => (await rows<{ id: string }>(sql`select id from comm_conversations where kind = 'client' and sub_account_id = ${sub}`))[0]!.id;
const topicOf = async (conv: string) => (await rows<{ id: string }>(sql`select id from comm_topics where conversation_id = ${conv} and is_default`))[0]!.id;
const post = async (user: string, conv: string, body: string, parent: string | null = null) =>
  val<string>(user, sql`select app.comm_post_message(${await topicOf(conv)}::uuid, ${body}, ${parent}::uuid, false, '{}'::uuid[], '[]'::jsonb) as v`);
const legacy = (user: string, sub: string, body: string) =>
  as(user, (tx) => tx.execute(sql`insert into team_chat_messages (agency_id, sub_account_id, author_user_id, body) values (${agency}, ${sub}, ${user}, ${body})`));

type Sent = { url: string; headers: Headers; raw: string; json: any; init: RequestInit };
/** Runs what the server runs after a message, keeping every request that would have been made. */
async function run(answer: () => Promise<Response> | Response = () => new Response("ok")) {
  const sent: Sent[] = [];
  const fetchFake = (async (url: string, init: RequestInit) => {
    sent.push({ url, headers: new Headers(init.headers), raw: String(init.body), json: JSON.parse(String(init.body)), init });
    return answer();
  }) as unknown as typeof fetch;
  const result = await runCommWebhooks(service, { fetch: fetchFake, lookup, origin: ORIGIN });
  return { sent, bodies: sent.map((s) => s.json.message.body).sort(), result };
}

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "staff2", "assigned", "clientA", "clientB", "outsider"] as const) U[k] = await t.createUser(`hooks-${k.toLowerCase()}@example.com`);
  agency = await as(U.owner, (tx) => createAgency(tx, { name: "Hook Agency" }));
  otherAgency = await as(U.outsider, (tx) => createAgency(tx, { name: "Other Hook Agency" }));
  subA = await as(U.owner, (tx) => createSubAccount(tx, { agencyId: agency, name: "Mudit" }));
  subB = await as(U.owner, (tx) => createSubAccount(tx, { agencyId: agency, name: "Yash" }));
  otherSub = await as(U.outsider, (tx) => createSubAccount(tx, { agencyId: otherAgency, name: "Elsewhere" }));
  await t.admin.insert(subAccountMembers).values([
    { agencyId: agency, subAccountId: subA, userId: U.clientA, role: "admin" },
    { agencyId: agency, subAccountId: subB, userId: U.clientB, role: "admin" },
  ]);
  await t.admin.insert(agencyMembers).values([
    { agencyId: agency, userId: U.staff, role: "staff" },
    { agencyId: agency, userId: U.staff2, role: "staff" },
    { agencyId: agency, userId: U.assigned, role: "staff" },
  ]);
  // Works with Mudit only.
  await as(U.owner, (tx) => tx.execute(sql`select app.assign_staff(${agency}, ${U.assigned}, ${subA}, (select id from roles where key = 'agency_staff' and agency_id is null))`));
  await as(U.owner, (tx) => tx.execute(sql`select app.set_agency_wide(${agency}, ${U.assigned}, null)`));
});
afterEach(async () => {
  await t.admin.execute(sql`delete from comm_hub_webhooks`);
  await t.admin.execute(sql`delete from comm_webhook_queue`);
});
afterAll(async () => {
  await t?.cleanup();
});

describe("setting up a webhook", () => {
  it("shows the secret once and keeps only a sealed copy nobody signed in can read", async () => {
    const { webhook, signingSecret } = await hook(U.staff);
    expect(signingSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(webhook).toMatchObject({ scope: "personal", enabled: true, clientFilterMode: "all", chatTypes: ["client"], skipOwnMessages: true, secretLast4: signingSecret.slice(-4), lastDeliveredAt: null });
    expect(JSON.stringify(await as(U.staff, (tx) => listCommWebhooks(tx, agency)))).not.toContain(signingSecret);
    const [row] = await rows<{ signing_secret: string }>(sql`select signing_secret from comm_hub_webhooks`);
    expect(row!.signing_secret).not.toContain(signingSecret);
    await expect(as(U.staff, (tx) => tx.execute(sql`select signing_secret from comm_hub_webhooks`))).rejects.toThrow();
    await expect(as(U.staff, (tx) => tx.execute(sql`select * from app.comm_webhooks_claim(5)`))).rejects.toThrow();
    await expect(as(U.staff, (tx) => tx.execute(sql`select * from app.comm_webhook_target(${webhook.id})`))).rejects.toThrow();
    await expect(as(U.staff, (tx) => tx.execute(sql`select * from comm_webhook_queue`))).rejects.toThrow();
    await expect(as(U.staff, (tx) => tx.execute(sql`update comm_hub_webhooks set last_status_code = 200`))).rejects.toThrow();
    await expect(as(U.staff, (tx) => tx.execute(sql`update comm_hub_webhooks set owner_user_id = null`))).rejects.toThrow();
    // Nor does the activity log keep it.
    expect(JSON.stringify(await rows(sql`select * from audit_log where entity_type = 'comm_hub_webhooks'`))).not.toContain(row!.signing_secret);
  });

  it("refuses addresses that aren't public https", async () => {
    await expect(hook(U.staff, { url: "http://hooks.example.com/in" })).rejects.toThrow(/https/);
    await expect(hook(U.staff, { url: "https://169.254.169.254/latest" })).rejects.toThrow(/isn't public/);
    await expect(hook(U.staff, { url: "https://[::ffff:127.0.0.1]/" })).rejects.toThrow(/isn't public/);
    const { webhook } = await hook(U.staff);
    await expect(as(U.staff, (tx) => updateCommWebhook(tx, agency, webhook.id, { url: "https://10.0.0.1/" }, { lookup }))).rejects.toThrow(/isn't public/);
  });

  it("is private to its owner; only agency owners see and make agency-wide ones", async () => {
    const mine = (await hook(U.staff)).webhook;
    const agencyWide = (await hook(U.owner, {}, "agency")).webhook;
    const ids = async (u: string, ag = agency) => (await as(u, (tx) => listCommWebhooks(tx, ag))).map((w) => w.id);
    expect(await ids(U.staff)).toEqual([mine.id]);
    expect(await ids(U.owner)).toEqual([agencyWide.id]);
    for (const u of [U.staff2, U.clientA, U.outsider]) expect(await ids(u)).toEqual([]);
    for (const u of [U.owner, U.staff2]) {
      await expect(as(u, (tx) => updateCommWebhook(tx, agency, mine.id, { enabled: false }))).rejects.toThrow(/not found/);
      await expect(as(u, (tx) => rotateCommWebhookSecret(tx, agency, mine.id))).rejects.toThrow(/not found/);
      await expect(as(u, (tx) => deleteCommWebhook(tx, agency, mine.id))).rejects.toThrow(/not found/);
    }
    await expect(as(U.staff, (tx) => getCommWebhook(tx, otherAgency, mine.id))).rejects.toThrow(/not found/);
    expect(await as(U.owner, (tx) => canManageAgencyWebhooks(tx, agency))).toBe(true);
    expect(await as(U.staff, (tx) => canManageAgencyWebhooks(tx, agency))).toBe(false);
    await expect(hook(U.staff, {}, "agency")).rejects.toThrow(/Only agency owners/);
    // The database refuses on its own too: agency-wide by staff, one in someone else's name, a client's, another agency's.
    const insert = (u: string, own: string | null, ag = agency) =>
      as(u, (tx) => tx.execute(sql`insert into comm_hub_webhooks (agency_id, owner_user_id, created_by, name, url, signing_secret, secret_last4) values (${ag}, ${own}::uuid, ${u}, 'x', ${HOOK}, 's', 'last')`));
    await expect(insert(U.staff, null)).rejects.toThrow();
    await expect(insert(U.owner, U.staff)).rejects.toThrow();
    await expect(insert(U.clientA, U.clientA)).rejects.toThrow();
    await expect(insert(U.staff, U.staff, otherAgency)).rejects.toThrow();
  });

  it("takes only client accounts of the agency that the owner works with", async () => {
    await expect(hook(U.staff, { excludedSubAccountIds: [otherSub] })).rejects.toThrow(/client accounts of this agency/);
    await expect(hook(U.assigned, { clientFilterMode: "selected", includedSubAccountIds: [subB] })).rejects.toThrow(/client accounts of this agency/);
    await expect(hook(U.staff, { clientFilterMode: "selected" })).rejects.toThrow(/at least one client/);
    await expect(hook(U.staff, { chatTypes: [] })).rejects.toThrow();
    await expect(hook(U.owner, { chatTypes: ["client", "dm"] }, "agency")).rejects.toThrow(/Direct messages are private/);
    expect((await hook(U.assigned, { clientFilterMode: "selected", includedSubAccountIds: [subA] })).webhook.includedSubAccountIds).toEqual([subA]);
  });

  it("allows ten each", async () => {
    for (let i = 0; i < 10; i++) await hook(U.staff, { name: `Bot ${i}` });
    await expect(hook(U.staff)).rejects.toThrow(/10 webhooks/);
    await hook(U.staff2);
  });

  it("changes only what's passed, rotates the secret and deletes", async () => {
    const { webhook, signingSecret } = await hook(U.staff, { excludedSubAccountIds: [subB] });
    const off = await as(U.staff, (tx) => updateCommWebhook(tx, agency, webhook.id, { enabled: false, chatTypes: ["client", "dm"] }));
    expect(off).toMatchObject({ enabled: false, chatTypes: ["client", "dm"], excludedSubAccountIds: [subB], name: "Bot", secretLast4: webhook.secretLast4 });
    const next = await as(U.staff, (tx) => rotateCommWebhookSecret(tx, agency, webhook.id));
    expect(next.signingSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(next.signingSecret).not.toBe(signingSecret);
    await as(U.staff, (tx) => deleteCommWebhook(tx, agency, webhook.id));
    expect(await as(U.staff, (tx) => listCommWebhooks(tx, agency))).toEqual([]);
  });

  it("can't be made or changed while someone else is logged in as the person", async () => {
    const { webhook } = await hook(U.staff);
    const [s] = await rows<{ id: string }>(sql`insert into impersonation_sessions (agency_id, sub_account_id, impersonator_user_id, target_user_id, expires_at)
      values (${agency}, ${subA}, ${U.owner}, ${U.staff}, now() + interval '1 hour') returning id`);
    await expect(as(U.staff, (tx) => createCommWebhook(tx, { agencyId: agency, userId: U.staff }, "personal", { name: "Sneaky", url: HOOK }, { lookup }), s!.id)).rejects.toThrow();
    await expect(as(U.staff, (tx) => updateCommWebhook(tx, agency, webhook.id, { name: "Changed" }), s!.id)).rejects.toThrow();
    await expect(as(U.staff, (tx) => deleteCommWebhook(tx, agency, webhook.id), s!.id)).rejects.toThrow();
  });
});

describe("which messages are sent", () => {
  it("only the picked clients', or everyone's but the left-out ones", async () => {
    const [a, b] = [await convOf(subA), await convOf(subB)];
    const both = async () => {
      await post(U.clientA, a, "from A");
      await post(U.clientB, b, "from B");
      return (await run()).bodies;
    };
    const { webhook } = await hook(U.staff);
    const set = (p: Partial<CommWebhookInput>) => as(U.staff, (tx) => updateCommWebhook(tx, agency, webhook.id, p));
    expect(await both()).toEqual(["from A", "from B"]);
    await set({ excludedSubAccountIds: [subB] });
    expect(await both()).toEqual(["from A"]);
    await set({ clientFilterMode: "selected", includedSubAccountIds: [subB] }); // the left-out list no longer counts
    expect(await both()).toEqual(["from B"]);
    await set({ enabled: false });
    expect(await both()).toEqual([]);
    expect(await rows(sql`select 1 from comm_webhook_queue`)).toEqual([]); // nothing waits when no webhook is on
  });

  it("never the owner's own messages, unless they ask for them", async () => {
    const a = await convOf(subA);
    const { webhook } = await hook(U.staff);
    await hook(U.owner, {}, "agency");
    await post(U.staff, a, "my bot's reply");
    const first = await run();
    expect(first.sent).toHaveLength(1); // the agency's only
    await as(U.staff, (tx) => updateCommWebhook(tx, agency, webhook.id, { skipOwnMessages: false }));
    await post(U.staff, a, "again");
    expect((await run()).sent).toHaveLength(2);
  });

  it("only chats the owner can open now: assigned staff get their own clients'", async () => {
    await hook(U.assigned, { chatTypes: ["client", "internal_team", "group", "dm"] });
    await post(U.clientA, await convOf(subA), "from A");
    await post(U.clientB, await convOf(subB), "from B");
    await legacy(U.owner, subA, "team note about A");
    await post(U.owner, await val<string>(U.owner, sql`select app.comm_create_group(${agency}, 'Owners', ${`{${U.owner}}`}::uuid[]) as v`), "group secret");
    expect((await run()).bodies).toEqual(["from A"]);
    // Their access ends: so does the webhook, without anyone touching it.
    await t.admin.execute(sql`update memberships set status = 'suspended' where user_id = ${U.assigned}`);
    await post(U.clientA, await convOf(subA), "after they left");
    expect((await run()).sent).toEqual([]);
    await t.admin.execute(sql`update memberships set status = 'active' where user_id = ${U.assigned}`);
  });

  it("groups and direct messages only to the people in them, and never DMs to the agency's", async () => {
    const all = ["client", "internal_team", "group", "dm"] as const;
    await hook(U.staff, { name: "in", chatTypes: [...all], url: `${HOOK}/in` });
    await hook(U.staff2, { name: "out", chatTypes: [...all], url: `${HOOK}/out` });
    await hook(U.owner, { name: "agency", chatTypes: ["client", "internal_team", "group"], url: `${HOOK}/agency` }, "agency");
    const group = await val<string>(U.owner, sql`select app.comm_create_group(${agency}, 'Design', ${`{${U.owner},${U.staff}}`}::uuid[]) as v`);
    const noOwner = await val<string>(U.owner, sql`select app.comm_create_group(${agency}, 'Staff only', ${`{${U.staff},${U.assigned}}`}::uuid[]) as v`);
    const dm = await val<string>(U.owner, sql`select app.comm_open_dm(${agency}, ${U.staff}) as v`);
    const clientDm = await val<string>(U.clientA, sql`select app.comm_open_client_dm(${subA}, ${U.staff}) as v`);
    await post(U.owner, group, "in the group");
    await post(U.owner, dm, "just us");
    await post(U.clientA, clientDm, "client to staff");
    await post(U.staff, noOwner, "without the owners");
    const { sent } = await run();
    const got = (path: string) => sent.filter((s) => s.url.endsWith(path)).map((s) => [s.json.message.body, s.json.conversation.kind]).sort();
    expect(got("/in")).toEqual([["client to staff", "dm"], ["in the group", "group"], ["just us", "dm"]]);
    expect(got("/out")).toEqual([]);
    expect(got("/agency")).toEqual([["in the group", "group"]]);
    expect(sent.find((s) => s.json.message.body === "just us")!.json.app_url).toContain(`team=dm:${U.owner}`);
  });

  it("a client's direct message follows the client filter too", async () => {
    await hook(U.staff, { chatTypes: ["dm"], excludedSubAccountIds: [subA] });
    await post(U.clientA, await val<string>(U.clientA, sql`select app.comm_open_client_dm(${subA}, ${U.staff}) as v`), "left out");
    expect((await run()).sent).toEqual([]);
  });

  it("Internal Team and post_team_chat's older chats as internal_team", async () => {
    await hook(U.staff, { chatTypes: ["internal_team"], excludedSubAccountIds: [subB] });
    await legacy(U.owner, subA, "note on A");
    await legacy(U.owner, subB, "note on B");
    await post(U.owner, await val<string>(U.owner, sql`select app.comm_ensure_internal_team(${agency}) as v`), "all hands");
    await post(U.clientA, await convOf(subA), "client chat");
    const { sent, bodies } = await run();
    expect(bodies).toEqual(["all hands", "note on A"]);
    expect(sent.find((s) => s.json.message.body === "note on A")!.json).toMatchObject({
      conversation: { id: null, kind: "internal_team", title: "Team chat · Mudit", sub_account_id: subA, sub_account_name: "Mudit" }, topic: null, message: { is_client_sender: false, attachments: [] },
    });
  });

  it("each message once, nothing from another agency, and nothing old", async () => {
    await hook(U.staff);
    await hook(U.outsider, {}, "agency", otherAgency);
    const a = await convOf(subA);
    await post(U.clientA, a, "once");
    const both = await Promise.all([run(), run()]);
    expect(both.flatMap((r) => r.bodies)).toEqual(["once"]);
    expect((await run()).sent).toEqual([]);
    await post(U.clientA, a, "stale");
    await t.admin.execute(sql`update comm_webhook_queue set created_at = now() - interval '2 hours'`);
    expect((await run()).sent).toEqual([]);
    expect(await rows(sql`select 1 from comm_webhook_queue`)).toEqual([]);
  });
});

describe("the request", () => {
  it("carries the message, signed with a timestamp the receiver can check", async () => {
    const { signingSecret, webhook } = await hook(U.staff);
    const a = await convOf(subA);
    const parent = await post(U.clientA, a, "question");
    await run();
    const id = await post(U.clientA, a, "reply in thread", parent);
    const { sent: [s], result } = await run();
    expect(result).toEqual({ deliveries: 1, ok: 1 });
    expect(s!.url).toBe(HOOK);
    expect(s!.init).toMatchObject({ method: "POST", redirect: "manual" });
    expect(s!.init.signal).toBeInstanceOf(AbortSignal);
    expect(s!.headers.get("content-type")).toBe("application/json");
    expect(s!.headers.get("x-asr-event")).toBe("team_chat.message.created");
    expect(s!.headers.get("x-asr-delivery")).toBe(s!.json.delivery_id);
    const [, ts, mac] = s!.headers.get("x-asr-signature")!.match(/^t=(\d+),v1=([0-9a-f]{64})$/)!;
    expect(mac).toBe(createHmac("sha256", signingSecret).update(`${ts}.${s!.raw}`).digest("hex"));
    expect(Math.abs(Number(ts) - Date.now() / 1000)).toBeLessThan(60);
    expect(s!.json).toMatchObject({
      event: "team_chat.message.created", agency_id: agency,
      conversation: { id: a, kind: "client", title: "Mudit", sub_account_id: subA, sub_account_name: "Mudit" },
      topic: { id: await topicOf(a), name: "General" },
      message: { id, body: "reply in thread", parent_id: parent, sender_user_id: U.clientA, is_client_sender: true, attachments: [], sender_name: expect.any(String), sender_role: expect.any(String) },
      app_url: `${ORIGIN}/agency/${agency}/chat?c=${subA}&topic=${await topicOf(a)}&thread=${parent}`,
    });
    expect(new Date(s!.json.message.created_at).toISOString()).toBe(s!.json.message.created_at);
    expect(new Date(s!.json.sent_at).toISOString()).toBe(s!.json.sent_at);
    expect(s!.json.path).toBeUndefined();
    expect(await as(U.staff, (tx) => getCommWebhook(tx, agency, webhook.id))).toMatchObject({ lastStatusCode: 200, lastError: null, lastDeliveredAt: expect.any(String) });
  });

  it("notes failures on the webhook and never throws; other webhooks still get theirs", async () => {
    const { webhook } = await hook(U.staff);
    const read = () => as(U.staff, (tx) => getCommWebhook(tx, agency, webhook.id));
    const a = await convOf(subA);
    await post(U.clientA, a, "one");
    expect((await run(() => new Response("no", { status: 500 }))).result).toEqual({ deliveries: 1, ok: 0 });
    expect(await read()).toMatchObject({ lastStatusCode: 500, lastError: "HTTP 500" });
    await post(U.clientA, a, "two");
    await run(() => Promise.reject(new TypeError("fetch failed")));
    expect(await read()).toMatchObject({ lastStatusCode: null, lastError: "Couldn't connect" });
    await post(U.clientA, a, "three");
    await run(() => Promise.reject(new DOMException("slow", "TimeoutError")));
    expect((await read()).lastError).toMatch(/No answer within 8 seconds/);
    await hook(U.staff2);
    await post(U.clientA, a, "four");
    let n = 0;
    expect((await run(() => (n++ ? new Response("ok") : Promise.reject(new Error("down"))))).result).toEqual({ deliveries: 2, ok: 1 });
    expect(await runCommWebhooks(() => Promise.reject(new Error("no database")))).toEqual({ deliveries: 0, ok: 0 });
  });

  it("checks the address again when it sends, and follows no redirects", async () => {
    let asked = 0;
    const spy = (async () => (asked++, new Response(null, { status: 302, headers: { location: "https://10.0.0.1/" } }))) as unknown as typeof fetch;
    expect(await deliverCommWebhook({ url: HOOK, secret: "s" }, "e", {}, { fetch: spy, lookup: async () => ["10.0.0.5"] })).toMatchObject({ ok: false, status: null, error: expect.stringContaining("isn't public") });
    expect(asked).toBe(0);
    expect(await deliverCommWebhook({ url: HOOK, secret: "s" }, "e", {}, { fetch: spy, lookup })).toMatchObject({ ok: false, status: 302, error: "HTTP 302" });
    expect(asked).toBe(1);
  });

  it("signs t.body, so a changed time or body doesn't match", () => {
    const sig = signCommWebhook("secret", 1700000000, '{"a":1}');
    expect(sig).toBe(`t=1700000000,v1=${createHmac("sha256", "secret").update('1700000000.{"a":1}').digest("hex")}`);
    expect(signCommWebhook("secret", 1700000001, '{"a":1}').split("v1=")[1]).not.toBe(sig.split("v1=")[1]);
    expect(signCommWebhook("secret", 1700000000, '{"a":2}').split("v1=")[1]).not.toBe(sig.split("v1=")[1]);
  });

  it("sends a signed test ping, even when it's off, and says what came back", async () => {
    const { webhook, signingSecret } = await hook(U.staff, { enabled: false });
    let seen: { headers: Headers; body: string } | undefined;
    const reply = (status: number) => (async (_u: string, init: RequestInit) => ((seen = { headers: new Headers(init.headers), body: String(init.body) }), new Response(null, { status }))) as unknown as typeof fetch;
    expect(await sendCommWebhookTest(service, agency, webhook, { fetch: reply(204), lookup, origin: ORIGIN })).toMatchObject({ ok: true, status: 204, error: null });
    expect(seen!.headers.get("x-asr-event")).toBe("team_chat.webhook.test");
    expect(JSON.parse(seen!.body)).toMatchObject({ event: "team_chat.webhook.test", agency_id: agency, webhook: { id: webhook.id, name: "Bot" } });
    const t0 = Number(seen!.headers.get("x-asr-signature")!.match(/t=(\d+)/)![1]);
    expect(seen!.headers.get("x-asr-signature")).toBe(signCommWebhook(signingSecret, t0, seen!.body));
    expect(await sendCommWebhookTest(service, agency, webhook, { fetch: reply(401), lookup })).toMatchObject({ ok: false, status: 401, error: "HTTP 401" });
    expect(await as(U.staff, (tx) => getCommWebhook(tx, agency, webhook.id))).toMatchObject({ lastStatusCode: 401, lastError: "HTTP 401" });
  });
});
