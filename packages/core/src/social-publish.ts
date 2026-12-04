import { createHmac } from "node:crypto";
import type { SocialMedia, SocialTargetState, UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { INSTAGRAM_DAILY_LIMIT_FALLBACK } from "./social-client";
import { socialGraphUrl, socialMetaApp } from "./social";

/**
 * The social planner's publisher (docs/SOCIAL.md). The WhatsApp worker on the VM runs runSocialPublishing every 30
 * seconds; "Post now" runs it once for that post. Each pass claims due targets (app.social_publish_claim, locked for
 * 10 minutes so two runners never publish the same one), publishes them with the Page token, and records the result
 * (app.social_target_result), which also works out the post's status and alerts the owner when it failed.
 * Tokens are decrypted only in memory and never logged.
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Fetch = typeof fetch;

export type ClaimedTarget = {
  target_id: string;
  post_id: string;
  agency_id: string;
  sub_account_id: string;
  account_id: string;
  platform: "facebook" | "instagram";
  external_id: string;
  page_id: string;
  account_name: string;
  encrypted_token: string;
  body: string;
  media: SocialMedia[];
  format: "post" | "reel";
  first_comment: string | null;
  attempts: number;
  state: SocialTargetState;
  posted_24h: number;
};

export type PublishOutcome =
  | { outcome: "posted"; externalId: string; permalink: string | null; commentStatus: "posted" | "failed" | null }
  | { outcome: "wait"; delaySeconds: number; state: SocialTargetState; note?: string }
  | { outcome: "retry" | "failed"; error: string; delaySeconds?: number; accountError?: boolean; state?: SocialTargetState };

/** Tries per target before it fails (waits for Meta's processing and Instagram's limit don't count). */
export const SOCIAL_MAX_ATTEMPTS = 4;
const BACKOFF_SECONDS = [60, 300, 900];
/** Give up on a video Meta is still processing after this long. */
const PROCESSING_TIMEOUT_MS = 30 * 60_000;

/** A Graph API error, sorted into what to do about it. */
export class GraphError extends Error {
  constructor(
    message: string,
    readonly kind: "auth" | "rate" | "transient" | "permanent",
    readonly code?: number,
  ) {
    super(message);
  }
}

function classify(status: number, err: { message?: string; code?: number; error_subcode?: number; is_transient?: boolean } | undefined): GraphError {
  const code = err?.code;
  const message = (err?.message || `Facebook returned ${status}`).replace(/access_token=[^&\s]+/g, "access_token=…").slice(0, 400);
  // Messaging rules (outside the 24-hour window, already replied privately…) come back as code 10 / 200 with a
  // 20xxxxx or 25xxxxx subcode: the message can't go, but the token is fine.
  if ((code === 10 || code === 200 || code === 551) && err?.error_subcode && err.error_subcode >= 2_000_000) return new GraphError(message, "permanent", code);
  if (code === 10900 || code === 551) return new GraphError(message, "permanent", code);
  if (code === 190 || code === 102 || code === 10 || (code !== undefined && code >= 200 && code < 300)) {
    return new GraphError(`${message} Reconnect the account in Social planner → Accounts.`, "auth", code);
  }
  if (code === 4 || code === 17 || code === 32 || code === 613 || code === 80001 || code === 80002 || code === 9) return new GraphError(message, "rate", code);
  if (err?.is_transient || code === 1 || code === 2 || status >= 500 || status === 429) return new GraphError(message, "transient", code);
  return new GraphError(message, "permanent", code);
}

/** A small Graph client for one Page token (adds appsecret_proof when the app secret is known). */
export function graphClient(token: string, deps: { fetch?: Fetch; appSecret?: string | null; base?: string } = {}) {
  const f = deps.fetch ?? fetch;
  const base = deps.base ?? socialGraphUrl();
  const proof = deps.appSecret ? createHmac("sha256", deps.appSecret).update(token).digest("hex") : null;
  const auth = () => ({ access_token: token, ...(proof ? { appsecret_proof: proof } : {}) });
  async function call<T>(method: "GET" | "POST", path: string, params: Record<string, string | number | boolean | undefined> = {}, opts: { url?: string; headers?: Record<string, string> } = {}): Promise<T> {
    const clean = Object.fromEntries(Object.entries(params).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)]));
    let res: Response;
    try {
      if (method === "GET") {
        res = await f(`${opts.url ?? `${base}/${path}`}?${new URLSearchParams({ ...clean, ...auth() })}`, { signal: AbortSignal.timeout(30_000) });
      } else {
        res = await f(opts.url ?? `${base}/${path}`, {
          method: "POST",
          headers: { "content-type": "application/x-www-form-urlencoded", ...(opts.headers ?? {}) },
          body: new URLSearchParams(opts.url ? clean : { ...clean, ...auth() }),
          signal: AbortSignal.timeout(60_000),
        });
      }
    } catch (error) {
      throw new GraphError(`Couldn't reach Facebook (${error instanceof Error ? error.name : "network error"}).`, "transient");
    }
    const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number; error_subcode?: number; is_transient?: boolean } };
    if (!res.ok || (data as { error?: unknown }).error) throw classify(res.status, data.error);
    return data;
  }
  return {
    get: <T>(path: string, params?: Record<string, string | number | boolean | undefined>) => call<T>("GET", path, params),
    post: <T>(path: string, params?: Record<string, string | number | boolean | undefined>) => call<T>("POST", path, params),
    /** Facebook's resumable upload host (Reels): the Page token goes in the Authorization header. */
    upload: <T>(url: string, headers: Record<string, string>) => call<T>("POST", "", {}, { url, headers: { Authorization: `OAuth ${token}`, ...headers } }),
  };
}
type Graph = ReturnType<typeof graphClient>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ── Facebook ─────────────────────────────────────────────────────────────────────────────────────────────────────

async function publishFacebook(g: Graph, t: ClaimedTarget): Promise<{ id: string; permalink: string | null; commentOn: string }> {
  const page = t.page_id;
  const images = t.media.filter((m) => m.kind === "image");
  const video = t.media.find((m) => m.kind === "video");
  if (t.format === "reel" && video) {
    const start = await g.post<{ video_id: string; upload_url?: string }>(`${page}/video_reels`, { upload_phase: "start" });
    const uploadUrl = start.upload_url && start.upload_url.startsWith("https://rupload.facebook.com/") ? start.upload_url : `https://rupload.facebook.com/video-upload/${socialGraphUrl().split("/").pop()}/${start.video_id}`;
    await g.upload(uploadUrl, { file_url: video.url });
    await g.post(`${page}/video_reels`, { upload_phase: "finish", video_id: start.video_id, video_state: "PUBLISHED", description: t.body || undefined });
    return { id: start.video_id, permalink: `https://www.facebook.com/reel/${start.video_id}`, commentOn: start.video_id };
  }
  if (video) {
    const r = await g.post<{ id: string }>(`${page}/videos`, { file_url: video.url, description: t.body || undefined });
    return { id: r.id, permalink: `https://www.facebook.com/${page}/videos/${r.id}`, commentOn: r.id };
  }
  let postId: string;
  if (images.length === 1) {
    const r = await g.post<{ id: string; post_id?: string }>(`${page}/photos`, { url: images[0]!.url, caption: t.body || undefined, published: true });
    postId = r.post_id ?? r.id;
  } else if (images.length > 1) {
    const ids: string[] = [];
    for (const img of images) ids.push((await g.post<{ id: string }>(`${page}/photos`, { url: img.url, published: false })).id);
    const r = await g.post<{ id: string }>(`${page}/feed`, { message: t.body || undefined, attached_media: JSON.stringify(ids.map((media_fbid) => ({ media_fbid }))) });
    postId = r.id;
  } else {
    postId = (await g.post<{ id: string }>(`${page}/feed`, { message: t.body })).id;
  }
  const link = await g.get<{ permalink_url?: string }>(postId, { fields: "permalink_url" }).catch(() => null);
  return { id: postId, permalink: link?.permalink_url ?? null, commentOn: postId };
}

// ── Instagram ────────────────────────────────────────────────────────────────────────────────────────────────────

type ContainerStatus = { status_code?: "EXPIRED" | "ERROR" | "FINISHED" | "IN_PROGRESS" | "PUBLISHED"; status?: string };

async function containerStatus(g: Graph, id: string) {
  return g.get<ContainerStatus>(id, { fields: "status_code,status" });
}

/**
 * Instagram is two steps: make a container (Meta fetches the file), wait until it's FINISHED, then publish it. Videos
 * take a while, so the container's id is kept in the target's state and the next pass carries on ("wait").
 */
async function publishInstagram(g: Graph, t: ClaimedTarget, state: SocialTargetState, now: Date): Promise<PublishOutcome | { id: string; permalink: string | null; commentOn: string }> {
  const ig = t.external_id;
  const waitingFor = () => (state.waitingSince ? now.getTime() - new Date(state.waitingSince).getTime() : 0);
  const wait = (delaySeconds: number): PublishOutcome => {
    if (waitingFor() > PROCESSING_TIMEOUT_MS) return { outcome: "failed", error: "Instagram took too long to process the video. Try a shorter or smaller MP4 (H.264, AAC)." };
    return { outcome: "wait", delaySeconds, state: { ...state, waitingSince: state.waitingSince ?? now.toISOString() } };
  };

  // Instagram's 24-hour publishing limit: check before making anything; over it, wait an hour (not a failure).
  if (!state.containerId) {
    const quota = await g.get<{ data?: { quota_usage?: number; config?: { quota_total?: number } }[] }>(`${ig}/content_publishing_limit`, { fields: "config,quota_usage" }).catch(() => null);
    const used = quota?.data?.[0]?.quota_usage;
    const total = quota?.data?.[0]?.config?.quota_total;
    const over = typeof used === "number" && typeof total === "number" ? used >= total : t.posted_24h >= INSTAGRAM_DAILY_LIMIT_FALLBACK;
    if (over) return { outcome: "wait", delaySeconds: 3600, state, note: "Instagram's limit of posts per 24 hours is reached; this one goes out when there's room." };
  }

  const caption = t.body || undefined;
  if (!state.containerId) {
    if (t.media.length > 1) {
      if (!state.children?.length) {
        const children: string[] = [];
        for (const m of t.media) {
          const c = await g.post<{ id: string }>(`${ig}/media`, m.kind === "video" ? { media_type: "VIDEO", video_url: m.url, is_carousel_item: true } : { image_url: m.url, is_carousel_item: true });
          children.push(c.id);
        }
        state.children = children;
        if (t.media.some((m) => m.kind === "video")) return wait(20);
      }
      for (const [i, child] of (state.children ?? []).entries()) {
        if (t.media[i]?.kind !== "video") continue;
        const s = await containerStatus(g, child);
        if (s.status_code === "ERROR" || s.status_code === "EXPIRED") return { outcome: "failed", error: `Instagram couldn't use a video in the carousel${s.status ? ` (${s.status})` : ""}.` };
        if (s.status_code !== "FINISHED") return wait(20);
      }
      state.containerId = (await g.post<{ id: string }>(`${ig}/media`, { media_type: "CAROUSEL", children: (state.children ?? []).join(","), caption })).id;
    } else {
      const m = t.media[0];
      if (!m) return { outcome: "failed", error: "Instagram needs an image or a video." };
      // Feed videos are published as Reels (also shown in the feed).
      state.containerId = (
        await g.post<{ id: string }>(`${ig}/media`, m.kind === "video" ? { media_type: "REELS", video_url: m.url, caption, share_to_feed: true } : { image_url: m.url, caption })
      ).id;
      if (m.kind === "video") return wait(30);
    }
  }

  // Images are usually ready at once; look a couple of times before handing over to the next pass.
  for (let i = 0; ; i++) {
    const s = await containerStatus(g, state.containerId);
    if (s.status_code === "FINISHED" || s.status_code === "PUBLISHED") break;
    if (s.status_code === "ERROR" || s.status_code === "EXPIRED") {
      return { outcome: "failed", error: `Instagram couldn't process the media${s.status ? ` (${s.status})` : ""}. Check the format: JPEG / PNG images, or MP4 (H.264, AAC) videos.` };
    }
    if (i >= 2 || t.media.some((x) => x.kind === "video")) return wait(30);
    await sleep(2000);
  }
  const published = await g.post<{ id: string }>(`${ig}/media_publish`, { creation_id: state.containerId });
  const link = await g.get<{ permalink?: string }>(published.id, { fields: "permalink" }).catch(() => null);
  return { id: published.id, permalink: link?.permalink ?? null, commentOn: published.id };
}

// ── One target ───────────────────────────────────────────────────────────────────────────────────────────────────

/** Publishes one claimed target and says what happened (never throws). */
export async function publishSocialTarget(t: ClaimedTarget, deps: { fetch?: Fetch; appSecret?: string | null; now?: Date; decrypt?: (s: string) => string } = {}): Promise<PublishOutcome> {
  const now = deps.now ?? new Date();
  let token: string;
  try {
    token = (deps.decrypt ?? decryptSecret)(t.encrypted_token);
  } catch {
    return { outcome: "failed", error: "The account's saved token can't be read. Reconnect it in Social planner → Accounts.", accountError: true };
  }
  const g = graphClient(token, { fetch: deps.fetch, appSecret: deps.appSecret === undefined ? (socialMetaApp()?.appSecret ?? null) : deps.appSecret });
  // Instagram fills this in as it goes (container ids), so a retry carries on instead of starting again.
  const state: SocialTargetState = { ...(t.state ?? {}) };
  try {
    const r = t.platform === "facebook" ? await publishFacebook(g, t) : await publishInstagram(g, t, state, now);
    if ("outcome" in r) return r;
    let commentStatus: "posted" | "failed" | null = null;
    if (t.first_comment?.trim()) {
      // A failed first comment doesn't fail the post (it's already live).
      commentStatus = await g
        .post(`${r.commentOn}/comments`, { message: t.first_comment.trim() })
        .then(() => "posted" as const)
        .catch(() => "failed" as const);
    }
    return { outcome: "posted", externalId: r.id, permalink: r.permalink, commentStatus };
  } catch (error) {
    const e = error instanceof GraphError ? error : new GraphError(error instanceof Error ? error.message.slice(0, 300) : "Publishing failed.", "transient");
    if (e.kind === "auth") return { outcome: "failed", error: e.message, accountError: true };
    if (e.kind === "permanent") return { outcome: "failed", error: e.message };
    const tried = t.attempts + 1;
    if (tried >= SOCIAL_MAX_ATTEMPTS) return { outcome: "failed", error: e.message };
    const delay = (BACKOFF_SECONDS[t.attempts] ?? 900) * (e.kind === "rate" ? 2 : 1);
    // Keep what was made so far (an Instagram container) so the retry doesn't make it again.
    return { outcome: "retry", error: e.message, delaySeconds: delay, state };
  }
}

// ── The pass ─────────────────────────────────────────────────────────────────────────────────────────────────────

export async function recordSocialOutcome(run: Run, t: ClaimedTarget, r: PublishOutcome) {
  const [row] = await run((tx) =>
    tx.execute<{ status: string | null }>(sql`select app.social_target_result(
      ${t.target_id}::uuid, ${r.outcome}::text,
      ${r.outcome === "retry" || r.outcome === "failed" ? r.error : r.outcome === "wait" ? (r.note ?? null) : null}::text,
      ${r.outcome === "posted" ? r.externalId : null}::text,
      ${r.outcome === "posted" ? r.permalink : null}::text,
      ${r.outcome === "wait" || r.outcome === "retry" ? JSON.stringify(r.state ?? t.state ?? {}) : null}::jsonb,
      ${r.outcome === "wait" || r.outcome === "retry" ? (r.delaySeconds ?? 60) : null}::int,
      ${r.outcome === "posted" ? r.commentStatus : null}::text,
      ${r.outcome === "failed" && !!r.accountError}::boolean) as status`),
  );
  return row?.status ?? null;
}

/**
 * One publishing pass: claims up to `limit` due targets and publishes them one by one. `postId`: only that post
 * ("Post now"). Returns counts by outcome.
 */
export async function runSocialPublishing(run: Run, opts: { limit?: number; postId?: string; fetch?: Fetch; appSecret?: string | null; now?: Date; decrypt?: (s: string) => string } = {}) {
  const claimed = await run((tx) => tx.execute<ClaimedTarget>(sql`select * from app.social_publish_claim(${opts.limit ?? 10}::int, ${opts.postId ?? null}::uuid)`));
  const counts = { claimed: claimed.length, posted: 0, waiting: 0, retrying: 0, failed: 0 };
  for (const t of claimed) {
    const r = await publishSocialTarget(t, opts);
    try {
      await recordSocialOutcome(run, t, r);
    } catch (error) {
      // The lock runs out after 10 minutes and the next pass picks it up again.
      console.error("social: couldn't record a result", t.target_id, error instanceof Error ? error.message : "error");
      continue;
    }
    if (r.outcome === "posted") counts.posted++;
    else if (r.outcome === "wait") counts.waiting++;
    else if (r.outcome === "retry") counts.retrying++;
    else counts.failed++;
    if (r.outcome !== "posted" && r.outcome !== "wait") console.error("social: publish", r.outcome, t.platform, t.target_id, r.error);
  }
  return counts;
}

/** "Post now": publishes what it can of this post straight away; anything slower (videos) carries on in the worker. */
export async function publishSocialPostNow(run: Run, postId: string, opts: { fetch?: Fetch; appSecret?: string | null } = {}) {
  return runSocialPublishing(run, { ...opts, postId, limit: 30 });
}
