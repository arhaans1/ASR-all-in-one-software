/**
 * Server only. Live campaigns, ad sets and ads (docs/META_ADS.md "Managing live campaigns"): reads and changes any object
 * in a linked ad account, whether it was made with the launcher or in Ads Manager. Every id is read from Meta first and
 * must belong to an ad account linked to the client account (one agency token sees many clients' ad accounts, so Meta
 * alone wouldn't stop a mix-up). Changes need meta_ads.launch, checked in the database. New ad sets and ads are always
 * PAUSED. Amounts are in the ad account's currency. Tokens are never logged or returned.
 */
import { metaAdLaunches } from "@asr/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import { z } from "zod";
import { UserFacingError } from "./errors";
import { AdsError, type MetaClient } from "./meta-ads";
import { listMetaAdAccounts, metaAccountClient, requireMetaAdAccount, type MetaAdAccount } from "./meta-ad-accounts";
import {
  launchBuilderData,
  launchErrorMessage,
  metaVideoThumbnail,
  resolveLaunchMedia,
  uploadMetaImage,
  waitForMetaVideo,
  type LaunchDeps,
  type LaunchRun,
} from "./meta-ads-launch";
import {
  adParams,
  adsetParams,
  creativeParams,
  EU_COUNTRIES,
  fromMinorUnits,
  launchProblems,
  LAUNCH_OBJECTIVES,
  metaLaunchInput,
  OBJECTIVE_GOALS,
  PIXEL_GOALS,
  PLACEMENT_PLATFORMS,
  placementProblems,
  targetingSpec,
  toMinorUnits,
  type LaunchMedia,
  type LaunchObjective,
  type MetaLaunch,
  type PlacementInput,
} from "./meta-ads-launch-spec";

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type MetaObjectKind = "campaign" | "adset" | "ad";
const KIND: Record<MetaObjectKind, string> = { campaign: "campaign", adset: "ad set", ad: "ad" };

// ── Inputs ───────────────────────────────────────────────────────────────────────────────────────────────────────

export const metaObjectId = z.string().regex(/^\d{1,30}$/, "Not a Meta id");
export const metaRunStatus = z.enum(["ACTIVE", "PAUSED"]);
const amount = z.number().positive("Enter an amount above 0").max(1_000_000_000);
const nameInput = z.string().trim().min(1, "Enter a name").max(400);

const CAMPAIGN_STATUSES = ["ACTIVE", "PAUSED", "ARCHIVED", "DELETED", "IN_PROCESS", "WITH_ISSUES"] as const;
const ADSET_STATUSES = [...CAMPAIGN_STATUSES, "CAMPAIGN_PAUSED"] as const;
const AD_STATUSES = [...ADSET_STATUSES, "ADSET_PAUSED", "PENDING_REVIEW", "DISAPPROVED", "PREAPPROVED", "PENDING_BILLING_INFO"] as const;
/** The effective_status values each list can be narrowed to. */
export const LIVE_STATUSES = { campaign: CAMPAIGN_STATUSES, adset: ADSET_STATUSES, ad: AD_STATUSES } as const;

export const metaCampaignUpdateInput = z.object({
  name: nameInput.optional(),
  dailyBudget: amount.optional(),
  lifetimeBudget: amount.optional(),
  /** The most the campaign may ever spend; null takes the cap away. */
  spendCap: amount.nullable().optional(),
  status: metaRunStatus.optional(),
});
export type MetaCampaignUpdate = z.infer<typeof metaCampaignUpdateInput>;

const adsetShape = metaLaunchInput.shape.adset.shape;
/** The launcher's audience and placements, every part optional: only what's passed changes. */
export const metaTargetingUpdateInput = z.object({
  locations: adsetShape.locations.optional(),
  ageMin: adsetShape.ageMin.unwrap().optional(),
  ageMax: adsetShape.ageMax.unwrap().optional(),
  gender: adsetShape.gender.unwrap().optional(),
  interests: adsetShape.interests.unwrap().optional(),
  advantageAudience: adsetShape.advantageAudience.unwrap().optional(),
  placements: adsetShape.placements.optional(),
});
export type MetaTargetingUpdate = z.infer<typeof metaTargetingUpdateInput>;

export const metaAdsetUpdateInput = z.object({
  name: nameInput.optional(),
  dailyBudget: amount.optional(),
  lifetimeBudget: amount.optional(),
  bidAmount: amount.optional(),
  /** null: no end date. */
  endTime: z.string().datetime({ offset: true }).nullable().optional(),
  status: metaRunStatus.optional(),
  optimizationGoal: adsetShape.optimizationGoal.optional(),
  targeting: metaTargetingUpdateInput.optional(),
  dsaPayor: z.string().trim().min(1).max(100).optional(),
  dsaBeneficiary: z.string().trim().min(1).max(100).optional(),
});
export type MetaAdsetUpdate = z.infer<typeof metaAdsetUpdateInput>;

export const metaAdsetBudgetInput = metaLaunchInput.shape.budget.omit({ level: true });
export const metaAdsetCreateInput = z.object({
  adset: metaLaunchInput.shape.adset,
  budget: metaAdsetBudgetInput.optional(),
  bidAmount: amount.optional(),
  identity: metaLaunchInput.shape.identity.optional(),
});
export const metaAdCreateInput = z.object({ ad: metaLaunchInput.shape.ad, identity: metaLaunchInput.shape.identity.optional() });

function parsed<S extends z.ZodType>(schema: S, input: unknown): z.output<S> {
  const r = schema.safeParse(input);
  if (!r.success) throw new UserFacingError(r.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join(" · "));
  return r.data;
}

// ── Errors ───────────────────────────────────────────────────────────────────────────────────────────────────────

/** What to say when Meta refuses a change: how to fix a missing ads_management permission, else Meta's own words. */
export function liveErrorMessage(error: unknown, action: string, source: string): string {
  if (!(error instanceof AdsError)) return launchErrorMessage("done", error, action).message;
  const d = error.detail;
  const said = d?.userMessage ?? d?.message;
  const where = source === "agency" ? "your agency's Meta Ads page → Connection" : "Meta Ads → Settings → Meta connection";
  if (error.code === "token") return `Meta rejected the access token. Reconnect Meta in ASR CRM (${where}), then try again.`;
  if (error.code === "no_access" || d?.code === 3 || /ads_management/i.test(said ?? ""))
    return (
      `Meta refused ${action}: the connection is missing the ads_management permission for this ad account. Reconnect Meta in ASR CRM (${where}) so the token includes ads_management, ` +
      `and make sure the ad account and Page are assigned to it with full control.${said ? ` Meta said: ${said}` : ""}`
    );
  // No answer from Meta (a timeout): the change may have gone through.
  if (!d) return `${error.message} Meta may still have finished ${action}, so check the live list before trying again.`;
  return launchErrorMessage("done", error, action).message;
}

// ── Finding an object in the linked ad accounts ──────────────────────────────────────────────────────────────────

const CAMPAIGN_FIELDS = "id,account_id,name,objective,status,effective_status,daily_budget,lifetime_budget,budget_remaining,spend_cap,bid_strategy,buying_type,special_ad_categories,special_ad_category_country,start_time,stop_time,created_time,updated_time,issues_info";
const PARENT_CAMPAIGN = "campaign{id,name,objective,effective_status,daily_budget,lifetime_budget,bid_strategy,buying_type,special_ad_categories}";
const ADSET_FIELDS = `id,account_id,campaign_id,name,status,effective_status,daily_budget,lifetime_budget,budget_remaining,optimization_goal,billing_event,bid_strategy,bid_amount,promoted_object,destination_type,targeting,dsa_payor,dsa_beneficiary,start_time,end_time,created_time,updated_time,issues_info,${PARENT_CAMPAIGN}`;
const AD_FIELDS =
  "id,account_id,adset_id,campaign_id,name,status,effective_status,created_time,updated_time,issues_info,tracking_specs," +
  "creative{id,name,title,body,thumbnail_url,object_type,object_story_spec,call_to_action_type,instagram_user_id,url_tags}";
const FIELDS: Record<MetaObjectKind, string> = { campaign: CAMPAIGN_FIELDS, adset: ADSET_FIELDS, ad: AD_FIELDS };

type Found = { client: MetaClient; account: MetaAdAccount; row: Row };
const numericId = (act: string) => act.replace(/^act_/, "");

/** The linked ad accounts to look in (the one asked for, else all) with a Meta client per connection. */
async function connections(run: LaunchRun, subAccountId: string, adAccountId: string | null | undefined, write: boolean, deps: LaunchDeps) {
  return run(async (tx) => {
    if (write) {
      const [perm] = await tx.execute<{ ok: boolean | null }>(sql`select app.can(${subAccountId}::uuid, 'meta_ads.launch') as ok`);
      if (!perm?.ok) throw new UserFacingError("You don't have permission to create or change Meta campaigns in this client account.");
    }
    const all = await listMetaAdAccounts(tx, subAccountId);
    const first = requireMetaAdAccount(all, adAccountId);
    const accounts = adAccountId ? [first] : all;
    const clients: { source: string; client: MetaClient }[] = [];
    for (const source of new Set(accounts.map((a) => a.source))) {
      const client = await metaAccountClient(tx, subAccountId, source, deps.fetch);
      if (client) clients.push({ source, client });
    }
    if (!clients.length) throw new UserFacingError(`Meta isn't connected for ${first.accountName ?? first.adAccountId}. Connect it in Meta Ads → Settings.`);
    return { accounts, clients };
  });
}

/**
 * Reads one object and makes sure it's in an ad account linked to this client account. The fields asked for only exist
 * on that kind of object, so an ad set's id passed as a campaign isn't found either.
 */
async function findLive(run: LaunchRun, subAccountId: string, kind: MetaObjectKind, id: string, opts: { adAccountId?: string | null; write?: boolean }, deps: LaunchDeps): Promise<Found> {
  parsed(metaObjectId, id);
  const { accounts, clients } = await connections(run, subAccountId, opts.adAccountId, opts.write ?? false, deps);
  let failed: AdsError | null = null;
  for (const { source, client } of clients) {
    try {
      const row = await client.graph(id, { fields: FIELDS[kind] });
      const account = accounts.find((a) => a.source === source && numericId(a.adAccountId) === String(row.account_id ?? ""));
      if (account && String(row.id) === id) return { client, account, row };
    } catch (error) {
      if (!(error instanceof AdsError)) throw error;
      // Not there, not this kind of object, or not visible: keep looking. Anything else is worth telling.
      if (error.code !== "no_access" && error.detail?.code !== 100) failed ??= error;
    }
  }
  if (failed) throw new UserFacingError(failed.code === "token" ? liveErrorMessage(failed, `reading the ${KIND[kind]}`, clients[0]!.source) : failed.message);
  throw new UserFacingError(
    `No ${KIND[kind]} with id ${id} was found in ${opts.adAccountId ? `ad account ${accounts[0]!.adAccountId}` : "the ad accounts linked to this client account"}. Check the id and that it's a ${KIND[kind]}'s (the list_live_meta_… tools show them).`,
  );
}

/** The ad account's currency, from Meta (else as saved). Never guessed: a wrong one would be 100 times off. */
async function liveCurrency(client: MetaClient, account: Pick<MetaAdAccount, "adAccountId" | "currency">): Promise<string> {
  const row = await client.graph(account.adAccountId, { fields: "currency" }).catch(() => ({}) as Row);
  const currency = [row.currency, account.currency].find((c) => typeof c === "string" && /^[A-Z]{3}$/.test(c));
  if (!currency) throw new UserFacingError("Couldn't read the ad account's currency from Meta, so amounts can't be converted. Try again.");
  return currency;
}

// ── Views ────────────────────────────────────────────────────────────────────────────────────────────────────────

const has = (v: unknown) => Number(v) > 0;
const money = (v: unknown, currency: string) => (v !== undefined && v !== null && v !== "" && Number.isFinite(Number(v)) ? fromMinorUnits(Number(v), currency) : null);
/** A budget that isn't set comes back missing or as 0. */
const budget = (v: unknown, currency: string) => (has(v) ? money(v, currency) : null);
const isCbo = (campaign: Row | undefined) => has(campaign?.daily_budget) || has(campaign?.lifetime_budget);
/** Meta's "no spend cap" value. */
const NO_SPEND_CAP = "922337203685478";
const issues = (r: Row) => ((r.issues_info ?? []) as Row[]).slice(0, 10).map((i) => ({ level: i.level ?? null, code: i.error_code ?? null, summary: i.error_summary ?? null, message: i.error_message ?? null, type: i.error_type ?? null }));

export function adsManagerObjectUrl(adAccountId: string, kind: MetaObjectKind, id: string): string {
  return `https://adsmanager.facebook.com/adsmanager/manage/${kind}s?act=${numericId(adAccountId)}&selected_${kind}_ids=${id}`;
}

export function liveCampaignView(r: Row, currency: string, adAccountId: string) {
  return {
    id: String(r.id),
    name: r.name ?? null,
    objective: r.objective ?? null,
    status: r.status ?? null,
    effective_status: r.effective_status ?? null,
    /** campaign: Advantage+ campaign budget (CBO); adset: each ad set has its own (ABO). */
    budget_level: isCbo(r) ? "campaign" : "adset",
    daily_budget: budget(r.daily_budget, currency),
    lifetime_budget: budget(r.lifetime_budget, currency),
    budget_remaining: money(r.budget_remaining, currency),
    spend_cap: String(r.spend_cap ?? "") === NO_SPEND_CAP ? null : budget(r.spend_cap, currency),
    bid_strategy: r.bid_strategy ?? null,
    buying_type: r.buying_type ?? null,
    special_ad_categories: r.special_ad_categories ?? [],
    start_time: r.start_time ?? null,
    stop_time: r.stop_time ?? null,
    created_time: r.created_time ?? null,
    updated_time: r.updated_time ?? null,
    issues_info: issues(r),
    ads_manager_url: adsManagerObjectUrl(adAccountId, "campaign", String(r.id)),
  };
}

export function liveAdsetView(r: Row, currency: string, adAccountId: string) {
  return {
    id: String(r.id),
    campaign_id: r.campaign_id ?? null,
    campaign_name: r.campaign?.name ?? null,
    name: r.name ?? null,
    status: r.status ?? null,
    effective_status: r.effective_status ?? null,
    budget_level: isCbo(r.campaign) ? "campaign" : "adset",
    daily_budget: budget(r.daily_budget, currency),
    lifetime_budget: budget(r.lifetime_budget, currency),
    budget_remaining: money(r.budget_remaining, currency),
    optimization_goal: r.optimization_goal ?? null,
    billing_event: r.billing_event ?? null,
    bid_strategy: r.bid_strategy ?? r.campaign?.bid_strategy ?? null,
    bid_amount: budget(r.bid_amount, currency),
    promoted_object: r.promoted_object ?? null,
    destination_type: r.destination_type ?? null,
    targeting: r.targeting ?? null,
    start_time: r.start_time ?? null,
    end_time: r.end_time ?? null,
    created_time: r.created_time ?? null,
    updated_time: r.updated_time ?? null,
    issues_info: issues(r),
    ads_manager_url: adsManagerObjectUrl(adAccountId, "adset", String(r.id)),
  };
}

export function liveAdView(r: Row, _currency: string, adAccountId: string) {
  const c = (r.creative ?? null) as Row | null;
  const story = (c?.object_story_spec ?? {}) as Row;
  const data = (story.link_data ?? story.video_data ?? story.template_data ?? story.photo_data ?? {}) as Row;
  return {
    id: String(r.id),
    adset_id: r.adset_id ?? null,
    campaign_id: r.campaign_id ?? null,
    name: r.name ?? null,
    status: r.status ?? null,
    effective_status: r.effective_status ?? null,
    creative: c && {
      id: c.id ?? null,
      name: c.name ?? null,
      title: c.title ?? data.name ?? data.title ?? null,
      body: c.body ?? data.message ?? null,
      thumbnail_url: c.thumbnail_url ?? null,
      type: c.object_type ?? null,
      page_id: story.page_id ?? null,
      instagram_user_id: story.instagram_user_id ?? c.instagram_user_id ?? null,
      link: data.link ?? data.call_to_action?.value?.link ?? null,
      call_to_action: data.call_to_action?.type ?? c.call_to_action_type ?? null,
      url_tags: c.url_tags ?? null,
    },
    issues_info: issues(r),
    tracking_specs: r.tracking_specs ?? [],
    created_time: r.created_time ?? null,
    updated_time: r.updated_time ?? null,
    ads_manager_url: adsManagerObjectUrl(adAccountId, "ad", String(r.id)),
  };
}
const VIEW = { campaign: liveCampaignView, adset: liveAdsetView, ad: liveAdView };

// ── Lists ────────────────────────────────────────────────────────────────────────────────────────────────────────

export type LiveListOptions = { adAccountId?: string | null; status?: string[]; limit?: number; after?: string | null; campaignId?: string | null; adsetId?: string | null };
type LivePage<K extends MetaObjectKind> = { adAccountId: string; currency: string; rows: ReturnType<(typeof VIEW)[K]>[]; nextCursor: string | null };

async function listLive<K extends MetaObjectKind>(kind: K, run: LaunchRun, subAccountId: string, opts: LiveListOptions, deps: LaunchDeps): Promise<LivePage<K>> {
  if (opts.campaignId && opts.adsetId) throw new UserFacingError("Pass a campaign or an ad set, not both.");
  const parent = opts.adsetId ? (["adset", opts.adsetId] as const) : opts.campaignId ? (["campaign", opts.campaignId] as const) : null;
  let client: MetaClient;
  let account: MetaAdAccount;
  if (parent) ({ client, account } = await findLive(run, subAccountId, parent[0], parent[1], { adAccountId: opts.adAccountId }, deps));
  else {
    const c = await connections(run, subAccountId, opts.adAccountId, false, deps);
    account = c.accounts[0]!;
    const own = c.clients.find((x) => x.source === account.source);
    if (!own) throw new UserFacingError(`Meta isn't connected for ${account.accountName ?? account.adAccountId}. Connect it in Meta Ads → Settings.`);
    client = own.client;
  }
  const [currency, body] = await Promise.all([
    liveCurrency(client, account),
    client.graph(`${parent ? parent[1] : account.adAccountId}/${kind}s`, {
      fields: FIELDS[kind],
      ...(opts.status?.length ? { effective_status: opts.status } : {}),
      limit: Math.min(Math.max(opts.limit ?? 25, 1), 100),
      after: opts.after ?? undefined,
    }),
  ]);
  return {
    adAccountId: account.adAccountId,
    currency,
    rows: ((body.data ?? []) as Row[]).map((r) => VIEW[kind](r, currency, account.adAccountId) as ReturnType<(typeof VIEW)[K]>),
    // Only the cursor: Meta's own "next" address can carry the token.
    nextCursor: body.paging?.next && typeof body.paging.cursors?.after === "string" ? body.paging.cursors.after : null,
  };
}
export const listLiveMetaCampaigns = (run: LaunchRun, subAccountId: string, opts: Omit<LiveListOptions, "campaignId" | "adsetId"> = {}, deps: LaunchDeps = {}) =>
  listLive("campaign", run, subAccountId, { ...opts, campaignId: null, adsetId: null }, deps);
export const listLiveMetaAdsets = (run: LaunchRun, subAccountId: string, opts: Omit<LiveListOptions, "adsetId"> = {}, deps: LaunchDeps = {}) => listLive("adset", run, subAccountId, { ...opts, adsetId: null }, deps);
export const listLiveMetaAds = (run: LaunchRun, subAccountId: string, opts: LiveListOptions = {}, deps: LaunchDeps = {}) => listLive("ad", run, subAccountId, opts, deps);

// ── Changes ──────────────────────────────────────────────────────────────────────────────────────────────────────

const gone = (row: Row) => ["ARCHIVED", "DELETED"].includes(String(row.effective_status ?? row.status));
function assertEditable(kind: MetaObjectKind, row: Row) {
  if (gone(row)) throw new UserFacingError(`That ${KIND[kind]} is ${String(row.effective_status ?? row.status).toLowerCase()} in Meta, so it can't be changed.`);
}

/** Sends one write; Meta's refusal comes back as something to act on. */
async function send(found: Pick<Found, "client" | "account">, path: string, params: Record<string, unknown>, action: string): Promise<Row> {
  try {
    return await found.client.post(path, params);
  } catch (error) {
    throw new UserFacingError(liveErrorMessage(error, action, found.account.source));
  }
}

/** The object as Meta has it now. The change is already made, so a failed read only costs the details. */
async function reread<K extends MetaObjectKind>(found: Found, kind: K, id: string, currency: string): Promise<ReturnType<(typeof VIEW)[K]> | null> {
  const row = await found.client.graph(id, { fields: FIELDS[kind] }).catch(() => null);
  return row ? (VIEW[kind](row, currency, found.account.adAccountId) as ReturnType<(typeof VIEW)[K]>) : null;
}

/** Keeps the launcher's own record in step when its campaign is turned on or off here (its page shows Activate or Pause from it). */
async function syncLaunchStatus(run: LaunchRun, subAccountId: string, adAccountId: string, campaignId: string, status: "ACTIVE" | "PAUSED", now: Date) {
  await run((tx) =>
    tx
      .update(metaAdLaunches)
      .set(status === "ACTIVE" ? { status: "active", activatedAt: sql`coalesce(${metaAdLaunches.activatedAt}, ${now.toISOString()}::timestamptz)` } : { status: "paused" })
      .where(
        and(eq(metaAdLaunches.subAccountId, subAccountId), eq(metaAdLaunches.adAccountId, adAccountId), eq(metaAdLaunches.campaignId, campaignId), inArray(metaAdLaunches.status, ["paused", "active"])),
      ),
  ).catch((error) => console.error("meta-ads launch status sync failed", error instanceof Error ? error.message.slice(0, 200) : "error"));
}

function deliveryNote(kind: MetaObjectKind, status: string | undefined, effective: string | null | undefined): string | null {
  if (status !== "ACTIVE") return null;
  if (effective === "CAMPAIGN_PAUSED") return `The ${KIND[kind]} is on, but its campaign is paused, so it doesn't run yet.`;
  if (effective === "ADSET_PAUSED") return "The ad is on, but its ad set is paused, so it doesn't run yet.";
  return kind === "ad" ? null : `Only the ${KIND[kind]} was turned on: anything inside it that's paused stays paused.`;
}

export async function setMetaObjectStatus(run: LaunchRun, subAccountId: string, input: { kind: MetaObjectKind; id: string; status: "ACTIVE" | "PAUSED"; adAccountId?: string | null }, deps: LaunchDeps = {}) {
  const status = parsed(metaRunStatus, input.status);
  const found = await findLive(run, subAccountId, input.kind, input.id, { adAccountId: input.adAccountId, write: true }, deps);
  assertEditable(input.kind, found.row);
  await send(found, input.id, { status }, `${status === "ACTIVE" ? "turning on" : "pausing"} the ${KIND[input.kind]}`);
  if (input.kind === "campaign") await syncLaunchStatus(run, subAccountId, found.account.adAccountId, input.id, status, (deps.now ?? (() => new Date()))());
  const row = await found.client.graph(input.id, { fields: "status,effective_status" }).catch(() => null);
  return {
    type: input.kind,
    id: input.id,
    name: (found.row.name ?? null) as string | null,
    adAccountId: found.account.adAccountId,
    previousStatus: (found.row.status ?? null) as string | null,
    status: (row?.status ?? status) as string,
    effectiveStatus: (row?.effective_status ?? null) as string | null,
    note: deliveryNote(input.kind, status, row?.effective_status),
    adsManagerUrl: adsManagerObjectUrl(found.account.adAccountId, input.kind, input.id),
  };
}

function budgetParams(u: { dailyBudget?: number; lifetimeBudget?: number }, currency: string): Record<string, number> {
  if (u.dailyBudget !== undefined && u.lifetimeBudget !== undefined) throw new UserFacingError("Pass a daily budget or a lifetime budget, not both.");
  return {
    ...(u.dailyBudget !== undefined ? { daily_budget: toMinorUnits(u.dailyBudget, currency) } : {}),
    ...(u.lifetimeBudget !== undefined ? { lifetime_budget: toMinorUnits(u.lifetimeBudget, currency) } : {}),
  };
}
const setsBudget = (u: { dailyBudget?: number; lifetimeBudget?: number }) => u.dailyBudget !== undefined || u.lifetimeBudget !== undefined;

/** The Marketing API fields for a campaign change (`campaign` as Meta has it now). */
export function campaignUpdateParams(campaign: Row, u: MetaCampaignUpdate, currency: string): Record<string, unknown> {
  if (setsBudget(u) && !isCbo(campaign))
    throw new UserFacingError("This campaign uses ad set budgets (ABO), so it has no campaign budget to change. Change the budget on its ad sets instead (update_meta_adset; list_live_meta_adsets with this campaign_id shows them).");
  const params = {
    ...(u.name !== undefined ? { name: u.name } : {}),
    ...budgetParams(u, currency),
    ...(u.spendCap !== undefined ? { spend_cap: u.spendCap === null ? NO_SPEND_CAP : toMinorUnits(u.spendCap, currency) } : {}),
    ...(u.status !== undefined ? { status: u.status } : {}),
  };
  if (!Object.keys(params).length) throw new UserFacingError("Pass at least one thing to change.");
  return params;
}

export async function updateMetaCampaign(run: LaunchRun, subAccountId: string, id: string, input: MetaCampaignUpdate, opts: { adAccountId?: string | null } = {}, deps: LaunchDeps = {}) {
  const u = parsed(metaCampaignUpdateInput, input);
  const found = await findLive(run, subAccountId, "campaign", id, { ...opts, write: true }, deps);
  assertEditable("campaign", found.row);
  const currency = await liveCurrency(found.client, found.account);
  await send(found, id, campaignUpdateParams(found.row, u, currency), "changing the campaign");
  if (u.status) await syncLaunchStatus(run, subAccountId, found.account.adAccountId, id, u.status, (deps.now ?? (() => new Date()))());
  const campaign = await reread(found, "campaign", id, currency);
  return { adAccountId: found.account.adAccountId, currency, updated: true as const, campaign, note: deliveryNote("campaign", u.status, campaign?.effective_status) };
}

/**
 * Placement problems when no ad's format is known yet: only what's wrong for images and videos alike. Video-only
 * positions are kept (Meta leaves image ads out of them).
 */
export function adsetPlacementProblems(p: PlacementInput): string[] {
  const image = placementProblems(p, "image");
  return placementProblems(p, "video").filter((x) => image.includes(x));
}

/** The rest of a launcher campaign around an ad set, so its rules and payloads can be used for a single ad set. */
function asLaunch(adset: MetaLaunch["adset"], ctx: { objective?: LaunchObjective; categories?: string[]; budget?: MetaLaunch["budget"]; identity?: MetaLaunch["identity"] } = {}): MetaLaunch {
  return {
    identity: ctx.identity ?? { pageId: "", pageName: "", instagramUserId: null, instagramUsername: null },
    campaign: { name: "-", objective: ctx.objective ?? "OUTCOME_TRAFFIC", specialAdCategories: ctx.categories ?? [], specialAdCategoryCountries: ctx.categories?.length ? ["IN"] : [] },
    budget: ctx.budget ?? { level: "campaign", type: "daily", amount: 1 },
    adset,
    // "video" keeps every position; the ad set's ads aren't known here.
    ad: metaLaunchInput.shape.ad.parse({ name: "-", format: "video", mediaPath: "not-used-here", primaryText: "-", url: "https://example.com" }),
  };
}

const PLACEMENT_FIELDS = ["publisher_platforms", "device_platforms", ...PLACEMENT_PLATFORMS.map((p) => p.field)];
const DETAILED_FIELDS = ["flexible_spec", "interests", "behaviors", "life_events", "industries", "income", "family_statuses", "user_device", "user_os", "work_employers", "work_positions", "education_schools", "education_majors"];

/** The ad set's targeting with only the given parts replaced (Meta takes the whole object, so the rest is sent back as it is). */
export function mergeTargeting(current: Row, u: MetaTargetingUpdate): Row {
  const full = targetingSpec(
    asLaunch(
      metaLaunchInput.shape.adset.parse({
        name: "-",
        optimizationGoal: "REACH",
        locations: u.locations ?? {},
        placements: u.placements ?? {},
        ageMin: u.ageMin,
        ageMax: u.ageMax,
        gender: u.gender,
        interests: u.interests,
        advantageAudience: u.advantageAudience,
      }),
    ),
  ) as Row;
  const out: Row = { ...current };
  const replace = (fields: string[]) => {
    for (const f of fields) {
      delete out[f];
      if (full[f] !== undefined) out[f] = full[f];
    }
  };
  if (u.locations) {
    if (!u.locations.countries.length && !u.locations.regions.length && !u.locations.cities.length) throw new UserFacingError("Add at least one location.");
    replace(["geo_locations"]);
  }
  if (u.ageMin !== undefined) out.age_min = u.ageMin;
  if (u.ageMax !== undefined) out.age_max = u.ageMax;
  // The age suggestion Meta keeps next to the limits would contradict the new ones.
  if (u.ageMin !== undefined || u.ageMax !== undefined) delete out.age_range;
  if (u.gender !== undefined) replace(["genders"]);
  if (u.interests) replace(DETAILED_FIELDS);
  const automation: Row = { advantage_audience: 0, ...(current.targeting_automation ?? {}) };
  if (u.advantageAudience !== undefined) automation.advantage_audience = u.advantageAudience ? 1 : 0;
  if (u.placements) {
    const problems = adsetPlacementProblems(u.placements);
    if (problems.length) throw new UserFacingError(problems.join(" "));
    replace(PLACEMENT_FIELDS);
    const { device: _device, ...setting } = (automation.individual_setting ?? {}) as Row;
    const individual = { ...setting, ...(full.targeting_automation.individual_setting ?? {}) };
    if (Object.keys(individual).length) automation.individual_setting = individual;
    else delete automation.individual_setting;
  }
  out.targeting_automation = automation;

  const min = Number(out.age_min ?? 18);
  const max = Number(out.age_max ?? 65);
  if (u.ageMin !== undefined && u.ageMin < 18) throw new UserFacingError("The minimum age is 18.");
  if (min > max) throw new UserFacingError("The minimum age is above the maximum.");
  if (Number(automation.advantage_audience) === 1 && (u.ageMin !== undefined || u.ageMax !== undefined || u.advantageAudience) && (min > 25 || max < 65))
    throw new UserFacingError("With Advantage+ audience, the minimum age can be at most 25 and the maximum is 65+. Pass targeting.advantageAudience false to keep to an exact age range.");
  return out;
}

const CAP_STRATEGIES = new Set(["LOWEST_COST_WITH_BID_CAP", "COST_CAP"]);
/** bid_amount, with the strategy an ad set with its own budget needs for it. */
function bidParams(bid: number, campaign: Row | undefined, adset: Row | null, currency: string): Record<string, unknown> {
  const strategy = String((isCbo(campaign) ? campaign?.bid_strategy : adset?.bid_strategy) ?? "LOWEST_COST_WITHOUT_CAP");
  if (strategy === "LOWEST_COST_WITH_MIN_ROAS") throw new UserFacingError("This uses a minimum ROAS bid strategy, which has no bid amount. Change the bid strategy in Ads Manager first.");
  if (CAP_STRATEGIES.has(strategy)) return { bid_amount: toMinorUnits(bid, currency) };
  if (isCbo(campaign)) throw new UserFacingError("The campaign's bid strategy is highest volume (no cap), so its ad sets can't have a bid amount. Set a bid cap or cost cap strategy on the campaign in Ads Manager first.");
  return { bid_amount: toMinorUnits(bid, currency), bid_strategy: "LOWEST_COST_WITH_BID_CAP" };
}

const inFuture = (end: string, now: Date) => {
  if (Date.parse(end) < now.getTime() + 3600_000) throw new UserFacingError("The end date must be in the future.");
};

/** The Marketing API fields for an ad set change (`adset` as Meta has it now, with its campaign). */
export function adsetUpdateParams(adset: Row, u: MetaAdsetUpdate, currency: string, now = new Date()): Record<string, unknown> {
  const campaign = adset.campaign as Row | undefined;
  if (setsBudget(u) && isCbo(campaign))
    throw new UserFacingError(`This ad set's campaign uses a campaign budget (Advantage+ / CBO), so the ad set has no budget of its own. Change it on the campaign instead (update_meta_campaign with campaign_id ${adset.campaign_id}).`);
  if (u.endTime) inFuture(u.endTime, now);
  const lifetime = u.lifetimeBudget !== undefined || (u.dailyBudget === undefined && (has(adset.lifetime_budget) || has(campaign?.lifetime_budget)));
  if (lifetime && (u.endTime === null || (u.endTime === undefined && u.lifetimeBudget !== undefined && !adset.end_time))) throw new UserFacingError("A lifetime budget needs an end date (end_time).");
  if (u.optimizationGoal) {
    const goals = OBJECTIVE_GOALS[campaign?.objective as LaunchObjective]?.map((g) => g.id);
    if (goals && !goals.includes(u.optimizationGoal)) throw new UserFacingError(`${u.optimizationGoal} isn't a goal for ${campaign!.objective} campaigns. Use one of: ${goals.join(", ")}.`);
    if (PIXEL_GOALS.has(u.optimizationGoal) && !adset.promoted_object?.pixel_id) throw new UserFacingError("This ad set has no pixel and conversion event, and Meta doesn't let them be added later. Make a new ad set with create_meta_adset instead.");
  }
  if (u.targeting?.locations?.countries.some((c) => EU_COUNTRIES.has(c)) && (!(u.dsaPayor ?? adset.dsa_payor) || !(u.dsaBeneficiary ?? adset.dsa_beneficiary)))
    throw new UserFacingError("Ads shown in the EU need “Paid for by” and “Beneficiary” names (dsa_payor and dsa_beneficiary).");
  const changesTargeting = u.targeting && Object.values(u.targeting).some((v) => v !== undefined);
  const params = {
    ...(u.name !== undefined ? { name: u.name } : {}),
    ...budgetParams(u, currency),
    ...(u.bidAmount !== undefined ? bidParams(u.bidAmount, campaign, adset, currency) : {}),
    // 0 is Meta's "no end date".
    ...(u.endTime !== undefined ? { end_time: u.endTime ?? "0" } : {}),
    ...(u.optimizationGoal !== undefined ? { optimization_goal: u.optimizationGoal } : {}),
    ...(changesTargeting ? { targeting: mergeTargeting((adset.targeting ?? {}) as Row, u.targeting!) } : {}),
    ...(u.dsaPayor !== undefined ? { dsa_payor: u.dsaPayor } : {}),
    ...(u.dsaBeneficiary !== undefined ? { dsa_beneficiary: u.dsaBeneficiary } : {}),
    ...(u.status !== undefined ? { status: u.status } : {}),
  };
  if (!Object.keys(params).length) throw new UserFacingError("Pass at least one thing to change.");
  return params;
}

export async function updateMetaAdset(run: LaunchRun, subAccountId: string, id: string, input: z.input<typeof metaAdsetUpdateInput>, opts: { adAccountId?: string | null } = {}, deps: LaunchDeps = {}) {
  const u = parsed(metaAdsetUpdateInput, input);
  const found = await findLive(run, subAccountId, "adset", id, { ...opts, write: true }, deps);
  assertEditable("adset", found.row);
  const currency = await liveCurrency(found.client, found.account);
  const params = adsetUpdateParams(found.row, u, currency, (deps.now ?? (() => new Date()))());
  await send(found, id, params, "changing the ad set");
  const adset = await reread(found, "adset", id, currency);
  const notes = [
    params.bid_strategy ? "The ad set had no bid cap, so its bid strategy is now LOWEST_COST_WITH_BID_CAP." : null,
    deliveryNote("adset", u.status, adset?.effective_status),
  ].filter(Boolean);
  return { adAccountId: found.account.adAccountId, currency, updated: true as const, adset, note: notes.join(" ") || null };
}

// ── New ad sets and ads in existing campaigns ────────────────────────────────────────────────────────────────────

type Identity = MetaLaunch["identity"];
const savedIdentity = (a: MetaAdAccount): Identity => ({ pageId: a.pageId ?? "", pageName: a.pageName ?? "", instagramUserId: a.instagramUserId, instagramUsername: a.instagramUsername });

/** The Page and Instagram account to run as: the ad account's saved ones, else ones this ad account may advertise as. */
async function runAs(found: Found, asked: Identity | undefined): Promise<Identity> {
  const saved = savedIdentity(found.account);
  if (!asked) return saved;
  if (asked.pageId === saved.pageId && (!asked.instagramUserId || asked.instagramUserId === saved.instagramUserId)) return asked;
  const d = await launchBuilderData(found.client, found.account.adAccountId);
  const page = d.pages.find((p) => p.id === asked.pageId);
  if (!page) throw new UserFacingError("That Page isn't one this ad account can advertise as (list_meta_pages).");
  if (asked.instagramUserId && page.instagram?.id !== asked.instagramUserId && !d.instagram.some((i) => i.id === asked.instagramUserId))
    throw new UserFacingError("That Instagram account isn't one this ad account can advertise as (list_meta_pages).");
  return asked;
}

/** The Marketing API fields for a new, PAUSED ad set in an existing campaign (`campaign` as Meta has it now). */
export function newAdsetParams(campaign: Row, input: z.output<typeof metaAdsetCreateInput>, identity: Identity, currency: string, now = new Date()): Record<string, unknown> {
  const objective = LAUNCH_OBJECTIVES.find((o) => o.id === campaign.objective)?.id;
  if (!objective) throw new UserFacingError(`Ad sets can't be added here to a campaign with the ${campaign.objective ?? "unknown"} objective. Supported: ${LAUNCH_OBJECTIVES.map((o) => o.id).join(", ")}.`);
  if (campaign.buying_type && campaign.buying_type !== "AUCTION") throw new UserFacingError("Ad sets can only be added here to auction campaigns, not reservation ones.");
  const cbo = isCbo(campaign);
  if (cbo && input.budget) throw new UserFacingError("This campaign has a campaign budget (Advantage+ / CBO), which its ad sets share. Leave budget out, or change the campaign's with update_meta_campaign.");
  if (!cbo && !input.budget) throw new UserFacingError("This campaign uses ad set budgets (ABO), so the new ad set needs one: pass budget with type (daily or lifetime) and amount.");
  if (cbo && CAP_STRATEGIES.has(campaign.bid_strategy) && input.bidAmount === undefined) throw new UserFacingError("The campaign's bid strategy has a cap, so the new ad set needs a bid_amount.");
  const categories = ((campaign.special_ad_categories ?? []) as string[]).filter((c) => c && c !== "NONE").map((c) => (c === "CREDIT" ? "FINANCIAL_PRODUCTS_SERVICES" : c));
  const launch = asLaunch(input.adset, {
    objective,
    categories,
    identity,
    budget: input.budget ? { level: "adset", ...input.budget } : { level: "campaign", type: has(campaign.lifetime_budget) ? "lifetime" : "daily", amount: 1 },
  });
  const image = launchProblems({ ...launch, ad: { ...launch.ad, format: "image" } }, now);
  const problems = launchProblems(launch, now).filter((p) => image.includes(p));
  if (objective === "OUTCOME_AWARENESS" && !identity.pageId) problems.push("Awareness ad sets need a Page: pass identity.pageId (list_meta_pages), or set the ad identity in Meta Ads → Settings.");
  if (problems.length) throw new UserFacingError(`Fix these first: ${problems.join(" ")}`);
  return { ...adsetParams(launch, String(campaign.id), currency), ...(input.bidAmount !== undefined ? bidParams(input.bidAmount, campaign, null, currency) : {}), status: "PAUSED" };
}

export async function createMetaAdset(run: LaunchRun, subAccountId: string, campaignId: string, input: z.input<typeof metaAdsetCreateInput>, opts: { adAccountId?: string | null } = {}, deps: LaunchDeps = {}) {
  const v = parsed(metaAdsetCreateInput, input);
  const found = await findLive(run, subAccountId, "campaign", campaignId, { ...opts, write: true }, deps);
  assertEditable("campaign", found.row);
  const act = found.account.adAccountId;
  const [currency, identity] = await Promise.all([liveCurrency(found.client, found.account), runAs(found, v.identity)]);
  const params = newAdsetParams(found.row, v, identity, currency, (deps.now ?? (() => new Date()))());
  if (v.adset.pixelId) {
    const pixels = await found.client.graphAll(`${act}/adspixels`, { fields: "id", limit: 100 }, 5);
    if (!pixels.some((p) => String(p.id) === v.adset.pixelId)) throw new UserFacingError("That pixel (dataset) isn't one this ad account can use (list_meta_pages shows them).");
  }
  const created = await send(found, `${act}/adsets`, params, "creating the ad set");
  const id = String(created.id);
  return { adAccountId: act, currency, adsetId: id, campaignId, status: "PAUSED" as const, adset: await reread(found, "adset", id, currency), adsManagerUrl: adsManagerObjectUrl(act, "adset", id) };
}

/** Marks a video with its Library file, so calling again finds the upload instead of repeating it. */
export const libraryVideoTitle = (name: string, path: string) => `${name.slice(0, 80)} [asr-${createHash("sha256").update(path).digest("hex").slice(0, 16)}]`;

async function uploadLibraryVideo(client: MetaClient, act: string, media: { url: string; name: string }, path: string): Promise<string> {
  const title = libraryVideoTitle(media.name, path);
  // Refused: stop here, or every retry would upload the video once more.
  const seen = await client.graphAll(`${act}/advideos`, { fields: "id,title,status", limit: 100 }, 3);
  const hit = seen.find((v) => v.title === title && !["error", "expired"].includes(String(v.status?.video_status)));
  if (hit) return String(hit.id);
  const body = await client.post(`${act}/advideos`, { file_url: media.url, name: title, title }, 120_000);
  if (!body.id) throw new UserFacingError("Meta didn't accept the video. Try again.");
  return String(body.id);
}

export type MetaAdCreated =
  | { status: "PROCESSING"; adAccountId: string; adsetId: string; videoId: string }
  | { status: "PAUSED"; adAccountId: string; adsetId: string; adId: string; creativeId: string; ad: ReturnType<typeof liveAdView> | null; adsManagerUrl: string };

/**
 * A new, PAUSED ad in an existing ad set from a Library image or video. While Meta is still preparing a video nothing is
 * created and it says PROCESSING: call again with the same settings to carry on (the upload is reused).
 */
export async function createMetaAd(run: LaunchRun, subAccountId: string, adsetId: string, input: z.input<typeof metaAdCreateInput>, opts: { adAccountId?: string | null } = {}, deps: LaunchDeps = {}): Promise<MetaAdCreated> {
  const v = parsed(metaAdCreateInput, input);
  const found = await findLive(run, subAccountId, "adset", adsetId, { ...opts, write: true }, deps);
  const { client, account, row } = found;
  const act = account.adAccountId;
  assertEditable("adset", row);
  if (row.campaign) assertEditable("campaign", row.campaign as Row);
  if (row.optimization_goal === "THRUPLAY" && v.ad.format !== "video") throw new UserFacingError("ThruPlay needs a video ad.");
  const media = await run((tx) => resolveLaunchMedia(tx, subAccountId, v.ad.mediaPath, v.ad.format));
  const identity = await runAs(found, v.identity);
  if (!identity.pageId) throw new UserFacingError("Pass identity.pageId (list_meta_pages), or set the ad identity in Meta Ads → Settings.");

  let creativeMedia: LaunchMedia;
  try {
    if (v.ad.format === "image") creativeMedia = { kind: "image", imageHash: await uploadMetaImage(client, act, media.url, media.name, deps.fetch ?? fetch) };
    else {
      const videoId = await uploadLibraryVideo(client, act, media, v.ad.mediaPath);
      const state = await waitForMetaVideo(client, videoId, deps);
      if (state.status === "error") throw new UserFacingError(`Meta couldn't process the video${state.message ? `: ${state.message}` : ""}. Check it plays, then retry.`);
      if (state.status === "processing") return { status: "PROCESSING", adAccountId: act, adsetId, videoId };
      creativeMedia = { kind: "video", videoId, thumbnailUrl: await metaVideoThumbnail(client, videoId) };
    }
  } catch (error) {
    throw new UserFacingError(liveErrorMessage(error, "uploading the image or video", account.source));
  }
  const parts = { ad: v.ad, identity };
  const creativeId = String((await send(found, `${act}/adcreatives`, creativeParams(parts, creativeMedia), "creating the ad creative")).id);
  const adId = String((await send(found, `${act}/ads`, adParams(parts, adsetId, creativeId), "creating the ad")).id);
  return { status: "PAUSED", adAccountId: act, adsetId, adId, creativeId, ad: await reread(found, "ad", adId, account.currency ?? ""), adsManagerUrl: adsManagerObjectUrl(act, "ad", adId) };
}
