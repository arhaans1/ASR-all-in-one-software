import type Anthropic from "@anthropic-ai/sdk";
import { agencyAiKeys, aiBudgets, type UserTx } from "@asr/db";
import { and, eq, sql, type SQL } from "drizzle-orm";
import type OpenAI from "openai";
import { z } from "zod";
import { loadAnthropic, loadOpenAI } from "../lazy-modules";
import { decryptSecret, encryptSecret } from "../ai";
import { UserFacingError } from "../errors";
import { guarded } from "../permissions";
import { DEFAULT_ROUTING, GEN_PROVIDERS, JOB_TYPES, type GenProvider, type JobType } from "./catalog";

/**
 * AI generators, PR A (docs/AI-GENERATORS.md): agency provider keys, model routing per job type,
 * the price book, metered calls (budget check before, usage with real cost after) and spend.
 */

const ENV_KEY: Record<GenProvider, string> = { anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", xai: "XAI_API_KEY", openrouter: "OPENROUTER_API_KEY" };

// ── Keys ──────────────────────────────────────────────────────────────────────────────────
export const agencyKeyInput = z.object({ provider: z.enum(GEN_PROVIDERS), apiKey: z.string().trim().min(10, "Paste the full key").max(500) });
const agencyModel = z
  .string()
  .trim()
  .max(100, "That model name is too long")
  .regex(/^[\w.:/-]*$/, "Model names use letters, numbers, dots and dashes")
  .transform((m) => m || null);

/** Saves (or replaces) an agency key; `model` is what client accounts use it with (blank = the provider's default). */
export async function saveAgencyAiKey(tx: UserTx, agencyId: string, input: z.input<typeof agencyKeyInput> & { model?: string | null }) {
  const d = agencyKeyInput.parse(input);
  await guarded(() => tx.execute(sql`select app.save_agency_ai_key(${agencyId}::uuid, ${d.provider}, ${encryptSecret(d.apiKey)}, ${d.apiKey.slice(-4)})`));
  if (input.model !== undefined) await setAgencyAiModel(tx, agencyId, d.provider, input.model);
}
/** The model client accounts use an agency key with (null or blank = the provider's default). */
export async function setAgencyAiModel(tx: UserTx, agencyId: string, provider: GenProvider, model: string | null) {
  const m = agencyModel.parse(model ?? "");
  await guarded(() => tx.execute(sql`select app.set_agency_ai_model(${agencyId}::uuid, ${z.enum(GEN_PROVIDERS).parse(provider)}, ${m})`));
}
export async function removeAgencyAiKey(tx: UserTx, agencyId: string, provider: GenProvider) {
  const rows = await tx.delete(agencyAiKeys).where(and(eq(agencyAiKeys.agencyId, agencyId), eq(agencyAiKeys.provider, provider))).returning({ id: agencyAiKeys.id });
  if (!rows.length) throw new UserFacingError("You can't remove that key.");
}
export async function listAgencyAiKeys(tx: UserTx, agencyId: string) {
  return tx
    .select({ provider: agencyAiKeys.provider, keyHint: agencyAiKeys.keyHint, model: agencyAiKeys.model, updatedAt: agencyAiKeys.updatedAt })
    .from(agencyAiKeys)
    .where(eq(agencyAiKeys.agencyId, agencyId));
}

/**
 * What a client account's Settings → AI shows about its agency's AI, without the key details (docs/AI-CONNECTION.md):
 * "included" (the agency has a key and allows it here), "off" (the agency turned it off for this account) or "none".
 */
export type AgencyAiState = "included" | "off" | "none";
export async function agencyAiState(tx: UserTx, subAccountId: string): Promise<AgencyAiState> {
  const [row] = await guarded(() => tx.execute<{ s: AgencyAiState }>(sql`select app.agency_ai_state(${subAccountId}::uuid) as s`));
  return row?.s ?? "none";
}

/** Agency → AI settings: whether a client account may use the agency's AI keys (ai_settings.manage). */
export async function setSubAccountAgencyAi(tx: UserTx, subAccountId: string, on: boolean): Promise<void> {
  await guarded(() => tx.execute(sql`select app.set_sub_account_agency_ai(${subAccountId}::uuid, ${on})`));
}

/**
 * The key a generator uses in this client account: the account's own key for that provider (Settings → AI), else the
 * agency's key, else (for the agency named in
 * AI_ENV_FALLBACK_AGENCY_ID, i.e. ASR's own) the server's environment key. Null when neither exists.
 */
export async function resolveProviderKey(tx: UserTx, subAccountId: string, provider: GenProvider, env: Record<string, string | undefined> = process.env): Promise<string | null> {
  const [row] = await guarded(() => tx.execute<{ k: string | null }>(sql`select app.get_agency_ai_key(${subAccountId}::uuid, ${provider}) as k`));
  if (row?.k) return decryptSecret(row.k);
  const fallbackAgency = env.AI_ENV_FALLBACK_AGENCY_ID;
  if (!fallbackAgency) return null;
  const [s] = await tx.execute<{ agency_id: string }>(sql`select agency_id from public.sub_accounts where id = ${subAccountId}::uuid`);
  return s?.agency_id === fallbackAgency ? env[ENV_KEY[provider]]?.trim() || null : null;
}

// ── Routing ───────────────────────────────────────────────────────────────────────────────
export async function getRouting(tx: UserTx, agencyId: string): Promise<Record<JobType, { provider: GenProvider; model: string; custom: boolean }>> {
  return routingFrom(await tx.execute<{ job_type: JobType; provider: GenProvider; model: string }>(sql`select job_type, provider, model from public.agency_ai_routing where agency_id = ${agencyId}::uuid`));
}
/** The same routing found from a client account (its agency's), so a page can load it before it knows the agency. */
export async function getSubAccountRouting(tx: UserTx, subAccountId: string) {
  return routingFrom(
    await tx.execute<{ job_type: JobType; provider: GenProvider; model: string }>(sql`
      select r.job_type, r.provider, r.model from public.agency_ai_routing r
      join public.sub_accounts s on s.agency_id = r.agency_id where s.id = ${subAccountId}::uuid`),
  );
}
function routingFrom(rows: { job_type: JobType; provider: GenProvider; model: string }[]) {
  return Object.fromEntries(
    JOB_TYPES.map((j) => {
      const r = rows.find((x) => x.job_type === j);
      return [j, r ? { provider: r.provider, model: r.model, custom: true } : { ...DEFAULT_ROUTING[j], custom: false }];
    }),
  ) as Record<JobType, { provider: GenProvider; model: string; custom: boolean }>;
}
export const setRouting = (tx: UserTx, agencyId: string, jobType: JobType, provider: GenProvider, model: string) =>
  guarded(async () => void (await tx.execute(sql`select app.set_ai_routing(${agencyId}::uuid, ${z.enum(JOB_TYPES).parse(jobType)}, ${z.enum(GEN_PROVIDERS).parse(provider)}, ${z.string().trim().min(2, "Enter the model's name").max(100, "That model name is too long").parse(model)})`)));

// ── Price book ────────────────────────────────────────────────────────────────────────────
export type PriceRow = { id: string; agency_id: string | null; provider: string; model: string; version: number; input_per_mtok: string; output_per_mtok: string; cache_read_per_mtok: string; cache_write_per_mtok: string; per_image: Record<string, number>; batch_multiplier: string };

/** The price in force per model for this agency (its own latest version, else the platform's). */
export async function listPrices(tx: UserTx, agencyId: string) {
  return tx.execute<PriceRow & { overridden: boolean }>(sql`
    select distinct on (provider, model) *, (agency_id is not null) as overridden from public.ai_price_book
    where agency_id is null or agency_id = ${agencyId}::uuid
    order by provider, model, (agency_id is null), version desc`);
}
const perMtok = z.coerce.number().min(0, "Prices can't be below 0").max(10_000, "Prices can be at most $10,000 per million tokens");
export const priceInput = z.object({
  provider: z.enum(GEN_PROVIDERS),
  model: z.string().trim().min(2).max(100),
  inputPerMtok: perMtok,
  outputPerMtok: perMtok,
  cacheReadPerMtok: perMtok.default(0),
  cacheWritePerMtok: perMtok.default(0),
  perImage: z.record(z.string(), z.coerce.number().min(0, "Image prices can't be below 0").max(100, "Image prices can be at most $100")).default({}),
  batchMultiplier: z.coerce.number().min(0, "The batch multiplier is between 0 and 1").max(1, "The batch multiplier is between 0 and 1").default(1),
});
/** Adds a new price version for one model (agency override; old usage keeps the price it was charged at). */
export function setPrice(tx: UserTx, agencyId: string | null, input: z.input<typeof priceInput>) {
  const d = priceInput.parse(input);
  return guarded(async () =>
    (await tx.execute<{ id: string }>(sql`select app.set_ai_price(${agencyId}::uuid, ${d.provider}, ${d.model}, ${d.inputPerMtok}, ${d.outputPerMtok}, ${d.cacheReadPerMtok},
      ${d.cacheWritePerMtok}, ${JSON.stringify(d.perImage)}::jsonb, ${d.batchMultiplier}) as id`))[0]!.id,
  );
}

// ── Budgets ───────────────────────────────────────────────────────────────────────────────
export type BudgetStatus = { spend: number; cap: number | null; pct: number | null; warn: boolean; blocked: boolean };
export async function budgetStatus(tx: UserTx, subAccountId: string): Promise<BudgetStatus> {
  const [r] = await guarded(() => tx.execute<{ spend: string; cap: string | null; pct: string | null; warn: boolean; blocked: boolean }>(sql`select * from app.ai_budget_status(${subAccountId}::uuid)`));
  return { spend: Number(r!.spend), cap: r!.cap === null ? null : Number(r!.cap), pct: r!.pct === null ? null : Number(r!.pct), warn: r!.warn, blocked: r!.blocked };
}
export const setBudget = (tx: UserTx, subAccountId: string, capUsd: number | null) =>
  guarded(async () => void (await tx.execute(sql`select app.set_ai_budget(${subAccountId}::uuid, ${capUsd === null ? null : z.number({ message: "Enter the cap as a number of US dollars" }).min(0, "The cap can't be below $0").max(1_000_000, "The cap can be at most $1,000,000").parse(capUsd)}::numeric)`)));

/** Every client account's monthly cap in the agency (accounts without one are left out), by client account id. */
export async function listBudgets(tx: UserTx, agencyId: string) {
  const rows = await tx.select({ subAccountId: aiBudgets.subAccountId, cap: aiBudgets.monthlyCapUsd }).from(aiBudgets).where(eq(aiBudgets.agencyId, agencyId));
  return new Map(rows.filter((r) => r.cap !== null).map((r) => [r.subAccountId, Number(r.cap)]));
}

/** Before a job: throws a clear error once the month's cap is reached. */
export async function checkBudget(tx: UserTx, subAccountId: string) {
  try {
    await tx.transaction((sp) => sp.execute(sql`select app.ai_check_budget(${subAccountId}::uuid)`));
  } catch (error) {
    const cause = ((error as { cause?: { code?: string; message?: string } }).cause ?? error) as { code?: string; message?: string };
    if (cause.code === "53400" && cause.message) throw new UserFacingError(cause.message);
    if (cause.code === "42501") throw new UserFacingError("You don't have permission to do that.");
    throw error;
  }
}

export type Usage = { inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number; imageCount?: number; quality?: string; batch?: boolean };
export type UsageContext = { subAccountId: string; jobType: JobType; provider: GenProvider; model: string; jobId?: string | null; projectId?: string | null };
export type RecordedUsage = { cost: number; spend: number; cap: number | null; warnNow: boolean; priced: boolean };

/** After each AI call: logs it at the price in force; warnNow is true the first time this month spend passes 80%. */
export async function recordGenUsage(tx: UserTx, ctx: UsageContext, u: Usage): Promise<RecordedUsage> {
  const [r] = await guarded(() =>
    tx.execute<{ r: { cost: number; spend: number; cap: number | null; warn_now: boolean; priced: boolean } }>(sql`select app.record_ai_usage(${ctx.subAccountId}::uuid, ${ctx.jobId ?? null}::uuid,
      ${ctx.projectId ?? null}::uuid, ${ctx.jobType}, ${ctx.provider}, ${ctx.model}, ${u.inputTokens ?? 0}::int, ${u.outputTokens ?? 0}::int, ${u.cacheReadTokens ?? 0}::int,
      ${u.cacheWriteTokens ?? 0}::int, ${u.imageCount ?? 0}::int, ${u.quality ?? null}, ${u.batch ?? false}) as r`),
  );
  const v = r!.r;
  return { cost: Number(v.cost), spend: Number(v.spend), cap: v.cap === null ? null : Number(v.cap), warnNow: v.warn_now, priced: v.priced };
}

/** Owners to email when a budget passes 80%. */
export const budgetRecipients = (tx: UserTx, subAccountId: string) =>
  tx.execute<{ email: string; account_name: string }>(sql`select * from app.ai_budget_recipients(${subAccountId}::uuid)`);

/**
 * One metered AI call: budget check, the call, usage with its cost. onWarn runs once a month when
 * the account passes 80% of its cap (the app emails the owners and shows the banner).
 */
export async function metered<T extends { usage: Usage }>(tx: UserTx, ctx: UsageContext, call: () => Promise<T>, onWarn?: (r: RecordedUsage) => Promise<void>): Promise<T & { recorded: RecordedUsage }> {
  await checkBudget(tx, ctx.subAccountId);
  const out = await call();
  const recorded = await recordGenUsage(tx, ctx, out.usage);
  if (recorded.warnNow && onWarn) await onWarn(recorded).catch((e) => console.error("budget warning failed", e));
  return { ...out, recorded };
}

// ── Spend ─────────────────────────────────────────────────────────────────────────────────
/** Month-to-date spend (India time), for an agency (every client account) or one client account. */
type SpendScope = { agencyId: string; subAccountId?: string };

function spendWhere(scope: SpendScope, month?: string) {
  const m = month && /^\d{4}-\d{2}$/.test(month) ? month : null;
  return sql`e.agency_id = ${scope.agencyId}::uuid ${scope.subAccountId ? sql`and e.sub_account_id = ${scope.subAccountId}::uuid` : sql``}
    and e.created_at >= (${m ? sql`(${m} || '-01')::timestamp` : sql`date_trunc('month', now() at time zone 'Asia/Kolkata')`}) at time zone 'Asia/Kolkata'
    and e.created_at < ((${m ? sql`(${m} || '-01')::timestamp` : sql`date_trunc('month', now() at time zone 'Asia/Kolkata')`}) + interval '1 month') at time zone 'Asia/Kolkata'`;
}

/** Spend per client account (the total is their sum). */
async function spendBySubAccount(tx: UserTx, where: SQL) {
  const rows = await tx.execute<{ sub_account_id: string; name: string; cost: string; calls: number; cap: string | null }>(sql`
    select e.sub_account_id, s.name, sum(e.cost_usd) as cost, count(*)::int as calls, (select b.monthly_cap_usd from public.ai_budgets b where b.sub_account_id = e.sub_account_id) as cap
    from public.ai_usage_events e join public.sub_accounts s on s.id = e.sub_account_id where ${where} group by e.sub_account_id, s.name order by 3 desc`);
  return rows.map((r) => ({ ...r, cost: Number(r.cost), cap: r.cap === null ? null : Number(r.cap) }));
}

/** The same total as getSpend(...).total, in one query instead of six (the spend pages' "last month"). */
export async function getSpendTotal(tx: UserTx, scope: SpendScope, month?: string) {
  return (await spendBySubAccount(tx, spendWhere(scope, month))).reduce((a, r) => a + r.cost, 0);
}

export async function getSpend(tx: UserTx, scope: SpendScope, month?: string) {
  const where = spendWhere(scope, month);
  const subs = await spendBySubAccount(tx, where);
  const byUser = await tx.execute<{ user_id: string | null; name: string | null; cost: string; calls: number }>(sql`
    select e.user_id, coalesce(p.full_name, p.email) as name, sum(e.cost_usd) as cost, count(*)::int as calls
    from public.ai_usage_events e left join public.profiles p on p.id = e.user_id where ${where} group by e.user_id, p.full_name, p.email order by 3 desc`);
  const byProject = await tx.execute<{ project_id: string | null; name: string | null; sub_account_id: string; account: string; cost: string; calls: number }>(sql`
    select e.project_id, f.name, e.sub_account_id, s.name as account, sum(e.cost_usd) as cost, count(*)::int as calls
    from public.ai_usage_events e join public.sub_accounts s on s.id = e.sub_account_id left join public.funnels f on f.id = e.project_id
    where ${where} group by e.project_id, f.name, e.sub_account_id, s.name order by 5 desc`);
  const byDay = await tx.execute<{ day: string; cost: string }>(sql`
    select to_char(e.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD') as day, sum(e.cost_usd) as cost from public.ai_usage_events e where ${where} group by 1 order by 1`);
  const topJobs = await tx.execute<{ job_id: string; kind: string; status: string; sub_account_id: string; account: string; cost: string; calls: number; created_at: string }>(sql`
    select e.job_id, j.kind, j.status, e.sub_account_id, s.name as account, sum(e.cost_usd) as cost, count(*)::int as calls, min(j.created_at)::text as created_at
    from public.ai_usage_events e join public.ai_jobs j on j.id = e.job_id join public.sub_accounts s on s.id = e.sub_account_id
    where ${where} group by e.job_id, j.kind, j.status, e.sub_account_id, s.name order by 6 desc limit 25`);
  // unpriced: calls logged while the model had no price (cost 0): their spend isn't tracked (AI settings → Prices).
  const byModel = await tx.execute<{ provider: string; model: string; job_type: string; cost: string; calls: number; images: number; unpriced: number }>(sql`
    select e.provider, e.model, e.job_type, sum(e.cost_usd) as cost, count(*)::int as calls, sum(e.image_count)::int as images, count(*) filter (where e.price_id is null)::int as unpriced
    from public.ai_usage_events e where ${where} group by 1, 2, 3 order by 4 desc`);
  const num = <R extends { cost: string }>(rows: R[]) => rows.map((r) => ({ ...r, cost: Number(r.cost) }));
  return { total: subs.reduce((a, r) => a + r.cost, 0), bySubAccount: subs, byUser: num(byUser), byProject: num(byProject), byModel: num(byModel), byDay: num(byDay), topJobs: num(topJobs) };
}

/** Every call one job made, with its cost (the job page's breakdown). */
export async function jobUsage(tx: UserTx, jobId: string) {
  const rows = await tx.execute<{ job_type: string; provider: string; model: string; input_tokens: number; output_tokens: number; cache_read_tokens: number; images: number; quality: string | null; batch: number; cost: string; created_at: string }>(sql`
    select job_type, provider, model, input_tokens, output_tokens, cache_read_tokens, image_count as images, quality, batch, cost_usd as cost, created_at::text
    from public.ai_usage_events where job_id = ${jobId}::uuid order by created_at`);
  return rows.map((r) => ({ ...r, cost: Number(r.cost) }));
}

const csvCell = (v: unknown) => {
  const t = v === null || v === undefined ? "" : String(v);
  const safe = /^[=+\-@\t\r]/.test(t) ? `'${t}` : t; // no spreadsheet formulas
  return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};
/** The month's usage events as CSV (what people may see under row-level security). */
export async function spendCsv(tx: UserTx, scope: { agencyId: string; subAccountId?: string }, month: string) {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new UserFacingError("Pick a month.");
  const rows = await tx.execute<Record<string, unknown>>(sql`
    select to_char(e.created_at at time zone 'Asia/Kolkata', 'YYYY-MM-DD HH24:MI') as time_ist, s.name as account, f.name as project, coalesce(p.full_name, p.email) as person,
      j.kind as job, e.job_type, e.provider, e.model, e.input_tokens, e.output_tokens, e.cache_read_tokens, e.cache_write_tokens, e.image_count, e.quality,
      (e.batch = 1) as batch, e.cost_usd
    from public.ai_usage_events e join public.sub_accounts s on s.id = e.sub_account_id left join public.funnels f on f.id = e.project_id
      left join public.profiles p on p.id = e.user_id left join public.ai_jobs j on j.id = e.job_id
    where e.agency_id = ${scope.agencyId}::uuid ${scope.subAccountId ? sql`and e.sub_account_id = ${scope.subAccountId}::uuid` : sql``}
      and e.created_at >= ((${month} || '-01')::timestamp) at time zone 'Asia/Kolkata'
      and e.created_at < (((${month} || '-01')::timestamp) + interval '1 month') at time zone 'Asia/Kolkata'
    order by e.created_at`);
  const head = ["time_ist", "account", "project", "person", "job", "job_type", "provider", "model", "input_tokens", "output_tokens", "cache_read_tokens", "cache_write_tokens", "image_count", "quality", "batch", "cost_usd"];
  return [head.join(","), ...rows.map((r) => head.map((h) => csvCell(r[h])).join(","))].join("\n") + "\n";
}

// ── Calling models ────────────────────────────────────────────────────────────────────────
export type TextRequest = {
  provider: GenProvider;
  model: string;
  apiKey: string;
  /** Long, stable text (skill body, playbook, reference files): sent first and cached (Anthropic prompt caching). */
  cachedSystem?: string[];
  system?: string;
  prompt: string;
  /** Images to look at (vision QA), sent before the prompt. */
  images?: { b64: string; mime: string }[];
  maxTokens?: number;
};
export type TextResult = { text: string; usage: Usage };

/** One text call. Anthropic caches the skill prefix (cache hits bill at 0.05x of input on these models' price). */
export async function generateText(req: TextRequest, deps: { anthropic?: (key: string) => Anthropic; openai?: (key: string, baseURL?: string) => OpenAI } = {}): Promise<TextResult> {
  if (req.provider === "anthropic") {
    const client = deps.anthropic ? deps.anthropic(req.apiKey) : new (await loadAnthropic())({ apiKey: req.apiKey, timeout: 600_000, maxRetries: 1 });
    const cached = (req.cachedSystem ?? []).filter(Boolean);
    const system = [
      ...cached.map((text, i) => ({ type: "text" as const, text, ...(i === cached.length - 1 ? { cache_control: { type: "ephemeral" as const } } : {}) })),
      ...(req.system ? [{ type: "text" as const, text: req.system }] : []),
    ];
    const res = await client.messages.create({ model: req.model, max_tokens: req.maxTokens ?? 16000, system, messages: [{ role: "user", content: userContent(req) }] });
    if (res.stop_reason === "refusal") throw new UserFacingError("Claude declined this request.");
    const text = res.content.map((b) => (b.type === "text" ? b.text : "")).join("");
    return {
      text,
      usage: {
        inputTokens: res.usage.input_tokens,
        outputTokens: res.usage.output_tokens,
        cacheReadTokens: res.usage.cache_read_input_tokens ?? 0,
        cacheWriteTokens: res.usage.cache_creation_input_tokens ?? 0,
      },
    };
  }
  const baseURL = req.provider === "xai" ? "https://api.x.ai/v1" : req.provider === "openrouter" ? "https://openrouter.ai/api/v1" : undefined;
  const client = deps.openai ? deps.openai(req.apiKey, baseURL) : new (await loadOpenAI()).default({ apiKey: req.apiKey, baseURL, timeout: 600_000, maxRetries: 1 });
  const res = await client.chat.completions.create({
    model: req.model,
    max_completion_tokens: req.maxTokens ?? 16000,
    messages: [{ role: "system", content: [...(req.cachedSystem ?? []), req.system ?? ""].filter(Boolean).join("\n\n") }, {
        role: "user",
        content: req.images?.length ? [...req.images.map((i) => ({ type: "image_url" as const, image_url: { url: `data:${i.mime};base64,${i.b64}` } })), { type: "text" as const, text: req.prompt }] : req.prompt,
      },
    ],
  });
  const cachedTokens = (res.usage as { prompt_tokens_details?: { cached_tokens?: number } } | undefined)?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    text: res.choices[0]?.message?.content ?? "",
    usage: { inputTokens: (res.usage?.prompt_tokens ?? 0) - cachedTokens, outputTokens: res.usage?.completion_tokens ?? 0, cacheReadTokens: cachedTokens },
  };
}

function userContent(req: TextRequest): string | Anthropic.ContentBlockParam[] {
  if (!req.images?.length) return req.prompt;
  return [
    ...req.images.map((i) => ({ type: "image" as const, source: { type: "base64" as const, media_type: i.mime as "image/png", data: i.b64 } })),
    { type: "text" as const, text: req.prompt },
  ];
}

export type ImageRequest = {
  provider: "xai" | "openai";
  model: string;
  apiKey: string;
  prompt: string;
  /** OpenAI: WIDTHxHEIGHT. */
  size?: string;
  /** xAI: e.g. "16:9". */
  aspectRatio?: string;
  quality?: "low" | "medium" | "high";
  /** Reference images (logo, the accepted master, coach photos): uses the edit endpoint. */
  references?: { data: Buffer; mime: string }[];
};
export type ImageResult = { b64: string; usage: Usage };

/**
 * One image. OpenAI: images.generate, or images.edit with up to 16 reference images (high input
 * fidelity, so a coach's face and the logo stay true). xAI: the images endpoint with aspect_ratio;
 * with references, its edit endpoint (JSON with data URLs).
 */
export async function generateImage(req: ImageRequest, deps: { openai?: (key: string, baseURL?: string) => OpenAI; fetch?: typeof fetch } = {}): Promise<ImageResult> {
  const quality = req.quality ?? "medium";
  const refs = (req.references ?? []).slice(0, 16);
  let b64: string | undefined;
  if (req.provider === "xai" && refs.length) {
    const f = deps.fetch ?? fetch;
    const urls = refs.map((r) => ({ type: "image_url", url: `data:${r.mime};base64,${r.data.toString("base64")}` }));
    const res = await f("https://api.x.ai/v1/images/edits", {
      method: "POST",
      headers: { authorization: `Bearer ${req.apiKey}`, "content-type": "application/json" },
      body: JSON.stringify({ model: req.model, prompt: req.prompt, n: 1, response_format: "b64_json", ...(urls.length === 1 ? { image: urls[0] } : { images: urls }), ...(req.aspectRatio ? { aspect_ratio: req.aspectRatio } : {}) }),
      signal: AbortSignal.timeout(300_000),
    });
    if (!res.ok) throw new UserFacingError(`The image provider refused the request (${res.status}): ${(await res.text()).slice(0, 200)}`);
    b64 = ((await res.json()) as { data?: { b64_json?: string }[] }).data?.[0]?.b64_json;
  } else {
    const baseURL = req.provider === "xai" ? "https://api.x.ai/v1" : undefined;
    const { default: OpenAIClient, toFile } = await loadOpenAI();
    const client = deps.openai ? deps.openai(req.apiKey, baseURL) : new OpenAIClient({ apiKey: req.apiKey, baseURL, timeout: 300_000, maxRetries: 1 });
    const common = { model: req.model, prompt: req.prompt, n: 1 };
    const res =
      req.provider === "openai" && refs.length
        ? await client.images.edit({
            ...common,
            image: await Promise.all(refs.map((r, i) => toFile(r.data, `ref-${i}.${r.mime.split("/")[1] ?? "png"}`, { type: r.mime }))),
            input_fidelity: "high",
            quality,
            ...(req.size ? { size: req.size } : {}),
          } as OpenAI.Images.ImageEditParamsNonStreaming)
        : await client.images.generate({
            ...common,
            ...(req.provider === "openai" ? { quality, ...(req.size ? { size: req.size } : {}) } : { response_format: "b64_json", ...(req.aspectRatio ? { aspect_ratio: req.aspectRatio } : {}) }),
          } as OpenAI.Images.ImageGenerateParamsNonStreaming);
    b64 = (res as OpenAI.Images.ImagesResponse).data?.[0]?.b64_json;
  }
  if (!b64) throw new UserFacingError("The image provider returned no image. Try again.");
  return { b64, usage: { imageCount: 1, quality } };
}
