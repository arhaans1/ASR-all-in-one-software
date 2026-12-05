import { agencyAiKeys, agencyMembers, platformAdmins, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  budgetStatus,
  checkBudget,
  createAgency,
  createSubAccount,
  generateText,
  getRouting,
  getSpend,
  listAgencyAiKeys,
  listBudgets,
  listPrices,
  metered,
  recordGenUsage,
  removeAgencyAiKey,
  resolveProviderKey,
  saveAgencyAiKey,
  setAgencySuperadminKey,
  setBudget,
  setPrice,
  setRouting,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
const u: Record<"owner" | "staff" | "clientAdmin" | "platform", string> = {} as never;
let agencyId: string;
let subA: string;
let subB: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);
const ctx = (sub: string, over: Partial<Parameters<typeof recordGenUsage>[1]> = {}) => ({ subAccountId: sub, jobType: "copy" as const, provider: "anthropic" as const, model: "claude-sonnet-5-5", ...over });

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "clientAdmin", "platform"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.execute(sql`update agencies set plan = 'unlimited' where id = ${agencyId}`);
  subA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  subB = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subA, userId: u.clientAdmin, role: "admin" });
  await t.admin.insert(platformAdmins).values({ userId: u.platform, role: "owner" });
  // Generating is a super-admin-only key: the platform owner switches it on for the agency.
  await as(u.platform, (tx) => setAgencySuperadminKey(tx, agencyId, "project_studio.generate", true));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("keys and routing", () => {
  it("agency owners and admins save keys (encrypted, never readable); client admins can't", async () => {
    await as(u.owner, (tx) => saveAgencyAiKey(tx, agencyId, { provider: "anthropic", apiKey: "sk-ant-test-1234567890" }));
    expect(await as(u.staff, (tx) => listAgencyAiKeys(tx, agencyId))).toMatchObject([{ provider: "anthropic", keyHint: "7890" }]);
    expect(await errorOf(as(u.clientAdmin, (tx) => saveAgencyAiKey(tx, agencyId, { provider: "xai", apiKey: "xai-abcdefghijkl" })))).toMatch(/permission/);
    expect(await errorOf(as(u.owner, (tx) => tx.select().from(agencyAiKeys)))).toMatch(/permission denied/);
    const [raw] = await t.admin.select().from(agencyAiKeys);
    expect(raw!.encryptedKey).toMatch(/^v1\./);
    expect(raw!.encryptedKey).not.toContain("sk-ant-test");
    // Client accounts use the agency's key (for someone who may generate there).
    expect(await as(u.owner, (tx) => resolveProviderKey(tx, subA, "anthropic", {}))).toBe("sk-ant-test-1234567890");
    expect(await errorOf(as(u.clientAdmin, (tx) => resolveProviderKey(tx, subA, "anthropic", {})))).toMatch(/permission/);
    // Env fallback only for the agency named in AI_ENV_FALLBACK_AGENCY_ID.
    expect(await as(u.owner, (tx) => resolveProviderKey(tx, subA, "xai", { XAI_API_KEY: "env-xai" }))).toBeNull();
    expect(await as(u.owner, (tx) => resolveProviderKey(tx, subA, "xai", { XAI_API_KEY: "env-xai", AI_ENV_FALLBACK_AGENCY_ID: agencyId }))).toBe("env-xai");
    await expect(as(u.clientAdmin, (tx) => removeAgencyAiKey(tx, agencyId, "anthropic"))).rejects.toThrow(/can't remove/);
  });

  it("routing defaults to Sonnet for copy, Opus for pages, Grok Imagine for images; owners change it", async () => {
    const r = await as(u.staff, (tx) => getRouting(tx, agencyId));
    expect(r).toMatchObject({ copy: { model: "claude-sonnet-5-5", custom: false }, page_build: { model: "claude-opus-5-5" }, image: { provider: "openai", model: "gpt-image-2.6", custom: false } });
    await as(u.owner, (tx) => setRouting(tx, agencyId, "image", "openai", "gpt-image-2.6"));
    expect((await as(u.owner, (tx) => getRouting(tx, agencyId))).image).toEqual({ provider: "openai", model: "gpt-image-2.6", custom: true });
    expect(await errorOf(as(u.clientAdmin, (tx) => setRouting(tx, agencyId, "copy", "openai", "gpt-5")))).toMatch(/permission/);
  });
});

describe("costs", () => {
  it("are computed from the price book: tokens, cache reads/writes, images by quality, batch discount", async () => {
    const rec = (over: Parameters<typeof recordGenUsage>[2], c = {}) => as(u.owner, (tx) => recordGenUsage(tx, ctx(subB, c), over));
    expect((await rec({ inputTokens: 1_000_000, outputTokens: 1_000_000 })).cost).toBeCloseTo(12, 6); // Sonnet $2 + $10
    expect((await rec({ cacheReadTokens: 1_000_000 })).cost).toBeCloseTo(0.1, 6); // cache hit 0.05x
    expect((await rec({ cacheWriteTokens: 1_000_000 })).cost).toBeCloseTo(2.5, 6);
    expect((await rec({ inputTokens: 500_000, outputTokens: 100_000 }, { jobType: "page_build", model: "claude-opus-5-5" })).cost).toBeCloseTo(4, 6); // $2 + $2
    expect((await rec({ imageCount: 3, quality: "high" }, { jobType: "image", provider: "xai", model: "grok-imagine-image-2.0" })).cost).toBeCloseTo(0.24, 6);
    expect((await rec({ imageCount: 2, quality: "medium" }, { jobType: "image", provider: "openai", model: "gpt-image-2.6" })).cost).toBeCloseTo(0.06, 6);
    expect((await rec({ imageCount: 2, quality: "medium", batch: true }, { jobType: "image", provider: "openai", model: "gpt-image-2.6" })).cost).toBeCloseTo(0.03, 6); // Batch half price
    const unknown = await rec({ inputTokens: 1000 }, { model: "mystery-model" });
    expect(unknown).toMatchObject({ cost: 0, priced: false });
  });

  it("an agency price change adds a version for that agency only; past usage keeps its price", async () => {
    expect(await errorOf(as(u.clientAdmin, (tx) => setPrice(tx, agencyId, { provider: "anthropic", model: "claude-sonnet-5-5", inputPerMtok: 1, outputPerMtok: 1 })))).toMatch(/permission/);
    expect(await errorOf(as(u.owner, (tx) => setPrice(tx, null, { provider: "anthropic", model: "claude-sonnet-5-5", inputPerMtok: 1, outputPerMtok: 1 })))).toMatch(/platform owner/);
    await as(u.owner, (tx) => setPrice(tx, agencyId, { provider: "anthropic", model: "claude-sonnet-5-5", inputPerMtok: 3, outputPerMtok: 15 }));
    const sonnet = (await as(u.owner, (tx) => listPrices(tx, agencyId))).find((p) => p.model === "claude-sonnet-5-5");
    expect(sonnet).toMatchObject({ overridden: true, version: 1 });
    expect(Number(sonnet!.input_per_mtok)).toBe(3);
    expect((await as(u.owner, (tx) => recordGenUsage(tx, ctx(subB), { inputTokens: 1_000_000 }))).cost).toBeCloseTo(3, 6);
    // The first Sonnet call (1M in + 1M out) stays at the old price.
    const [first] = await t.admin.execute<{ cost: string }>(sql`select cost_usd as cost from ai_usage_events where input_tokens = 1000000 and output_tokens = 1000000`);
    expect(Number(first!.cost)).toBe(12);
  });
});

describe("budgets", () => {
  it("warn once at 80%, stop new jobs at 100% with a clear error, and only owners set caps", async () => {
    expect(await errorOf(as(u.clientAdmin, (tx) => setBudget(tx, subA, 100)))).toMatch(/permission/);
    await as(u.owner, (tx) => setBudget(tx, subA, 1));
    const first = await as(u.owner, (tx) => recordGenUsage(tx, ctx(subA), { inputTokens: 270_000 })); // $0.81 (this agency pays $3/MTok after the override above)
    expect(first).toMatchObject({ warnNow: true, cap: 1 });
    expect((await as(u.owner, (tx) => recordGenUsage(tx, ctx(subA), { inputTokens: 10_000 }))).warnNow).toBe(false); // once a month
    expect(await as(u.clientAdmin, (tx) => budgetStatus(tx, subA))).toMatchObject({ warn: true, blocked: false });
    await as(u.owner, (tx) => checkBudget(tx, subA));
    await as(u.owner, (tx) => recordGenUsage(tx, ctx(subA), { inputTokens: 100_000 }));
    expect(await as(u.owner, (tx) => budgetStatus(tx, subA))).toMatchObject({ blocked: true });
    expect(await errorOf(as(u.owner, (tx) => checkBudget(tx, subA)))).toMatch(/used its AI budget for the month/);
    // metered() refuses before calling the provider.
    let called = false;
    expect(await errorOf(as(u.owner, (tx) => metered(tx, ctx(subA), async () => ((called = true), { usage: {} }))))).toMatch(/AI budget/);
    expect(called).toBe(false);
    // Raising the cap lets jobs run again; no cap means unlimited.
    await as(u.owner, (tx) => setBudget(tx, subA, null));
    expect(await as(u.owner, (tx) => budgetStatus(tx, subA))).toMatchObject({ cap: null, blocked: false });
  });

  it("caps are listed for the settings page even for an account with no AI use this month, with clear errors for bad caps", async () => {
    const subC = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Quiet Studio" }));
    await as(u.owner, (tx) => setBudget(tx, subC, 25));
    expect((await as(u.owner, (tx) => getSpend(tx, { agencyId }))).bySubAccount.find((r) => r.sub_account_id === subC)).toBeUndefined();
    expect((await as(u.owner, (tx) => listBudgets(tx, agencyId))).get(subC)).toBe(25);
    // What the person sees: the first issue's message (runDataAction).
    const issue = (p: Promise<unknown>) => p.then(() => null, (e: { issues?: { message: string }[] }) => e.issues?.[0]?.message);
    expect(await issue(as(u.owner, (tx) => setBudget(tx, subC, -5)))).toBe("The cap can't be below $0");
    expect(await issue(as(u.owner, (tx) => setRouting(tx, agencyId, "copy", "anthropic", " ")))).toBe("Enter the model's name");
    await as(u.owner, (tx) => setBudget(tx, subC, null));
    expect((await as(u.owner, (tx) => listBudgets(tx, agencyId))).has(subC)).toBe(false);
  });

  it("only people who may generate can log usage; spend adds up per account, user and model", async () => {
    expect(await errorOf(as(u.clientAdmin, (tx) => recordGenUsage(tx, ctx(subA), { inputTokens: 1 })))).toMatch(/permission/);
    const spend = await as(u.owner, (tx) => getSpend(tx, { agencyId }));
    expect(spend.bySubAccount.map((s) => s.name).sort()).toEqual(["Fit Gym", "Smile Dental"]);
    expect(spend.total).toBeCloseTo(spend.bySubAccount.reduce((a, s) => a + s.cost, 0), 6);
    expect(spend.byUser[0]).toMatchObject({ name: "owner" });
    expect(spend.byModel.find((m) => m.model === "grok-imagine-image-2.0")).toMatchObject({ images: 3 });
    // A client admin sees their own account's spend only.
    const mine = await as(u.clientAdmin, (tx) => getSpend(tx, { agencyId }));
    expect(mine.bySubAccount.map((s) => s.name)).toEqual(["Smile Dental"]);
  });
});

describe("calling models", () => {
  it("Anthropic calls put the skill text in a cached prefix and report cache tokens", async () => {
    let sent: { system?: unknown } = {};
    const fake = { messages: { create: async (body: { system?: unknown }) => ((sent = body), { stop_reason: "end_turn", content: [{ type: "text", text: "Hello" }], usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 900, cache_creation_input_tokens: 0 } }) } };
    const r = await generateText({ provider: "anthropic", model: "claude-sonnet-5-5", apiKey: "k", cachedSystem: ["SKILL BODY", "PLAYBOOK"], system: "Job specifics", prompt: "Write" }, { anthropic: () => fake as never });
    expect(r).toEqual({ text: "Hello", usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 900, cacheWriteTokens: 0 } });
    expect(sent.system).toEqual([{ type: "text", text: "SKILL BODY" }, { type: "text", text: "PLAYBOOK", cache_control: { type: "ephemeral" } }, { type: "text", text: "Job specifics" }]);
  });
});
