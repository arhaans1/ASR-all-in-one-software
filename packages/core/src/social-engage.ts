import { createHmac, timingSafeEqual } from "node:crypto";
import { socialAccounts, socialComments, socialIdentities, socialPosts, socialPostTargets, type SocialInsights, type UserTx } from "@asr/db";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { decryptSecret } from "./ai";
import { socialMetaApp } from "./social";
import { GraphError, graphClient } from "./social-publish";
import { parseLeadgenWebhook, recordLeadEvent, socialLeadsEnabled } from "./social-leads";
import { reportWindow, type ReportRange } from "./report-window";

/**
 * Social planner, stage 2 (docs/SOCIAL.md): Facebook Page and Instagram comments and DMs in Conversations, replies
 * from the inbox and from workflows (public replies, private replies within 7 days and once per comment, DMs only
 * inside the 24-hour window), and insights. Meta's webhooks come in at /api/social/meta/webhook (signed with the app
 * secret); everything that touches tokens runs as app_service and never logs a token.
 */

type Run = <T>(fn: (tx: UserTx) => Promise<T>) => Promise<T>;
type Fetch = typeof fetch;
export type SocialDeps = { fetch?: Fetch; appSecret?: string | null; decrypt?: (s: string) => string; base?: string };

const proofSecret = (deps: SocialDeps) => (deps.appSecret === undefined ? socialMetaApp()?.appSecret ?? null : deps.appSecret);
const graphFor = (sealed: string, deps: SocialDeps) => graphClient((deps.decrypt ?? decryptSecret)(sealed), { fetch: deps.fetch, appSecret: proofSecret(deps), base: deps.base });
const safeError = (e: unknown) => (e instanceof Error ? e.message : "error").replace(/access_token=[^&\s]+/g, "access_token=…").slice(0, 300);

/** Page webhook fields the app subscribes each Page to (Instagram's fields are set on the app itself; see docs). */
export const SOCIAL_PAGE_WEBHOOK_FIELDS = ["feed", "messages"] as const;
/** The fields each Page is subscribed to: plus "leadgen" (Facebook lead forms) when SOCIAL_META_LEADS=1. */
export const socialPageWebhookFields = (env: Record<string, string | undefined> = process.env): string[] =>
  socialLeadsEnabled(env) ? [...SOCIAL_PAGE_WEBHOOK_FIELDS, "leadgen"] : [...SOCIAL_PAGE_WEBHOOK_FIELDS];
/** Meta's limits on text. */
export const SOCIAL_TEXT_LIMITS = { facebookComment: 8000, instagramComment: 2200, facebookDm: 2000, instagramDm: 1000 } as const;
export const socialTextLimit = (platform: "facebook" | "instagram", kind: "comment_reply" | "private_reply" | "dm") =>
  kind === "comment_reply" ? (platform === "facebook" ? SOCIAL_TEXT_LIMITS.facebookComment : SOCIAL_TEXT_LIMITS.instagramComment) : platform === "facebook" ? SOCIAL_TEXT_LIMITS.facebookDm : SOCIAL_TEXT_LIMITS.instagramDm;

// ── Webhook verification ─────────────────────────────────────────────────────────────────────────────────────────

const sameText = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Meta's subscription check (GET): hub.mode=subscribe and hub.verify_token = SOCIAL_META_VERIFY_TOKEN. */
export function socialWebhookChallenge(mode: string | null, token: string | null, env: Record<string, string | undefined> = process.env): boolean {
  const expected = env.SOCIAL_META_VERIFY_TOKEN;
  return !!expected && mode === "subscribe" && !!token && sameText(token, expected);
}

/** X-Hub-Signature-256: "sha256=" + HMAC-SHA256 of the raw body with the app secret. */
export function verifySocialSignature(raw: string, header: string | null, secret: string): boolean {
  if (!header?.startsWith("sha256=") || !secret) return false;
  const expected = createHmac("sha256", secret).update(raw, "utf8").digest("hex");
  return sameText(header.slice(7).toLowerCase(), expected);
}

// ── Parsing ──────────────────────────────────────────────────────────────────────────────────────────────────────

export type SocialInboundEvent = {
  platform: "facebook" | "instagram";
  /** The Page id ("page" webhooks) or the Instagram account id ("instagram" webhooks). */
  entryId: string;
  kind: "comment" | "dm" | "story_reply" | "story_mention";
  userId: string;
  name: string | null;
  username: string | null;
  text: string;
  mid: string | null;
  commentId: string | null;
  postId: string | null;
  parentId: string | null;
  permalink: string | null;
  mediaUrl: string | null;
  at: string;
};

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, 200) : []);
const str = (v: unknown): string | null => (typeof v === "string" ? v : typeof v === "number" && Number.isFinite(v) ? String(v) : null);
const digits = (v: unknown) => {
  const s = str(v);
  return s && /^\d{1,40}$/.test(s) ? s : null;
};
const https = (v: unknown) => {
  const s = str(v);
  return s && /^https:\/\//.test(s) && s.length <= 1500 ? s : null;
};
/** Meta sends seconds in feed changes and milliseconds in messaging. */
const when = (v: unknown, fallback: Date) => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d+$/.test(v) ? Number(v) : NaN;
  if (Number.isFinite(n) && n > 0) return new Date(n > 1e12 ? n : n * 1000).toISOString();
  if (typeof v === "string" && !Number.isNaN(Date.parse(v))) return new Date(v).toISOString();
  return fallback.toISOString();
};

/**
 * The comments, DMs, story replies and story mentions in one webhook delivery. Echoes (our own sends), deleted
 * messages, reads, deliveries, edits and removals are left out; so are our own comments (checked again in SQL).
 */
export function parseSocialWebhook(body: unknown, now = new Date()): SocialInboundEvent[] {
  const b = obj(body);
  const platform = b?.object === "page" ? "facebook" : b?.object === "instagram" ? "instagram" : null;
  if (!b || !platform) return [];
  const out: SocialInboundEvent[] = [];
  for (const e of arr(b.entry)) {
    const entry = obj(e);
    const entryId = digits(entry?.id);
    if (!entry || !entryId) continue;
    for (const ch of arr(entry.changes)) {
      const change = obj(ch);
      const v = obj(change?.value);
      if (!change || !v) continue;
      if (platform === "facebook" && change.field === "feed" && v.item === "comment" && v.verb === "add") {
        const from = obj(v.from);
        const userId = digits(from?.id);
        const commentId = str(v.comment_id);
        if (!userId || !commentId || userId === entryId) continue;
        const postId = str(v.post_id);
        const parent = str(v.parent_id);
        out.push({
          platform, entryId, kind: "comment", userId, name: str(from?.name)?.slice(0, 200) ?? null, username: null,
          text: (str(v.message) ?? "").slice(0, 10_000), mid: null, commentId, postId, parentId: parent && parent !== postId ? parent : null,
          permalink: https(obj(v.post)?.permalink_url), mediaUrl: https(v.photo), at: when(v.created_time, now),
        });
      } else if (platform === "instagram" && change.field === "comments") {
        const from = obj(v.from);
        const userId = digits(from?.id);
        const commentId = str(v.id);
        if (!userId || !commentId || userId === entryId) continue;
        out.push({
          platform, entryId, kind: "comment", userId, name: null, username: str(from?.username)?.slice(0, 100) ?? null,
          text: (str(v.text) ?? "").slice(0, 10_000), mid: null, commentId, postId: str(obj(v.media)?.id), parentId: str(v.parent_id),
          permalink: null, mediaUrl: null, at: when(entry.time, now),
        });
      }
    }
    for (const m of arr(entry.messaging)) {
      const ev = obj(m);
      const msg = obj(ev?.message);
      const userId = digits(obj(ev?.sender)?.id);
      if (!ev || !msg || !userId || msg.is_echo === true || msg.is_deleted === true || userId === entryId) continue;
      const mid = str(msg.mid);
      if (!mid) continue;
      const story = obj(obj(msg.reply_to)?.story);
      const attachments = arr(msg.attachments).map(obj).filter((a): a is Obj => !!a);
      const mention = attachments.find((a) => a.type === "story_mention");
      const kind = platform === "instagram" && story ? "story_reply" : platform === "instagram" && mention ? "story_mention" : "dm";
      out.push({
        platform, entryId, kind, userId, name: null, username: null, text: (str(msg.text) ?? "").slice(0, 10_000), mid,
        commentId: null, postId: null, parentId: null, permalink: null,
        mediaUrl: https(story?.url) ?? https(obj(mention?.payload)?.url) ?? https(obj(attachments[0]?.payload)?.url),
        at: when(ev.timestamp, now),
      });
    }
  }
  return out;
}

// ── Recording ────────────────────────────────────────────────────────────────────────────────────────────────────

type RouteRow = { account_id: string; agency_id: string; sub_account_id: string; platform: "facebook" | "instagram"; external_id: string; page_id: string; encrypted_token: string };

/** The person's name for a DM (Meta sends only their id): Messenger profile or Instagram name / username. Best effort. */
async function lookupProfile(route: RouteRow, userId: string, deps: SocialDeps): Promise<{ name: string | null; username: string | null }> {
  try {
    const g = graphFor(route.encrypted_token, deps);
    const fields = route.platform === "facebook" ? "first_name,last_name,name" : "name,username";
    const p = await Promise.race([
      g.get<{ name?: string; first_name?: string; last_name?: string; username?: string }>(userId, { fields }),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timeout")), 5_000)),
    ]);
    const name = p.name || [p.first_name, p.last_name].filter(Boolean).join(" ") || null;
    return { name: name?.slice(0, 200) ?? null, username: p.username?.slice(0, 100) ?? null };
  } catch {
    return { name: null, username: null };
  }
}

export async function recordSocialEvent(run: Run, ev: SocialInboundEvent, deps: SocialDeps = {}): Promise<number> {
  const routes = await run((tx) => tx.execute<RouteRow>(sql`select * from app.social_route(${ev.platform}, ${ev.entryId})`));
  let recorded = 0;
  for (const route of routes) {
    let { name, username } = ev;
    if (ev.kind !== "comment" && !name && !username) {
      const [known] = await run((tx) => tx.execute<{ n: string | null }>(sql`select app.social_identity_name(${route.account_id}::uuid, ${ev.userId}) as n`));
      if (known?.n == null) ({ name, username } = await lookupProfile(route, ev.userId, deps));
    }
    const payload = {
      kind: ev.kind, user_id: ev.userId, name, username, text: ev.text, mid: ev.mid, comment_id: ev.commentId, post_id: ev.postId,
      parent_id: ev.parentId, permalink: ev.permalink, media_url: ev.mediaUrl, at: ev.at,
    };
    const [row] = await run((tx) => tx.execute<{ r: { message_id?: string } | null }>(sql`select app.social_record_inbound(${route.account_id}::uuid, ${JSON.stringify(payload)}::jsonb) as r`));
    if (row?.r?.message_id) recorded += 1;
  }
  return recorded;
}

/**
 * A webhook delivery: checks X-Hub-Signature-256 with the app secret, then records each event for every client account
 * that connected that Page / Instagram account. False when the signature is wrong (or the app isn't set up).
 */
export async function handleSocialWebhook(run: Run, raw: string, signature: string | null, deps: SocialDeps = {}): Promise<{ ok: boolean; recorded: number }> {
  const secret = deps.appSecret ?? socialMetaApp()?.appSecret ?? null;
  if (!secret || !verifySocialSignature(raw, signature, secret)) return { ok: false, recorded: 0 };
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    return { ok: true, recorded: 0 };
  }
  let recorded = 0;
  for (const ev of parseSocialWebhook(body)) {
    try {
      recorded += await recordSocialEvent(run, ev, { ...deps, appSecret: secret });
    } catch (error) {
      console.error("social webhook: couldn't record an event", safeError(error));
    }
  }
  if (socialLeadsEnabled()) {
    for (const ev of parseLeadgenWebhook(body)) recorded += await recordLeadEvent(run, ev, { ...deps, appSecret: secret });
  }
  return { ok: true, recorded };
}

// ── Sending ──────────────────────────────────────────────────────────────────────────────────────────────────────

type SendContext = {
  ok?: boolean;
  gone?: boolean;
  error?: string;
  kind: "comment_reply" | "private_reply" | "dm";
  platform: "facebook" | "instagram";
  page_id: string;
  token: string;
  comment_external_id?: string;
  recipient_id?: string;
  tries: number;
  body: string;
};

/**
 * Sends one queued Facebook / Instagram message (run withService): a public reply under a comment, a private reply
 * (a DM answering a comment) or a DM. app.social_send_context checks Meta's rules first. Busy / rate-limited: stays
 * queued and the every-minute pass retries it ("queued"). Never throws.
 */
export async function deliverSocialMessage(tx: UserTx, messageId: string, deps: SocialDeps = {}): Promise<"sent" | "queued" | "failed" | "skipped"> {
  const result = async (outcome: "sent" | "retry" | "failed", providerId: string | null, recipientId: string | null, error: string | null, delay: number | null, accountError: boolean) => {
    const [r] = await tx.execute<{ o: string | null }>(
      sql`select app.social_send_result(${messageId}::uuid, ${outcome}, ${providerId}, ${recipientId}, ${error}, ${delay}, ${accountError}) as o`,
    );
    return r?.o ?? null;
  };
  try {
    const [row] = await tx.execute<{ c: SendContext | null }>(sql`select app.social_send_context(${messageId}::uuid) as c`);
    const c = row?.c;
    if (!c || c.gone) return "skipped";
    if (!c.ok) {
      await result("failed", null, null, c.error ?? "Couldn't send.", null, false);
      return "failed";
    }
    const g = graphFor(c.token, deps);
    const text = c.body.slice(0, socialTextLimit(c.platform, c.kind));
    try {
      if (c.kind === "comment_reply") {
        const r = await g.post<{ id?: string }>(c.platform === "facebook" ? `${c.comment_external_id}/comments` : `${c.comment_external_id}/replies`, { message: text });
        await result("sent", r.id ?? null, null, null, null, false);
      } else {
        const recipient = c.kind === "private_reply" ? { comment_id: c.comment_external_id } : { id: c.recipient_id };
        const r = await g.post<{ message_id?: string; recipient_id?: string }>(`${c.page_id}/messages`, {
          recipient: JSON.stringify(recipient),
          message: JSON.stringify({ text }),
          ...(c.platform === "facebook" ? { messaging_type: "RESPONSE" } : {}),
        });
        await result("sent", r.message_id ?? null, r.recipient_id ?? null, null, null, false);
      }
      return "sent";
    } catch (error) {
      const ge = error instanceof GraphError ? error : new GraphError("Couldn't send.", "transient");
      const retry = ge.kind === "rate" || ge.kind === "transient";
      const delay = (ge.kind === "rate" ? 300 : 60) * 2 ** Math.min(c.tries, 3);
      const o = await result(retry ? "retry" : "failed", null, null, ge.message, delay, ge.kind === "auth");
      return o === "retry" ? "queued" : "failed";
    }
  } catch (error) {
    console.error("social send failed", safeError(error));
    await result("failed", null, null, "Couldn't send.", null, false).catch(() => null);
    return "failed";
  }
}

/** The every-minute pass (tick and worker): queued Facebook / Instagram messages whose retry time has come. */
export async function runSocialOutbox(run: Run, deps: SocialDeps = {}, limit = 20) {
  const due = await run((tx) => tx.execute<{ social_outbox_due: string }>(sql`select * from app.social_outbox_due(${limit})`));
  const out = { claimed: due.length, sent: 0, queued: 0, failed: 0 };
  for (const row of due) {
    const r = await run((tx) => deliverSocialMessage(tx, row.social_outbox_due, deps));
    if (r === "sent") out.sent += 1;
    else if (r === "queued") out.queued += 1;
    else if (r === "failed") out.failed += 1;
  }
  return out;
}

// ── Webhook subscriptions ────────────────────────────────────────────────────────────────────────────────────────

/**
 * Subscribes Pages to the app's webhooks (comments and messages; their Instagram accounts come with them) and records
 * the result on the accounts. `pages`: fresh tokens from connecting; otherwise the account's stored tokens.
 */
export async function subscribeSocialWebhooks(run: Run, subAccountId: string, opts: SocialDeps & { pages?: { pageId: string; token: string }[]; accountIds?: string[] } = {}) {
  let pages = opts.pages;
  if (!pages) {
    const rows = await run((tx) => tx.execute<{ page_id: string; encrypted_token: string }>(sql`select * from app.social_account_tokens(${subAccountId}::uuid, ${opts.accountIds ? sql`${`{${opts.accountIds.join(",")}}`}::uuid[]` : sql`null`})`));
    const seen = new Map<string, string>();
    for (const r of rows) if (!seen.has(r.page_id)) seen.set(r.page_id, (opts.decrypt ?? decryptSecret)(r.encrypted_token));
    pages = [...seen].map(([pageId, token]) => ({ pageId, token }));
  }
  const result = { on: 0, failed: 0, errors: [] as string[] };
  for (const p of pages) {
    let error: string | null = null;
    try {
      await graphClient(p.token, { fetch: opts.fetch, appSecret: proofSecret(opts), base: opts.base }).post(`${p.pageId}/subscribed_apps`, { subscribed_fields: socialPageWebhookFields().join(",") });
    } catch (e) {
      error = e instanceof GraphError ? e.message : "Couldn't turn on comments and messages.";
    }
    await run((tx) => tx.execute(sql`select app.social_webhooks_result(${subAccountId}::uuid, ${p.pageId}, ${error})`));
    if (error) {
      result.failed += 1;
      result.errors.push(error);
    } else result.on += 1;
  }
  return result;
}

// ── Insights ─────────────────────────────────────────────────────────────────────────────────────────────────────

type MetricRow = { name?: string; values?: { value?: unknown }[]; total_value?: { value?: unknown } };
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
type Graph = ReturnType<typeof graphClient>;

/** Reads insight metrics; metrics Meta refuses (invalid for this post or retired) are tried one by one and left out. */
async function readMetrics(g: Graph, path: string, metrics: string[]): Promise<{ values: Record<string, number>; unavailable: string[] }> {
  const parse = (rows: MetricRow[] | undefined) => {
    const values: Record<string, number> = {};
    for (const r of rows ?? []) {
      const v = num(r.values?.[0]?.value) ?? num(r.total_value?.value);
      if (r.name && v !== null) values[r.name] = v;
    }
    return values;
  };
  try {
    const r = await g.get<{ data?: MetricRow[] }>(path, { metric: metrics.join(",") });
    return { values: parse(r.data), unavailable: metrics.filter((m) => !(m in parse(r.data))) };
  } catch (error) {
    if (!(error instanceof GraphError) || error.kind !== "permanent" || metrics.length === 1) {
      if (error instanceof GraphError && error.kind === "permanent") return { values: {}, unavailable: metrics };
      throw error;
    }
  }
  const values: Record<string, number> = {};
  const unavailable: string[] = [];
  for (const m of metrics) {
    const one = await readMetrics(g, path, [m]);
    Object.assign(values, one.values);
    unavailable.push(...one.unavailable);
  }
  return { values, unavailable };
}
async function readFields<T>(g: Graph, id: string, fields: string): Promise<T | null> {
  try {
    return await g.get<T>(id, { fields });
  } catch (error) {
    if (error instanceof GraphError && error.kind === "permanent") return null;
    throw error;
  }
}
const sum = (...xs: (number | null | undefined)[]) => (xs.some((x) => typeof x === "number") ? xs.reduce<number>((a, x) => a + (x ?? 0), 0) : null);

/** One published post's numbers, as far as Meta reports them for that kind of post. */
export async function fetchSocialInsights(g: Graph, platform: "facebook" | "instagram", id: string): Promise<SocialInsights> {
  if (platform === "instagram") {
    const [m, f] = await Promise.all([
      readMetrics(g, `${id}/insights`, ["reach", "views", "likes", "comments", "shares", "saved", "total_interactions"]),
      readFields<{ like_count?: number; comments_count?: number }>(g, id, "like_count,comments_count"),
    ]);
    const v = m.values;
    const likes = v.likes ?? num(f?.like_count);
    const comments = v.comments ?? num(f?.comments_count);
    const out: SocialInsights = { reach: v.reach ?? null, impressions: v.views ?? null, likes, comments, shares: v.shares ?? null, saves: v.saved ?? null, clicks: null };
    out.engagement = v.total_interactions ?? sum(likes, comments, v.shares, v.saved);
    out.unavailable = (["reach", "impressions"] as const).filter((k) => out[k] === null);
    return out;
  }
  // Facebook: "<page>_<post>" for feed posts and photos; a bare id for videos and Reels.
  if (id.includes("_")) {
    const [m, f] = await Promise.all([
      readMetrics(g, `${id}/insights`, ["post_impressions_unique", "post_impressions", "post_clicks", "post_total_media_view_unique", "post_media_view"]),
      readFields<{ shares?: { count?: number }; comments?: { summary?: { total_count?: number } }; reactions?: { summary?: { total_count?: number } } }>(
        g, id, "shares,comments.summary(true).limit(0),reactions.summary(true).limit(0)",
      ),
    ]);
    const v = m.values;
    const likes = num(f?.reactions?.summary?.total_count);
    const comments = num(f?.comments?.summary?.total_count);
    const shares = num(f?.shares?.count) ?? (f ? 0 : null);
    const out: SocialInsights = {
      reach: v.post_impressions_unique ?? v.post_total_media_view_unique ?? null,
      impressions: v.post_impressions ?? v.post_media_view ?? null,
      likes, comments, shares, saves: null, clicks: v.post_clicks ?? null,
      engagement: sum(likes, comments, shares),
    };
    out.unavailable = (["reach", "impressions"] as const).filter((k) => out[k] === null);
    return out;
  }
  const [m, f] = await Promise.all([
    readMetrics(g, `${id}/video_insights`, ["total_video_impressions_unique", "total_video_impressions", "post_impressions_unique", "blue_reels_play_count"]),
    readFields<{ comments?: { summary?: { total_count?: number } }; likes?: { summary?: { total_count?: number } } }>(g, id, "comments.summary(true).limit(0),likes.summary(true).limit(0)"),
  ]);
  const v = m.values;
  const likes = num(f?.likes?.summary?.total_count);
  const comments = num(f?.comments?.summary?.total_count);
  const out: SocialInsights = {
    reach: v.total_video_impressions_unique ?? v.post_impressions_unique ?? null,
    impressions: v.total_video_impressions ?? v.blue_reels_play_count ?? null,
    likes, comments, shares: null, saves: null, clicks: null,
    engagement: sum(likes, comments),
  };
  out.unavailable = (["reach", "impressions"] as const).filter((k) => out[k] === null);
  return out;
}

type InsightsDue = { target_id: string; platform: "facebook" | "instagram"; post_external_id: string; page_id: string; encrypted_token: string; insights: SocialInsights | null };
type FollowersDue = { account_id: string; platform: "facebook" | "instagram"; external_id: string; page_id: string; encrypted_token: string };

/**
 * Refreshes due insights (tick and worker, as app_service): published posts' numbers and accounts' follower counts.
 * A rate limit stops the pass (the claimed rows wait for their next turn); a dead token marks the account Reconnect.
 * `postId`: just that post ("Refresh" on the post page). `subAccountId`: that account's follower counts.
 */
export async function runSocialInsights(run: Run, opts: SocialDeps & { limit?: number; postId?: string; subAccountId?: string; followers?: boolean } = {}) {
  const out = { posts: 0, accounts: 0, failed: 0, rateLimited: false };
  const targets = await run((tx) => tx.execute<InsightsDue>(sql`select * from app.social_insights_due(${opts.limit ?? 10}, ${opts.postId ?? null}::uuid)`));
  for (const t of targets) {
    if (out.rateLimited) break;
    try {
      const insights = await fetchSocialInsights(graphFor(t.encrypted_token, opts), t.platform, t.post_external_id);
      await run((tx) => tx.execute(sql`select app.social_insights_save(${t.target_id}::uuid, ${JSON.stringify(insights)}::jsonb, false)`));
      out.posts += 1;
    } catch (error) {
      out.failed += 1;
      const ge = error instanceof GraphError ? error : null;
      if (ge?.kind === "rate") out.rateLimited = true;
      const kept = { ...(t.insights ?? {}), error: ge?.message.slice(0, 300) ?? "Couldn't read the numbers." };
      await run((tx) => tx.execute(sql`select app.social_insights_save(${t.target_id}::uuid, ${JSON.stringify(kept)}::jsonb, ${ge?.kind === "auth"})`));
    }
  }
  if (opts.followers === false || out.rateLimited) return out;
  const accounts = await run((tx) => tx.execute<FollowersDue>(sql`select * from app.social_followers_due(${opts.limit ?? 10}, ${opts.subAccountId ?? null}::uuid)`));
  for (const a of accounts) {
    try {
      const g = graphFor(a.encrypted_token, opts);
      const r = await g.get<{ followers_count?: number; fan_count?: number }>(a.external_id, { fields: a.platform === "facebook" ? "followers_count,fan_count" : "followers_count" });
      const count = num(r.followers_count) ?? num(r.fan_count);
      await run((tx) => tx.execute(sql`select app.social_followers_save(${a.account_id}::uuid, ${count ?? -1})`));
      out.accounts += 1;
    } catch (error) {
      out.failed += 1;
      if (error instanceof GraphError && error.kind === "rate") break;
    }
  }
  return out;
}

// ── For people (RLS) ─────────────────────────────────────────────────────────────────────────────────────────────

export type SocialThreadState = {
  /** Who the contact is on each connected account, and whether DMs are allowed now (24-hour window). */
  identities: { accountId: string; platform: "facebook" | "instagram"; accountName: string; name: string | null; username: string | null; lastInboundDmAt: string | null; windowOpen: boolean }[];
  /** Comment messages (by message id): the comment and what may still be done with it. */
  comments: Record<string, { commentId: string; accountId: string; platform: "facebook" | "instagram"; replied: boolean; privateReplied: boolean; canPrivateReply: boolean; privateReplyBefore: string }>;
};

const DAY = 86_400_000;

/** The Facebook / Instagram side of a contact's conversation (what the inbox shows and allows). */
export async function socialThreadState(tx: UserTx, subAccountId: string, contactId: string, now = new Date()): Promise<SocialThreadState> {
  const ids = await tx
    .select({
      accountId: socialIdentities.accountId,
      platform: sql<"facebook" | "instagram">`(select a.platform from public.social_accounts a where a.id = ${socialIdentities.accountId})`,
      accountName: sql<string | null>`(select a.name from public.social_accounts a where a.id = ${socialIdentities.accountId})`,
      name: socialIdentities.name,
      username: socialIdentities.username,
      lastInboundDmAt: socialIdentities.lastInboundDmAt,
    })
    .from(socialIdentities)
    .where(and(eq(socialIdentities.subAccountId, subAccountId), eq(socialIdentities.contactId, contactId)))
    .orderBy(desc(socialIdentities.lastInboundDmAt))
    .limit(20);
  const comments = await tx
    .select({
      id: socialComments.id,
      messageId: socialComments.messageId,
      accountId: socialComments.accountId,
      platform: sql<"facebook" | "instagram">`(select a.platform from public.social_accounts a where a.id = ${socialComments.accountId})`,
      commentedAt: socialComments.commentedAt,
      repliedAt: socialComments.repliedAt,
      privateReplyMessageId: socialComments.privateReplyMessageId,
    })
    .from(socialComments)
    .where(and(eq(socialComments.subAccountId, subAccountId), eq(socialComments.contactId, contactId)))
    .orderBy(desc(socialComments.commentedAt))
    .limit(500);
  const byAccount = new Map<string, { accountId: string; platform: "facebook" | "instagram"; accountName: string; name: string | null; username: string | null; lastInboundDmAt: string | null; windowOpen: boolean }>();
  for (const i of ids) {
    const at = i.lastInboundDmAt ? new Date(i.lastInboundDmAt) : null;
    const open = !!at && now.getTime() - at.getTime() < DAY;
    const prev = byAccount.get(i.accountId);
    if (prev && (prev.windowOpen || !open)) continue;
    const platform = (i.platform ?? "facebook") as "facebook" | "instagram";
    byAccount.set(i.accountId, { accountId: i.accountId, platform, accountName: i.accountName ?? (platform === "facebook" ? "Facebook Page" : "Instagram"), name: i.name, username: i.username, lastInboundDmAt: at?.toISOString() ?? null, windowOpen: open });
  }
  const map: SocialThreadState["comments"] = {};
  for (const c of comments) {
    if (!c.messageId) continue;
    const before = new Date(new Date(c.commentedAt).getTime() + 7 * DAY);
    map[c.messageId] = {
      commentId: c.id,
      accountId: c.accountId,
      platform: (c.platform ?? "facebook") as "facebook" | "instagram",
      replied: !!c.repliedAt,
      privateReplied: !!c.privateReplyMessageId,
      canPrivateReply: !c.privateReplyMessageId && before.getTime() > now.getTime(),
      privateReplyBefore: before.toISOString(),
    };
  }
  return { identities: [...byAccount.values()], comments: map };
}

export type SocialOverviewAccount = { id: string; platform: "facebook" | "instagram"; name: string; username: string | null; followers: number | null; followersAt: string | null; posts: number; reach: number; engagement: number; webhooks: string | null };
export type SocialOverviewPost = { postId: string; targetId: string; accountId: string; platform: "facebook" | "instagram"; accountName: string; body: string; postedAt: string | null; permalink: string | null; insights: SocialInsights | null; insightsAt: string | null };

/** The insights page: follower counts, and the posts published in a date range with their numbers. */
export async function socialInsightsOverview(tx: UserTx, subAccountId: string, range: ReportRange = 30) {
  const { days, since, until } = reportWindow(subAccountId, range);
  const accounts = await tx
    .select({
      id: socialAccounts.id,
      platform: socialAccounts.platform,
      name: socialAccounts.name,
      username: socialAccounts.username,
      followers: socialAccounts.followersCount,
      followersAt: socialAccounts.followersAt,
      webhooks: socialAccounts.webhooksStatus,
    })
    .from(socialAccounts)
    .where(eq(socialAccounts.subAccountId, subAccountId))
    .orderBy(socialAccounts.platform, socialAccounts.name);
  const rows = await tx
    .select({
      postId: socialPostTargets.postId,
      targetId: socialPostTargets.id,
      accountId: socialPostTargets.accountId,
      body: sql<string>`coalesce(nullif(${socialPostTargets.bodyOverride}, ''), ${socialPosts.body})`,
      postedAt: socialPostTargets.postedAt,
      permalink: socialPostTargets.permalink,
      insights: socialPostTargets.insights,
      insightsAt: socialPostTargets.insightsAt,
    })
    .from(socialPostTargets)
    .innerJoin(socialPosts, eq(socialPosts.id, socialPostTargets.postId))
    .where(and(eq(socialPostTargets.subAccountId, subAccountId), eq(socialPostTargets.status, "posted"), sql`${socialPostTargets.postedAt} >= ${since}`, sql`${socialPostTargets.postedAt} < ${until}`))
    .orderBy(desc(socialPostTargets.postedAt))
    .limit(300);
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const posts: SocialOverviewPost[] = rows.map((r) => {
    const a = byId.get(r.accountId);
    return {
      postId: r.postId,
      targetId: r.targetId,
      accountId: r.accountId,
      platform: (a?.platform ?? "facebook") as "facebook" | "instagram",
      accountName: a?.name ?? "",
      body: r.body,
      postedAt: r.postedAt ? new Date(r.postedAt).toISOString() : null,
      permalink: r.permalink,
      insights: (r.insights as SocialInsights | null) ?? null,
      insightsAt: r.insightsAt ? new Date(r.insightsAt).toISOString() : null,
    };
  });
  const list: SocialOverviewAccount[] = accounts.map((a) => {
    const mine = posts.filter((p) => p.accountId === a.id);
    return {
      id: a.id,
      platform: a.platform as "facebook" | "instagram",
      name: a.name,
      username: a.username,
      followers: a.followers,
      followersAt: a.followersAt ? new Date(a.followersAt).toISOString() : null,
      webhooks: a.webhooks,
      posts: mine.length,
      reach: mine.reduce((s, p) => s + (p.insights?.reach ?? 0), 0),
      engagement: mine.reduce((s, p) => s + (p.insights?.engagement ?? 0), 0),
    };
  });
  return { days, accounts: list, posts };
}

/** Posts published from the planner, for the per-post workflow trigger picker: Meta's ids with a snippet of the text. */
export async function listSocialPostChoices(tx: UserTx, subAccountId: string, limit = 100) {
  const rows = await tx
    .select({
      externalId: socialPostTargets.externalId,
      accountId: socialPostTargets.accountId,
      postedAt: socialPostTargets.postedAt,
      body: sql<string>`coalesce(nullif(${socialPostTargets.bodyOverride}, ''), ${socialPosts.body})`,
    })
    .from(socialPostTargets)
    .innerJoin(socialPosts, eq(socialPosts.id, socialPostTargets.postId))
    .where(and(eq(socialPostTargets.subAccountId, subAccountId), eq(socialPostTargets.status, "posted")))
    .orderBy(desc(socialPostTargets.postedAt))
    .limit(limit);
  return rows.filter((r) => !!r.externalId).map((r) => ({ id: r.externalId!, accountId: r.accountId, postedAt: r.postedAt ? new Date(r.postedAt).toISOString() : null, label: (r.body || "(no text)").replace(/\s+/g, " ").slice(0, 70) }));
}

/** Comment ids in a conversation that the person may act on (used to validate an inbox reply before queueing it). */
export async function socialCommentForReply(tx: UserTx, subAccountId: string, contactId: string, commentId: string) {
  const [c] = await tx
    .select({ id: socialComments.id, accountId: socialComments.accountId, commentedAt: socialComments.commentedAt, privateReplyMessageId: socialComments.privateReplyMessageId })
    .from(socialComments)
    .where(and(eq(socialComments.subAccountId, subAccountId), eq(socialComments.contactId, contactId), eq(socialComments.id, commentId)));
  if (!c) return null;
  const [a] = await tx.select({ platform: socialAccounts.platform }).from(socialAccounts).where(eq(socialAccounts.id, c.accountId));
  return { ...c, platform: (a?.platform ?? null) as "facebook" | "instagram" | null };
}

/** The account to DM the contact on: one they messaged within 24 hours (optionally a given one). */
export async function socialDmTarget(tx: UserTx, subAccountId: string, contactId: string, accountId: string | null, now = new Date()) {
  const rows = await tx
    .select({ accountId: socialIdentities.accountId, platform: socialAccounts.platform })
    .from(socialIdentities)
    .innerJoin(socialAccounts, eq(socialAccounts.id, socialIdentities.accountId))
    .where(and(eq(socialIdentities.subAccountId, subAccountId), eq(socialIdentities.contactId, contactId), accountId ? eq(socialIdentities.accountId, accountId) : undefined, gte(socialIdentities.lastInboundDmAt, new Date(now.getTime() - DAY))))
    .orderBy(desc(socialIdentities.lastInboundDmAt))
    .limit(1);
  const r = rows[0];
  return r ? { accountId: r.accountId, platform: r.platform as "facebook" | "instagram" } : null;
}

