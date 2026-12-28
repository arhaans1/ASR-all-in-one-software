import { agencies, contacts, memberships, messages, roles, usageEvents, withAnon, withService, withUser, workflowEnrollments, workflowEvents, type UserTx } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { connectEmailChannel, connectWhatsAppChannel, createAgency, createContact, createSubAccount, createWhatsAppQrChannel, createWorkflow, runDueWorkflows, saveWorkflow, setWorkflowStatus, type TransportFactory } from "../src";
import { sendCustomWebhook, sendWebhook } from "../src/webhook-out";
import { inParallel, keyedLimit, limitTransactions, timedFetch, workflowConcurrency } from "../src/workflow-runner";

// Several runs at once (docs/ARCHITECTURE.md "Runner"): never the same step twice, never too many connections, and one
// slow address doesn't hold up the others.

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
let owner: string;
let scope: { agencyId: string; subAccountId: string; userId: string };
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
let open = 0;
let mostOpen = 0;
const run = async <T>(fn: (tx: UserTx) => Promise<T>) => {
  mostOpen = Math.max(mostOpen, ++open);
  try {
    return await withService(t.admin, fn);
  } finally {
    open -= 1;
  }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const never = () => new Promise<never>(() => {});
const lookup = async () => ["93.184.216.34"];

/** Counts how many calls are going on at once, each taking `ms`. */
function gauge(ms = 40) {
  const g = { now: 0, most: 0, total: 0, busy: async <T>(value: T) => {
    g.total += 1;
    g.most = Math.max(g.most, ++g.now);
    await sleep(ms);
    g.now -= 1;
    return value;
  } };
  return g;
}

let n = 0;
/** An active automation with these steps and `count` contacts in it; returns the contacts' ids in enrollment order. */
async function start(steps: Record<string, unknown>[], count: number) {
  const tag = `go-${++n}`;
  const id = await as((tx) => createWorkflow(tx, scope, tag));
  await as((tx) => saveWorkflow(tx, scope.subAccountId, id, { name: tag, trigger: { type: "tag_added", tag }, steps: steps as never }));
  await as((tx) => setWorkflowStatus(tx, scope.subAccountId, id, "active"));
  const people: string[] = [];
  for (let i = 0; i < count; i++) {
    const phone = `+9197${String(n * 1000 + i).padStart(8, "0")}`;
    const { id: contactId } = await as((tx) => createContact(tx, scope, { firstName: `P${i}`, email: `p${i}.${tag}@example.com`, phone, tags: [tag] }));
    people.push(contactId);
  }
  return { id, people };
}
const runsOf = (workflowId: string) => t.admin.select().from(workflowEnrollments).where(eq(workflowEnrollments.workflowId, workflowId));
const eventsOf = (workflowId: string) => t.admin.select().from(workflowEvents).where(eq(workflowEvents.workflowId, workflowId));

const slowMail = (g: ReturnType<typeof gauge>, sent: string[] = [], onSend = () => {}): TransportFactory => () => ({
  verify: async () => {},
  sendMail: async (m) => {
    onSend();
    sent.push(m.to);
    return g.busy({ messageId: `<${randomBytes(8).toString("hex")}@t>` });
  },
});

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  const agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  const subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, agencyId));
  scope = { agencyId, subAccountId, userId: owner };
  await as((tx) => connectEmailChannel(tx, scope, { address: "hi@smile.in", displayName: "Smile", host: "smtp.test", port: 465, user: "u", password: "p" }, slowMail(gauge(0))));
  const verify = (async () => Response.json({ display_phone_number: "+91 90000 11111" })) as unknown as typeof fetch;
  await as((tx) => connectWhatsAppChannel(tx, scope, { phoneNumberId: "1234567890", accessToken: "EAAG".padEnd(40, "x"), appSecret: "secret_secret_123" }, verify));
});

beforeEach(async () => {
  mostOpen = 0;
  // Nothing left over from the test before.
  await t.admin.update(workflowEnrollments).set({ status: "cancelled" }).where(eq(workflowEnrollments.status, "active"));
});

afterAll(async () => {
  await t?.cleanup();
});

const hook = (path: string) => ({ id: `h-${path}`, type: "webhook", url: `https://hooks.example.com/${path}`, secret: "" });

describe("several runs at once", () => {
  it("works on up to 8 runs at a time, every one exactly once, on few connections", async () => {
    const g = gauge();
    const wf = await start([hook("a"), { id: "t", type: "add_tag", tag: "done" }], 20);
    const seen: string[] = [];
    const fetchFake = (async (_: string, init: RequestInit) => {
      seen.push(JSON.parse(String(init.body)).contact.id);
      return g.busy(new Response("ok"));
    }) as unknown as typeof fetch;
    expect(await runDueWorkflows(run, { fetch: fetchFake, lookup })).toMatchObject({ claimed: 20, completed: 20, failed: 0, released: 0 });
    expect(g.most).toBe(8);
    expect(seen.sort()).toEqual([...wf.people].sort());
    expect(mostOpen).toBeLessThanOrEqual(2); // the pool's 3, less one for everything else on this server
    const rows = await runsOf(wf.id);
    expect(rows.every((r) => r.status === "completed")).toBe(true);
  });

  it("holds no database connection while a mail server answers, and at most 2 sends per mailbox", async () => {
    const g = gauge();
    const wf = await start([{ id: "m", type: "send_email", subject: "Hi", body: "Hello" }], 8);
    const openWhileSending: number[] = [];
    const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: async () => {
      const r = await g.busy({ messageId: `<${randomBytes(8).toString("hex")}@t>` });
      openWhileSending.push(open);
      return r;
    } });
    expect(await runDueWorkflows(run, { transport })).toMatchObject({ completed: 8 });
    expect(g).toMatchObject({ total: 8, most: 2 });
    expect((await t.admin.select().from(messages).where(eq(messages.channel, "email"))).filter((m) => m.status === "sent")).toHaveLength(8);
    expect((await eventsOf(wf.id)).filter((e) => e.kind === "send_failed")).toEqual([]);
    // On its own, so no other run is writing something down while the mail server takes its time.
    openWhileSending.length = 0;
    await start([{ id: "m", type: "send_email", subject: "Hi", body: "Hello" }], 1);
    await runDueWorkflows(run, { transport });
    expect(openWhileSending).toEqual([0]);
  });

  it("sends from a number linked by QR code one message at a time", async () => {
    Object.assign(process.env, { WHATSAPP_WORKER_URL: "http://worker.test", WHATSAPP_WORKER_SECRET: "s".repeat(32) });
    try {
      const qrId = await as((tx) => createWhatsAppQrChannel(tx, scope));
      await run((tx) => tx.execute(sql`select app.wa_qr_set_state(${qrId}::uuid, 'connected', '+919800000001', null)`));
      const g = gauge(15);
      await start([{ id: "q", type: "send_whatsapp", channel: "qr", body: "Hi" }], 5);
      const fetchFake = (async () => g.busy(Response.json({ id: `3EB0${g.total}` }))) as unknown as typeof fetch;
      expect(await runDueWorkflows(run, { fetch: fetchFake })).toMatchObject({ completed: 5 });
      expect(g).toMatchObject({ total: 5, most: 1 });
    } finally {
      delete process.env.WHATSAPP_WORKER_URL;
      delete process.env.WHATSAPP_WORKER_SECRET;
    }
  });

  it("one contact's runs go one after another, and new owners are still shared out evenly", async () => {
    const g = gauge();
    const a = await start([hook("one")], 1);
    const b = await start([hook("two")], 0);
    await t.admin.insert(workflowEnrollments).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, workflowId: b.id, contactId: a.people[0]! });
    await runDueWorkflows(run, { fetch: (async () => g.busy(new Response("ok"))) as unknown as typeof fetch, lookup });
    expect(g).toMatchObject({ total: 2, most: 1 });

    const team: string[] = [];
    const [member] = await t.admin.select().from(roles).where(eq(roles.key, "sub_member"));
    for (const name of ["x", "y", "z"]) {
      const id = await t.createUser(`${name}@example.com`);
      await t.admin.insert(memberships).values({ userId: id, agencyId: scope.agencyId, subAccountId: scope.subAccountId, roleId: member!.id, status: "active" });
      team.push(id);
    }
    const wf = await start([{ id: "o", type: "assign_owner", userIds: team, keepExisting: false }], 12);
    await runDueWorkflows(run);
    const owners = await t.admin.select({ o: contacts.ownerUserId }).from(contacts).where(inArray(contacts.id, wf.people));
    expect(team.map((id) => owners.filter((x) => x.o === id).length)).toEqual([4, 4, 4]);
  });

  it("the plan's monthly WhatsApp limit isn't passed by runs that count at the same moment", async () => {
    await t.admin.update(agencies).set({ plan: "starter" }).where(eq(agencies.id, scope.agencyId));
    try {
      const { planOf } = await import("../src");
      const limit = planOf("starter").whatsapp!;
      const used = async () => Number((await t.admin.execute<{ n: number }>(sql`select coalesce(sum(quantity), 0)::int as n from usage_events where agency_id = ${scope.agencyId} and meter = 'whatsapp'`))[0]!.n);
      const wf = await start([{ id: "w", type: "send_whatsapp", channel: "api", body: "Hi" }], 8);
      // The meter only goes up, so the tests before this one count too.
      await t.admin.insert(usageEvents).values({ agencyId: scope.agencyId, meter: "whatsapp", quantity: limit - 3 - (await used()) });
      const fetchFake = (async () => Response.json({ messages: [{ id: `wamid.${Math.random()}` }] })) as unknown as typeof fetch;
      expect(await runDueWorkflows(run, { fetch: fetchFake })).toMatchObject({ claimed: 8, completed: 3, failed: 5 });
      expect(await used()).toBe(limit);
      expect((await runsOf(wf.id)).filter((r) => r.status === "failed").map((r) => r.lastError)).toEqual(Array(5).fill("Monthly message limit reached on the current plan"));
    } finally {
      await t.admin.update(agencies).set({ plan: "unlimited" }).where(eq(agencies.id, scope.agencyId));
    }
  });
});

describe("a run is only ever one runner's", () => {
  it("overlapping ticks never send a step twice", async () => {
    const mails: string[] = [];
    const hooks: string[] = [];
    const chats: string[] = [];
    const wf = await start([{ id: "t", type: "add_tag", tag: "x" }, { id: "m", type: "send_email", subject: "Hi", body: "Hello" }, hook("b"), { id: "w", type: "send_whatsapp", channel: "api", body: "Hi" }], 12);
    const fetchFake = (async (url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      await sleep(15);
      if (url.includes("graph.facebook.com")) {
        chats.push(body.to);
        return Response.json({ messages: [{ id: `wamid.${chats.length}` }] });
      }
      hooks.push(body.contact.id);
      return new Response("ok");
    }) as unknown as typeof fetch;
    const deps = { fetch: fetchFake, lookup, transport: slowMail(gauge(15), mails) };
    // Ticks that start together and while others are in the middle of their runs, each with small batches.
    const ticks = Array.from({ length: 8 }, async (_, i) => {
      await sleep(i * 25);
      return runDueWorkflows(run, deps, 5);
    });
    const claimed = (await Promise.all(ticks)).reduce((sum, r) => sum + r.claimed, 0);
    expect(claimed).toBe(12);
    for (const sent of [mails, hooks, chats]) {
      expect(sent).toHaveLength(12);
      expect(new Set(sent).size).toBe(12);
    }
    expect((await runsOf(wf.id)).every((r) => r.status === "completed" && r.lastError === null)).toBe(true);
    // Each step was logged once per run.
    expect((await eventsOf(wf.id)).filter((e) => e.kind === "step")).toHaveLength(12 * 4);
  });

  it("stays locked between steps, even when something makes it due; free again when the batch is done", async () => {
    const wf = await start([{ id: "t", type: "add_tag", tag: "x" }, hook("c"), { id: "w", type: "wait", amount: 1, unit: "days" }], 1);
    let during: { claimed: number } | undefined;
    const fetchFake = (async () => {
      // As a reached goal does (app.exit_workflows).
      await t.admin.execute(sql`update workflow_enrollments set next_run_at = now() - interval '1 minute' where workflow_id = ${wf.id}`);
      during = await runDueWorkflows(run, { lookup });
      return new Response("ok");
    }) as unknown as typeof fetch;
    expect(await runDueWorkflows(run, { fetch: fetchFake, lookup })).toMatchObject({ claimed: 1, waiting: 1 });
    expect(during).toMatchObject({ claimed: 0 });
    const [after] = await runsOf(wf.id);
    expect(after).toMatchObject({ status: "active", currentStep: 3, lockedUntil: null });
    expect(after!.nextRunAt.getTime()).toBeGreaterThan(Date.now() + 23 * 3_600_000);
  });

  it("a finished run isn't left locked: started again, it runs at once", async () => {
    const wf = await start([{ id: "t", type: "add_tag", tag: "x" }], 1);
    expect(await runDueWorkflows(run)).toMatchObject({ completed: 1 });
    expect((await runsOf(wf.id))[0]).toMatchObject({ status: "completed", lockedUntil: null });
    await t.admin.update(workflowEnrollments).set({ status: "active", currentStep: 0, nextRunAt: new Date() }).where(eq(workflowEnrollments.workflowId, wf.id));
    expect(await runDueWorkflows(run)).toMatchObject({ claimed: 1, completed: 1 });
  });

  it("a run whose runner died is taken again only once its lock runs out", async () => {
    const wf = await start([{ id: "t", type: "add_tag", tag: "x" }], 1);
    expect(await run((tx) => tx.execute(sql`select id from app.claim_workflow_runs(10)`))).toHaveLength(1);
    await t.admin.update(workflowEnrollments).set({ nextRunAt: new Date(0) }).where(eq(workflowEnrollments.workflowId, wf.id));
    expect(await runDueWorkflows(run)).toMatchObject({ claimed: 0 });
    await t.admin.update(workflowEnrollments).set({ lockedUntil: new Date(Date.now() - 1000) }).where(eq(workflowEnrollments.workflowId, wf.id));
    expect(await runDueWorkflows(run)).toMatchObject({ claimed: 1, completed: 1 });
  });

  it("a run whose progress couldn't be written down isn't tried again at once", async () => {
    await start([hook("d")], 1);
    let sent = 0;
    let down = false;
    const flaky = async <T>(fn: (tx: UserTx) => Promise<T>) => {
      if (down) throw new Error("the database is out of reach");
      return run(fn);
    };
    const fetchFake = (async () => ((sent += 1), (down = true), new Response("ok"))) as unknown as typeof fetch;
    expect(await runDueWorkflows(flaky, { fetch: fetchFake, lookup })).toMatchObject({ claimed: 1, failed: 1 });
    down = false;
    expect(await runDueWorkflows(flaky, { fetch: fetchFake, lookup })).toMatchObject({ claimed: 0 });
    expect(sent).toBe(1);
  });

  it("only the server may claim and release", async () => {
    for (const q of [sql`select * from app.claim_workflow_runs(1)`, sql`select app.release_workflow_runs('{}', '{}')`]) {
      const code = (e: { cause?: { code?: string } }) => e.cause?.code;
      expect(await as((tx) => tx.execute(q)).catch(code)).toBe("42501");
      expect(await withAnon(t.admin, (tx) => tx.execute(q)).catch(code)).toBe("42501");
    }
  });
});

describe("time limits", () => {
  it("an address that never answers fails its own step and holds nobody else up", async () => {
    const wf = await start([{ id: "h", type: "custom_webhook", method: "POST", url: "https://{{contact.first_name}}.example.com/x", headers: [], body: "{}", contentType: "json", saveTo: [] }, { id: "t", type: "add_tag", tag: "after" }], 10);
    const finished: number[] = [];
    const began = Date.now();
    const fetchFake = (async (url: string) => {
      if (url.includes("P0.") || url.includes("p0.")) return never(); // ignores its signal too
      finished.push(Date.now() - began);
      return Response.json({ ok: true });
    }) as unknown as typeof fetch;
    const r = await runDueWorkflows(run, { fetch: fetchFake, lookup, timeouts: { webhook: 1500 } });
    const took = Date.now() - began;
    expect(r).toMatchObject({ claimed: 10, completed: 10, failed: 0 }); // the slow run goes on after its failed step, as before
    expect(took).toBeLessThan(4000);
    expect(finished).toHaveLength(9);
    expect(Math.max(...finished)).toBeLessThan(1500); // the others didn't wait for it
    const failed = (await eventsOf(wf.id)).filter((e) => e.kind === "send_failed");
    expect(failed).toHaveLength(1);
    expect(failed[0]!.detail).toContain("No answer within 2 seconds");
  });

  it("webhooks: the limit covers the address lookup and a slow body", async () => {
    const ok = (async () => new Response("ok")) as unknown as typeof fetch;
    const stuck = (() => never()) as unknown as typeof fetch;
    const req = { method: "POST" as const, url: "https://a.example.com/", headers: [], body: "{}", contentType: "json" as const };
    const late = { ok: false, error: "No answer within 1 seconds" };
    expect(await sendWebhook(req.url, {}, "", { fetch: ok, lookup: never, timeoutMs: 600 })).toEqual(late);
    expect(await sendWebhook(req.url, {}, "", { fetch: stuck, lookup, timeoutMs: 600 })).toEqual(late);
    expect(await sendCustomWebhook(req, { fetch: ok, lookup: never, timeoutMs: 600 })).toMatchObject(late);
    expect(await sendCustomWebhook(req, { fetch: stuck, lookup, timeoutMs: 600 })).toMatchObject(late);
  });

  it("WhatsApp, the mail server and AI that never answer are recorded as before", async () => {
    const wf = await start([{ id: "w", type: "send_whatsapp", channel: "api", body: "Hi" }, { id: "m", type: "send_email", subject: "Hi", body: "Hello" }], 1);
    const transport: TransportFactory = () => ({ verify: async () => {}, sendMail: never });
    expect(await runDueWorkflows(run, { fetch: never as unknown as typeof fetch, transport, timeouts: { send: 150 } })).toMatchObject({ completed: 1 });
    expect((await eventsOf(wf.id)).filter((e) => e.kind === "send_failed")).toHaveLength(2);
    const failed = await t.admin.select().from(messages).where(and(eq(messages.status, "failed"), sql`conversation_id in (select id from conversations where contact_id = ${wf.people[0]!})`));
    expect(failed.map((m) => m.error).sort()).toEqual(["Couldn't reach the mail server. Try again in a minute.", expect.stringContaining("No answer within")]);
  });

  it("no step starts after the deadline: runs not begun are given back, one in the middle goes on later", async () => {
    const wf = await start([hook("e"), hook("f")], 3);
    const calls: string[] = [];
    const slow = (async (url: string) => (calls.push(url), await sleep(400), new Response("ok"))) as unknown as typeof fetch;
    const deadline = Date.now() + 300;
    expect(await runDueWorkflows(run, { fetch: slow, lookup }, 50, { concurrency: 1, deadline })).toMatchObject({ claimed: 3, waiting: 1, released: 2 });
    expect(calls).toHaveLength(1);
    const rows = await runsOf(wf.id);
    expect(rows.map((r) => r.currentStep).sort()).toEqual([0, 0, 1]);
    expect(rows.every((r) => r.status === "active" && r.lockedUntil === null)).toBe(true);
    expect((await eventsOf(wf.id)).filter((e) => e.kind === "paused")).toHaveLength(1); // nothing logged for those not begun
    await sleep(Math.max(0, deadline + 1100 - Date.now()));
    expect(await runDueWorkflows(run, { fetch: slow, lookup })).toMatchObject({ claimed: 3, completed: 3 });
    expect(calls).toHaveLength(6); // every step once in all
  });
});

describe("the parts", () => {
  it("WORKFLOW_CONCURRENCY takes 1 to 10, else 8", () => {
    expect([undefined, "", "0", "11", "x", "1", "5", "10"].map((v) => workflowConcurrency(v))).toEqual([8, 8, 8, 8, 8, 1, 5, 10]);
  });

  it("limits and groups keep their order and hand places on, also after an error", async () => {
    const order: string[] = [];
    await inParallel([["a1", "a2"], ["b1"], ["c1"]], 2, async (x) => {
      await sleep(x === "b1" ? 5 : 20);
      order.push(x);
    });
    expect(order).toEqual(["b1", "a1", "c1", "a2"].sort((x, y) => order.indexOf(x) - order.indexOf(y)));
    expect(order.indexOf("a1")).toBeLessThan(order.indexOf("a2"));

    const gate = keyedLimit();
    const first = await gate.acquire("k", 1);
    const second = gate.acquire("k", 1).then((r) => (order.push("second"), r));
    await gate.acquire("other", 1);
    first();
    first(); // twice does nothing
    (await second)();
    (await gate.acquire("k", 1))();

    let most = 0;
    let now = 0;
    const limited = limitTransactions(async (fn) => {
      most = Math.max(most, ++now);
      await sleep(5);
      now -= 1;
      return fn({} as UserTx);
    }, 2);
    const results = await Promise.allSettled(Array.from({ length: 7 }, (_, i) => limited(async () => (i === 2 ? Promise.reject(new Error("no")) : i))));
    expect(most).toBe(2);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled", "rejected", "fulfilled", "fulfilled", "fulfilled", "fulfilled"]);
  });

  it("a host that didn't answer in time isn't asked again in the same step", async () => {
    const asked: string[] = [];
    const f = timedFetch((async (url: string) => (asked.push(url), url.includes("slow") ? never() : new Response("ok"))) as unknown as typeof fetch, 60);
    await expect(f("https://slow.test/1")).rejects.toMatchObject({ name: "TimeoutError" });
    await expect(f("https://slow.test/2")).rejects.toMatchObject({ name: "TimeoutError" });
    expect((await f("https://fine.test/")).status).toBe(200);
    expect(asked).toEqual(["https://slow.test/1", "https://fine.test/"]);
  });
});
