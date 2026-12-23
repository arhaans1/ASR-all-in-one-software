/**
 * Server only. The Meta Ads launcher (docs/META_ADS.md "Launcher"): creates a campaign, ad set, creative and ad in the
 * client's ad account through the Marketing API, all PAUSED, then activates them on request. Runs as the signed-in
 * person (RLS: meta_ads.launch) with the account's Meta token from app.get_meta_credentials; every Meta id is saved the
 * moment it exists, so a retry carries on instead of creating duplicates. Tokens are never logged or returned.
 */
import { mediaAssets, metaAdAccounts, metaAdLaunches, type UserTx } from "@asr/db";
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { mediaFileUrl } from "./file-storage";
import { isPermissionDenied, UserFacingError } from "./errors";
import { AdsError, listAdAccounts, type AdAccountSummary, type MetaClient, type MetaErrorDetail } from "./meta-ads";
import { listMetaAdAccounts, metaClientForAdAccount, requireMetaAdAccount, syncMetaAdAccountNames } from "./meta-ad-accounts";
import {
  adParams,
  adsetParams,
  campaignParams,
  checkLaunchInput,
  creativeParams,
  launchProblems,
  metaLaunchInput,
  PLACEMENT_PLATFORMS,
  type LaunchMedia,
  type LaunchStatus,
  type MetaLaunch,
  type MetaLaunchInput,
} from "./meta-ads-launch-spec";

type Fetch = typeof fetch;
type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
export type LaunchRun = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
export type LaunchDeps = {
  fetch?: Fetch;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
  /** How long one request waits for Meta to finish preparing a video before handing back "processing". */
  videoWaitMs?: number;
};

export type LaunchStep = "media" | "campaign" | "adset" | "creative" | "ad" | "done";
export type LaunchRecord = typeof metaAdLaunches.$inferSelect;

export type LaunchView = {
  id: string;
  name: string;
  status: LaunchStatus;
  step: LaunchStep;
  adAccountId: string;
  payload: MetaLaunchInput;
  ids: { campaign: string | null; adset: string | null; creative: string | null; ad: string | null; imageHash: string | null; video: string | null };
  effectivePlacements: Record<string, string[]> | null;
  error: string | null;
  errorDetail: MetaErrorDetail | null;
  launchedAt: string | null;
  activatedAt: string | null;
  createdAt: string;
  updatedAt: string;
  managerUrl: string | null;
};

const digits = (act: string) => act.replace(/^act_/, "");
export function adsManagerUrl(adAccountId: string, campaignId: string | null): string | null {
  if (!campaignId) return null;
  return `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${digits(adAccountId)}&selected_campaign_ids=${campaignId}`;
}

export function launchView(r: LaunchRecord): LaunchView {
  return {
    id: r.id,
    name: r.name,
    status: r.status as LaunchStatus,
    step: r.step as LaunchStep,
    adAccountId: r.adAccountId,
    payload: r.payload as MetaLaunchInput,
    ids: { campaign: r.campaignId, adset: r.adsetId, creative: r.creativeId, ad: r.adId, imageHash: r.imageHash, video: r.videoId },
    effectivePlacements: (r.effectivePlacements as Record<string, string[]> | null) ?? null,
    error: r.error,
    errorDetail: (r.errorDetail as MetaErrorDetail | null) ?? null,
    launchedAt: r.launchedAt?.toISOString() ?? null,
    activatedAt: r.activatedAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    managerUrl: adsManagerUrl(r.adAccountId, r.campaignId),
  };
}

const denied = (message: string) => (error: unknown) => {
  if (isPermissionDenied(error)) throw new UserFacingError(message);
  throw error;
};

// ── Records (drafts) ─────────────────────────────────────────────────────────────────────────────────────────────

export async function listMetaLaunches(tx: UserTx, subAccountId: string): Promise<LaunchView[]> {
  const rows = await tx.select().from(metaAdLaunches).where(eq(metaAdLaunches.subAccountId, subAccountId)).orderBy(desc(metaAdLaunches.createdAt)).limit(200);
  return rows.map(launchView);
}

export async function getMetaLaunch(tx: UserTx, subAccountId: string, id: string): Promise<LaunchView | null> {
  const [row] = await tx.select().from(metaAdLaunches).where(and(eq(metaAdLaunches.subAccountId, subAccountId), eq(metaAdLaunches.id, id)));
  return row ? launchView(row) : null;
}

type Scope = { agencyId: string; subAccountId: string; userId: string };

/**
 * Saves the builder's settings as a draft (new, or an existing draft that has nothing in Meta yet). Returns the record
 * and the problems Meta would refuse it for (it saves anyway, so people can come back to it).
 */
export async function saveMetaLaunchDraft(tx: UserTx, scope: Scope, input: unknown, id?: string | null, adAccountId?: string | null): Promise<{ launch: LaunchView; problems: string[] }> {
  const parsed = metaLaunchInput.safeParse(input);
  if (!parsed.success) throw new UserFacingError(parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join(" · "));
  const value = parsed.data;
  await resolveLaunchMedia(tx, scope.subAccountId, value.ad.mediaPath, value.ad.format);
  const accounts = await listMetaAdAccounts(tx, scope.subAccountId);
  if (!accounts.length) throw new UserFacingError("Link this account's Meta ad account first (Meta Ads → Settings).");
  // The ad account it launches in: the one asked for, else the draft's own (while still linked), else the first linked.
  let wanted = adAccountId ?? null;
  if (!wanted && id) {
    const [current] = await tx.select({ act: metaAdLaunches.adAccountId }).from(metaAdLaunches).where(and(eq(metaAdLaunches.id, id), eq(metaAdLaunches.subAccountId, scope.subAccountId)));
    if (current && accounts.some((a) => a.adAccountId === current.act)) wanted = current.act;
  }
  const account = requireMetaAdAccount(accounts, wanted);
  const fields = { name: value.campaign.name, payload: value, adAccountId: account.adAccountId };
  let row: LaunchRecord | undefined;
  if (id) {
    [row] = await tx
      .update(metaAdLaunches)
      .set(fields)
      .where(and(eq(metaAdLaunches.id, id), eq(metaAdLaunches.subAccountId, scope.subAccountId), isNull(metaAdLaunches.campaignId), sql`${metaAdLaunches.status} in ('draft', 'failed')`))
      .returning()
      .catch(denied("You don't have permission to create Meta campaigns here."));
    if (!row) throw new UserFacingError("This campaign is already in Meta, so its settings can't change here. Duplicate it to make a new one.");
  } else {
    [row] = await tx
      .insert(metaAdLaunches)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, createdBy: scope.userId, ...fields })
      .returning()
      .catch(denied("You don't have permission to create Meta campaigns here."));
  }
  return { launch: launchView(row!), problems: launchProblems(value) };
}

export async function deleteMetaLaunchDraft(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx
    .delete(metaAdLaunches)
    .where(and(eq(metaAdLaunches.id, id), eq(metaAdLaunches.subAccountId, subAccountId), isNull(metaAdLaunches.campaignId)))
    .returning({ id: metaAdLaunches.id })
    .catch(denied("You don't have permission to delete Meta campaigns here."));
  if (!rows.length) throw new UserFacingError("Only drafts that aren't in Meta yet can be deleted.");
}

/** The media library file behind a launch: it must be this account's, not archived, and the right kind. */
export async function resolveLaunchMedia(tx: UserTx, subAccountId: string, path: string, format: "image" | "video") {
  if (!path.startsWith(`${subAccountId}/`) || path.includes("..")) throw new UserFacingError("That file isn't in this account's Library.");
  const [m] = await tx
    .select({ path: mediaAssets.path, storage: mediaAssets.storage, mime: mediaAssets.mime, name: mediaAssets.name, sizeBytes: mediaAssets.sizeBytes })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.subAccountId, subAccountId), eq(mediaAssets.path, path), isNull(mediaAssets.deletedAt)));
  if (!m) throw new UserFacingError("The image or video isn't in the Library any more. Pick it again.");
  const isVideo = m.mime.startsWith("video/");
  if (format === "video" && !isVideo) throw new UserFacingError("Pick a video (MP4 or MOV) for a video ad.");
  if (format === "image" && (isVideo || m.mime === "image/gif")) throw new UserFacingError("Pick a PNG, JPG or WebP image for an image ad.");
  return { url: mediaFileUrl(m), mime: m.mime, name: m.name, sizeBytes: m.sizeBytes };
}

// ── Launching ────────────────────────────────────────────────────────────────────────────────────────────────────

const STEP_LABEL: Record<LaunchStep, string> = { media: "uploading the image or video", campaign: "creating the campaign", adset: "creating the ad set", creative: "creating the ad creative", ad: "creating the ad", done: "finishing" };

/** What to show when a step fails: Meta's own words when it gave any (title and message), else ours. */
export function launchErrorMessage(step: LaunchStep, error: unknown, action = STEP_LABEL[step]): { message: string; detail: MetaErrorDetail | null } {
  const where = `Meta refused ${action}`;
  if (error instanceof AdsError) {
    const d = error.detail;
    if (error.code === "token") return { message: "Meta rejected the access token. Reconnect Meta in Meta Ads → Settings, then retry.", detail: d };
    if (error.code === "rate_limited") return { message: "Meta is limiting requests right now. Wait a few minutes, then retry.", detail: d };
    if (error.code === "no_access")
      return {
        message: `${where}: this token can't create ads in this ad account. It needs the ads_management permission and the ad account (and Page) assigned with full control.${d?.message ? ` Meta said: ${d.userMessage ?? d.message}` : ""}`,
        detail: d,
      };
    if (d) return { message: `${where}: ${d.title ? `${d.title}. ` : ""}${d.userMessage ?? d.message ?? `error ${d.status}`}`, detail: d };
    return { message: error.message, detail: null };
  }
  if (error instanceof UserFacingError) return { message: error.message, detail: null };
  return { message: `Something went wrong while ${action}. Try again.`, detail: null };
}

async function accountCurrency(client: MetaClient, adAccountId: string): Promise<string> {
  const row = await client.graph(adAccountId, { fields: "currency" });
  return typeof row.currency === "string" && /^[A-Z]{3}$/.test(row.currency) ? row.currency : "INR";
}

/** A previous attempt may have created the object before failing to record it: adopt it (same name, made since then). */
async function adopt(client: MetaClient, edge: string, name: string, since: Date | null): Promise<string | null> {
  if (!since) return null;
  try {
    const body = await client.graph(edge, { fields: "id,name,created_time", filtering: [{ field: "name", operator: "CONTAIN", value: name }], limit: 25 });
    const hit = (body.data as Row[] | undefined)?.find((r) => r.name === name && Date.parse(r.created_time) >= since.getTime() - 120_000);
    return hit ? String(hit.id) : null;
  } catch {
    return null;
  }
}

const EFFECTIVE_FIELDS = ["effective_publisher_platforms", "effective_device_platforms", ...PLACEMENT_PLATFORMS.map((p) => `effective_${p.field}`)];
const VERIFIED_EFFECTIVE = ["effective_publisher_platforms", "effective_device_platforms", "effective_facebook_positions", "effective_instagram_positions", "effective_audience_network_positions"];

/** The positions Meta actually uses for an ad set (effective_*_positions). Best effort. */
export async function readEffectivePlacements(client: MetaClient, adsetId: string): Promise<Record<string, string[]> | null> {
  for (const fields of [EFFECTIVE_FIELDS, VERIFIED_EFFECTIVE]) {
    try {
      const row = await client.graph(adsetId, { fields: `targeting{${fields.join(",")}}` });
      const t = (row.targeting ?? {}) as Row;
      const out: Record<string, string[]> = {};
      for (const f of fields) if (Array.isArray(t[f])) out[f.replace(/^effective_/, "")] = (t[f] as unknown[]).map(String).slice(0, 50);
      return out;
    } catch {
      // older API versions don't know every field: try the documented ones
    }
  }
  return null;
}

/** Uploads one Library image to the ad account; Meta gives the same picture the same hash, so repeats don't duplicate it. */
export async function uploadMetaImage(client: MetaClient, adAccountId: string, url: string, name: string, f: Fetch): Promise<string> {
  let bytes: Buffer;
  try {
    const res = await f(url, { signal: AbortSignal.timeout(60_000) });
    if (!res.ok) throw new Error(String(res.status));
    bytes = Buffer.from(await res.arrayBuffer());
  } catch {
    throw new UserFacingError("Couldn't read the image from the Library. Try again.");
  }
  if (bytes.length > 30 * 1024 * 1024) throw new UserFacingError("The image is over 30 MB. Pick a smaller one.");
  const body = await client.post(`${adAccountId}/adimages`, { bytes: bytes.toString("base64"), name: name.slice(0, 100) }, 120_000);
  const first = Object.values((body.images ?? {}) as Record<string, { hash?: string }>)[0];
  if (!first?.hash) throw new UserFacingError("Meta didn't return the uploaded image. Try again.");
  return first.hash;
}

export type MetaVideoState = { status: "ready" | "processing" | "error"; message: string | null };
async function videoState(client: MetaClient, videoId: string): Promise<MetaVideoState> {
  const row = await client.graph(videoId, { fields: "status" });
  const s = String(row.status?.video_status ?? "processing");
  if (s === "ready") return { status: "ready", message: null };
  if (s === "error" || s === "expired") return { status: "error", message: row.status?.processing_phase?.error?.message ?? null };
  return { status: "processing", message: null };
}

/** Waits (up to `videoWaitMs`, 20 seconds) for Meta to finish preparing a video. */
export async function waitForMetaVideo(client: MetaClient, videoId: string, deps: LaunchDeps = {}): Promise<MetaVideoState> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const waitUntil = now().getTime() + (deps.videoWaitMs ?? 20_000);
  let state = await videoState(client, videoId);
  while (state.status === "processing" && now().getTime() < waitUntil) {
    await sleep(3000);
    state = await videoState(client, videoId);
  }
  return state;
}

export async function metaVideoThumbnail(client: MetaClient, videoId: string): Promise<string | null> {
  try {
    const body = await client.graph(`${videoId}/thumbnails`, { fields: "uri,is_preferred" });
    const list = (body.data ?? []) as Row[];
    const pick = list.find((t) => t.is_preferred) ?? list[0];
    return typeof pick?.uri === "string" && pick.uri.startsWith("https://") ? pick.uri : null;
  } catch {
    return null;
  }
}

/**
 * Creates (or carries on creating) a launch in Meta: media → campaign → ad set → creative → ad, all PAUSED. Each step's
 * id is saved in its own transaction as soon as Meta returns it. Returns the record; a failure is saved on it (status
 * "failed" with Meta's message) rather than thrown, and a video Meta is still preparing leaves it "processing" (call
 * again to carry on).
 */
export async function launchMetaCampaign(run: LaunchRun, subAccountId: string, id: string, deps: LaunchDeps = {}): Promise<LaunchView> {
  const now = deps.now ?? (() => new Date());
  const f = deps.fetch ?? fetch;

  // Claim it (one request at a time; a lock older than 5 minutes is from a request that died).
  const claimed = await run(async (tx) => {
    const [cur] = await tx.select().from(metaAdLaunches).where(and(eq(metaAdLaunches.id, id), eq(metaAdLaunches.subAccountId, subAccountId)));
    if (!cur) throw new UserFacingError("That campaign doesn't exist.");
    if (cur.status === "paused" || cur.status === "active") return { row: cur, previous: cur.firstAttemptAt, mine: false };
    const at = now();
    const [row] = await tx
      .update(metaAdLaunches)
      .set({ status: "launching", lockedUntil: new Date(at.getTime() + 5 * 60_000), firstAttemptAt: cur.firstAttemptAt ?? at, error: null, errorDetail: null })
      .where(
        and(
          eq(metaAdLaunches.id, id),
          sql`${metaAdLaunches.status} in ('draft', 'failed', 'processing', 'launching')`,
          sql`(${metaAdLaunches.lockedUntil} is null or ${metaAdLaunches.lockedUntil} < ${at.toISOString()}::timestamptz)`,
        ),
      )
      .returning()
      .catch(denied("You don't have permission to create Meta campaigns here."));
    if (!row) throw new UserFacingError("This campaign is being created right now. Give it a minute, then refresh.");
    return { row, previous: cur.firstAttemptAt, mine: true };
  });
  if (!claimed.mine) return launchView(claimed.row);

  let row = claimed.row;
  const save = async (fields: Partial<typeof metaAdLaunches.$inferInsert>) => {
    row = await run(async (tx) => {
      const [r] = await tx.update(metaAdLaunches).set(fields).where(eq(metaAdLaunches.id, id)).returning();
      return r!;
    });
  };
  let step: LaunchStep = (row.step as LaunchStep) ?? "media";

  try {
    const checked = checkLaunchInput(row.payload, now());
    if (!checked.ok) throw new UserFacingError(`Fix these first: ${checked.problems.join(" ")}`);
    const l: MetaLaunch = checked.value;
    const act = row.adAccountId;
    const { client, media } = await run(async (tx) => {
      const client = await metaClientForAdAccount(tx, subAccountId, act, f);
      if (!client) throw new UserFacingError("Meta isn't connected for this account. Connect it in Meta Ads → Settings.");
      return { client, media: await resolveLaunchMedia(tx, subAccountId, l.ad.mediaPath, l.ad.format) };
    });
    const currency = await accountCurrency(client, act);

    // 1. Media
    step = "media";
    let launchMedia: LaunchMedia;
    if (l.ad.format === "image") {
      if (!row.imageHash) await save({ imageHash: await uploadMetaImage(client, act, media.url, media.name, f), step: "campaign" });
      launchMedia = { kind: "image", imageHash: row.imageHash! };
    } else {
      if (!row.videoId) {
        const body = await client.post(`${act}/advideos`, { file_url: media.url, name: media.name.slice(0, 100) }, 120_000);
        if (!body.id) throw new UserFacingError("Meta didn't accept the video. Try again.");
        await save({ videoId: String(body.id) });
      }
      const state = await waitForMetaVideo(client, row.videoId!, deps);
      if (state.status === "error") {
        await save({ videoId: null });
        throw new UserFacingError(`Meta couldn't process the video${state.message ? `: ${state.message}` : ""}. Check it plays, then retry.`);
      }
      if (state.status === "processing") {
        await save({ status: "processing", step: "media", lockedUntil: null });
        return launchView(row);
      }
      launchMedia = { kind: "video", videoId: row.videoId!, thumbnailUrl: await metaVideoThumbnail(client, row.videoId!) };
    }

    // 2. Campaign
    step = "campaign";
    if (!row.campaignId) {
      const existing = await adopt(client, `${act}/campaigns`, l.campaign.name, claimed.previous);
      await save({ campaignId: existing ?? String((await client.post(`${act}/campaigns`, campaignParams(l, currency))).id), step: "adset" });
    }

    // 3. Ad set (then read which positions Meta actually uses)
    step = "adset";
    if (!row.adsetId) {
      const existing = await adopt(client, `${row.campaignId}/adsets`, l.adset.name, claimed.previous);
      await save({ adsetId: existing ?? String((await client.post(`${act}/adsets`, adsetParams(l, row.campaignId!, currency))).id), step: "creative" });
      await save({ effectivePlacements: await readEffectivePlacements(client, row.adsetId!) });
    }

    // 4. Creative
    step = "creative";
    if (!row.creativeId) await save({ creativeId: String((await client.post(`${act}/adcreatives`, creativeParams(l, launchMedia))).id), step: "ad" });

    // 5. Ad
    step = "ad";
    if (!row.adId) {
      const existing = await adopt(client, `${row.adsetId}/ads`, l.ad.name, claimed.previous);
      await save({ adId: existing ?? String((await client.post(`${act}/ads`, adParams(l, row.adsetId!, row.creativeId!))).id) });
    }
    await save({ status: "paused", step: "done", lockedUntil: null, launchedAt: row.launchedAt ?? now(), error: null, errorDetail: null });
    return launchView(row);
  } catch (error) {
    const { message, detail } = launchErrorMessage(step, error);
    if (!(error instanceof UserFacingError)) console.error("meta-ads launch failed", step, error instanceof Error ? error.message.replace(/access_token=[^&\s]+/g, "access_token=…").slice(0, 300) : "error");
    await save({ status: "failed", step, lockedUntil: null, error: message.slice(0, 2000), errorDetail: detail });
    return launchView(row);
  }
}

/** Turns a created campaign on (ad, ad set and campaign set ACTIVE) or back off (campaign PAUSED). Meta still reviews new ads. */
export async function setMetaLaunchActive(run: LaunchRun, subAccountId: string, id: string, active: boolean, deps: LaunchDeps = {}): Promise<LaunchView> {
  const now = deps.now ?? (() => new Date());
  const { row, client } = await run(async (tx) => {
    const [row] = await tx.select().from(metaAdLaunches).where(and(eq(metaAdLaunches.id, id), eq(metaAdLaunches.subAccountId, subAccountId)));
    if (!row) throw new UserFacingError("That campaign doesn't exist.");
    if (!row.campaignId || !row.adsetId || !row.adId || (row.status !== "paused" && row.status !== "active")) throw new UserFacingError("Create the campaign in Meta first.");
    // A no-op update checks the person may launch here (RLS) before anything changes in Meta.
    const [ok] = await tx.update(metaAdLaunches).set({ updatedAt: now() }).where(eq(metaAdLaunches.id, id)).returning({ id: metaAdLaunches.id }).catch(denied("You don't have permission to activate Meta campaigns here."));
    if (!ok) throw new UserFacingError("You don't have permission to activate Meta campaigns here.");
    const client = await metaClientForAdAccount(tx, subAccountId, row.adAccountId, deps.fetch);
    if (!client) throw new UserFacingError("Meta isn't connected for this account. Connect it in Meta Ads → Settings.");
    return { row, client };
  });
  try {
    if (active) {
      for (const objectId of [row.adId!, row.adsetId!, row.campaignId!]) await client.post(objectId, { status: "ACTIVE" });
    } else {
      await client.post(row.campaignId!, { status: "PAUSED" });
    }
  } catch (error) {
    throw new UserFacingError(launchErrorMessage("done", error, active ? "turning it on" : "pausing it").message);
  }
  return run(async (tx) => {
    const [r] = await tx
      .update(metaAdLaunches)
      .set(active ? { status: "active", activatedAt: row.activatedAt ?? now(), error: null, errorDetail: null } : { status: "paused" })
      .where(eq(metaAdLaunches.id, id))
      .returning();
    return launchView(r!);
  });
}

/** Live state from Meta for a created campaign: delivery and review status (e.g. PENDING_REVIEW, DISAPPROVED and why). */
export async function metaLaunchLiveStatus(client: MetaClient, launch: Pick<LaunchView, "ids">): Promise<{ campaign: string | null; adset: string | null; ad: string | null; review: string[] } | null> {
  if (!launch.ids.campaign) return null;
  const read = async (objectId: string | null, fields: string) => (objectId ? client.graph(objectId, { fields }).catch(() => null) : null);
  const [c, s, a] = await Promise.all([read(launch.ids.campaign, "effective_status"), read(launch.ids.adset, "effective_status"), read(launch.ids.ad, "effective_status,ad_review_feedback,issues_info")]);
  const review: string[] = [];
  const fb = (a?.ad_review_feedback ?? {}) as Row;
  for (const group of Object.values(fb)) if (group && typeof group === "object") for (const [k, v] of Object.entries(group as Row)) review.push(`${k}: ${String(v).slice(0, 300)}`);
  for (const i of (a?.issues_info ?? []) as Row[]) if (i?.error_message) review.push(String(i.error_message).slice(0, 300));
  return { campaign: c?.effective_status ?? null, adset: s?.effective_status ?? null, ad: a?.effective_status ?? null, review: review.slice(0, 10) };
}

// ── The builder's lookups ────────────────────────────────────────────────────────────────────────────────────────

export type LaunchIdentity = { id: string; name: string; instagram: { id: string; username: string | null } | null };
export type LaunchBuilderData = {
  account: { id: string; name: string; currency: string; timezone: string | null };
  pages: LaunchIdentity[];
  instagram: { id: string; username: string | null }[];
  pixels: { id: string; name: string }[];
};

const isId = (v: unknown) => typeof v === "string" && /^\d{1,30}$/.test(v);

/** The ad account, the Pages it can advertise for (with their Instagram accounts), its Instagram accounts and pixels. */
export async function launchBuilderData(client: MetaClient, adAccountId: string): Promise<LaunchBuilderData> {
  const [acct, pages, ig, pixels] = await Promise.all([
    client.graph(adAccountId, { fields: "name,currency,timezone_name" }),
    client.graphAll(`${adAccountId}/promote_pages`, { fields: "id,name,instagram_business_account{id,username}", limit: 100 }, 3).catch(() => client.graphAll(`${adAccountId}/promote_pages`, { fields: "id,name", limit: 100 }, 3).catch(() => [] as Row[])),
    client.graphAll(`${adAccountId}/instagram_accounts`, { fields: "id,username", limit: 100 }, 2).catch(() => [] as Row[]),
    client.graphAll(`${adAccountId}/adspixels`, { fields: "id,name", limit: 100 }, 2).catch(() => [] as Row[]),
  ]);
  return {
    account: { id: adAccountId, name: acct.name || adAccountId, currency: acct.currency || "INR", timezone: acct.timezone_name || null },
    pages: pages
      .filter((p) => isId(p.id))
      .map((p) => ({
        id: String(p.id),
        name: String(p.name ?? p.id).slice(0, 200),
        instagram: isId(p.instagram_business_account?.id) ? { id: String(p.instagram_business_account.id), username: p.instagram_business_account.username ?? null } : null,
      })),
    instagram: ig.filter((a) => isId(a.id)).map((a) => ({ id: String(a.id), username: a.username ?? null })),
    pixels: pixels.filter((p) => isId(p.id)).map((p) => ({ id: String(p.id), name: String(p.name ?? p.id).slice(0, 200) })),
  };
}

export type TargetingOption = { id: string; name: string; type: string; path: string[]; audience: number | null };

/** Detailed targeting search (interests, behaviours, demographics) with the ad account's unified targetingsearch. */
export async function searchTargeting(client: MetaClient, adAccountId: string, q: string): Promise<TargetingOption[]> {
  const query = q.trim().slice(0, 100);
  if (query.length < 2) return [];
  let rows: Row[];
  try {
    rows = (await client.graph(`${adAccountId}/targetingsearch`, { q: query, limit: 30 })).data ?? [];
  } catch {
    rows = ((await client.graph("search", { type: "adinterest", q: query, limit: 30 })).data ?? []).map((r: Row) => ({ ...r, type: "interests" }));
  }
  return rows
    .filter((r) => isId(String(r.id)) && typeof r.name === "string")
    .map((r) => ({
      id: String(r.id),
      name: String(r.name).slice(0, 200),
      type: typeof r.type === "string" ? r.type : "interests",
      path: Array.isArray(r.path) ? r.path.map(String).slice(0, 6) : [],
      audience: Number.isFinite(Number(r.audience_size_upper_bound ?? r.audience_size)) ? Number(r.audience_size_upper_bound ?? r.audience_size) : null,
    }));
}

export type LocationOption = { key: string; name: string; type: "country" | "region" | "city"; countryCode: string | null; label: string };

export async function searchLocations(client: MetaClient, q: string): Promise<LocationOption[]> {
  const query = q.trim().slice(0, 100);
  if (query.length < 2) return [];
  const body = await client.graph("search", { type: "adgeolocation", q: query, location_types: ["country", "region", "city"], limit: 20 });
  return ((body.data ?? []) as Row[])
    .filter((r) => ["country", "region", "city"].includes(r.type) && typeof r.key === "string" && typeof r.name === "string")
    .map((r) => ({
      key: String(r.key),
      name: String(r.name).slice(0, 200),
      type: r.type,
      countryCode: typeof r.country_code === "string" ? r.country_code : null,
      label: [r.name, r.type === "city" ? r.region : null, r.country_name].filter(Boolean).join(", ").slice(0, 300),
    }));
}

/**
 * Asks Meta which positions it would use for this objective and goal (GET /ad_campaign_placement), and returns the
 * manually chosen ones it wouldn't, plus its recommendations. Best effort: null when Meta can't answer.
 */
export async function checkPlacementsWithMeta(client: MetaClient, adAccountId: string, input: MetaLaunchInput): Promise<{ unavailable: string[]; recommendations: string[] } | null> {
  const parsed = metaLaunchInput.safeParse(input);
  if (!parsed.success) return null;
  const l = parsed.data;
  try {
    const body = await client.graph("ad_campaign_placement", {
      account_id: digits(adAccountId),
      billing_event: "IMPRESSIONS",
      buying_type: "AUCTION",
      objective: l.campaign.objective,
      optimization_goal: l.adset.optimizationGoal,
      ...(l.adset.pixelId && l.adset.conversionEvent ? { promoted_object: { pixel_id: l.adset.pixelId, custom_event_type: l.adset.conversionEvent } } : {}),
    });
    const data = (Array.isArray(body.data) ? body.data[0] : body) as Row;
    const unavailable: string[] = [];
    if (l.adset.placements.mode === "manual") {
      for (const p of PLACEMENT_PLATFORMS) {
        const effective = data?.[`effective_${p.field}`];
        if (!Array.isArray(effective)) continue;
        for (const pos of l.adset.placements.positions[p.id] ?? []) if (!effective.includes(pos)) unavailable.push(`${p.label}: ${p.positions.find((x) => x.id === pos)?.label ?? pos}`);
      }
    }
    const recommendations = ((data?.recommendations ?? []) as Row[]).map((r) => [r.title, r.message].filter(Boolean).join(": ").slice(0, 300)).filter(Boolean).slice(0, 10);
    return { unavailable, recommendations };
  } catch {
    return null;
  }
}

// ── Identity (Page and Instagram account ads run as) ─────────────────────────────────────────────────────────────

/** The Page (and Instagram account) ads in one linked ad account run as. Each linked ad account has its own. */
export async function saveMetaIdentity(tx: UserTx, subAccountId: string, input: { pageId: string; pageName: string; instagramUserId: string | null; instagramUsername: string | null }, adAccountId?: string | null) {
  if (!isId(input.pageId)) throw new UserFacingError("Pick a Facebook Page.");
  if (input.instagramUserId && !isId(input.instagramUserId)) throw new UserFacingError("Pick an Instagram account.");
  const account = requireMetaAdAccount(await listMetaAdAccounts(tx, subAccountId), adAccountId);
  const rows = await tx
    .update(metaAdAccounts)
    .set({ pageId: input.pageId, pageName: input.pageName.slice(0, 200) || null, instagramUserId: input.instagramUserId, instagramUsername: input.instagramUsername?.slice(0, 100) ?? null })
    .where(and(eq(metaAdAccounts.subAccountId, subAccountId), eq(metaAdAccounts.id, account.id)))
    .returning({ id: metaAdAccounts.id })
    .catch(denied("Only admins can change the Page ads run as."));
  if (!rows.length) throw new UserFacingError("Only admins can change the Page ads run as.");
}

export type MetaAssetRefresh = {
  accounts: AdAccountSummary[];
  /** Whether the chosen linked ad account is still visible to the connection (null: none linked). */
  linkedVisible: boolean | null;
  pages: LaunchIdentity[];
  instagram: { id: string; username: string | null }[];
};

/**
 * "Refresh accounts": lists the ad accounts the connection can see again (skipping the cache), and the Pages and
 * Instagram accounts of one linked ad account (the first when none is asked for), so assets newly added to the
 * business portfolio show up. Linked accounts' names are brought up to date. Needs an admin's session for that (RLS).
 */
export async function refreshMetaAssets(tx: UserTx, subAccountId: string, client: MetaClient, adAccountId?: string | null): Promise<MetaAssetRefresh> {
  const all = await listMetaAdAccounts(tx, subAccountId);
  const chosen = all.length ? requireMetaAdAccount(all, adAccountId) : null;
  const accounts = await listAdAccounts(client, true);
  await syncMetaAdAccountNames(tx, subAccountId, all, accounts).catch(denied("Only admins can refresh Meta accounts."));
  const linked = chosen ? accounts.find((a) => a.id === chosen.adAccountId) : undefined;
  const data = linked ? await launchBuilderData(client, linked.id) : null;
  return { accounts, linkedVisible: chosen ? !!linked : null, pages: data?.pages ?? [], instagram: data?.instagram ?? [] };
}
