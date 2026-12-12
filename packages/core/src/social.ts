import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mediaAssets, socialAccounts, socialPosts, socialPostTargets, socialSettings, type SocialInsights, type SocialMedia, type UserTx } from "@asr/db";
import { and, asc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { z } from "zod";
import { encryptSecret } from "./ai";
import { mediaFileUrl } from "./file-storage";
import { UserFacingError } from "./errors";
import { isVideoMime, SOCIAL_FORMATS, SOCIAL_MAX_MEDIA, socialPostProblems, type SocialPlatform, type SocialPostStatus } from "./social-client";

/**
 * Social planner, stage 1 (docs/SOCIAL.md): connect Facebook Pages and their Instagram professional accounts with
 * Facebook Login, write posts for several accounts at once, send them for the client's approval, schedule them, and
 * let the worker publish them (./social-publish). People work under RLS; app.social_post_rules guards each change.
 */

export * from "./social-client";

type Scope = { agencyId: string; subAccountId: string; userId: string };
type Fetch = typeof fetch;

// ── The Meta app ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * The Facebook app that publishes for clients. App-agnostic: SOCIAL_META_APP_ID / SOCIAL_META_APP_SECRET, falling back
 * to META_APP_ID / META_APP_SECRET. Null when not set up (the planner then says so and offers no Connect button).
 */
export function socialMetaApp(env: Record<string, string | undefined> = process.env): { appId: string; appSecret: string } | null {
  const appId = env.SOCIAL_META_APP_ID || env.META_APP_ID;
  const appSecret = env.SOCIAL_META_APP_SECRET || env.META_APP_SECRET;
  return appId && appSecret ? { appId, appSecret } : null;
}
export const socialGraphUrl = (env: Record<string, string | undefined> = process.env) => `https://graph.facebook.com/${env.SOCIAL_GRAPH_VERSION || env.META_GRAPH_VERSION || "v21.0"}`;

/**
 * Publishing to Pages and Instagram (stage 1), plus comments, messages, webhooks and insights (stage 2). Accounts
 * connected before stage 2 reconnect once to grant the new ones (docs/SOCIAL.md "Meta app").
 */
export const SOCIAL_SCOPES = [
  "pages_show_list",
  "pages_read_engagement",
  "pages_manage_posts",
  "pages_manage_engagement",
  "pages_manage_metadata",
  "pages_read_user_content",
  "pages_messaging",
  "read_insights",
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_comments",
  "instagram_manage_messages",
  "instagram_manage_insights",
  "business_management",
] as const;

/** The permissions the Connect dialog asks for: plus the lead form ones when SOCIAL_META_LEADS=1 (docs/SOCIAL.md). */
export const socialScopes = (env: Record<string, string | undefined> = process.env): string[] =>
  env.SOCIAL_META_LEADS === "1" ? [...SOCIAL_SCOPES, "leads_retrieval", "pages_manage_ads"] : [...SOCIAL_SCOPES];

type SocialState = { subAccountId: string; userId: string; exp: number; n: string };
function stateKey() {
  const raw = process.env.APP_ENCRYPTION_KEY;
  if (!raw) throw new Error("APP_ENCRYPTION_KEY is not set");
  return createHmac("sha256", Buffer.from(raw, "base64")).update("social-oauth-state").digest();
}
/** The OAuth `state`: which account and person started connecting, signed, for 10 minutes. */
export function signSocialState(s: { subAccountId: string; userId: string }, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ ...s, exp: now + 10 * 60_000, n: randomBytes(8).toString("hex") })).toString("base64url");
  return `${body}.${createHmac("sha256", stateKey()).update(body).digest("base64url")}`;
}
export function verifySocialState(state: string, now = Date.now()): SocialState | null {
  const [body, sig] = state.split(".");
  if (!body || !sig) return null;
  const expected = createHmac("sha256", stateKey()).update(body).digest("base64url");
  if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const s = JSON.parse(Buffer.from(body, "base64url").toString()) as SocialState;
    return s.exp > now && typeof s.subAccountId === "string" && typeof s.userId === "string" ? s : null;
  } catch {
    return null;
  }
}

export function socialAuthorizeUrl(redirectUri: string, state: string, app = socialMetaApp()) {
  if (!app) throw new UserFacingError("Facebook and Instagram publishing isn't set up yet.");
  const p = new URLSearchParams({ client_id: app.appId, redirect_uri: redirectUri, state, response_type: "code", scope: socialScopes().join(",") });
  return `https://www.facebook.com/${(process.env.SOCIAL_GRAPH_VERSION || process.env.META_GRAPH_VERSION || "v21.0")}/dialog/oauth?${p}`;
}

/** A Page the person granted, with its token and the Instagram professional account linked to it (if any). */
export type GrantedPage = {
  pageId: string;
  name: string;
  token: string;
  picture: string | null;
  instagram: { id: string; username: string | null; name: string | null; picture: string | null } | null;
  /** The app-scoped Facebook user who granted it (Meta's data deletion / deauthorize callbacks name this user). */
  metaUserId?: string | null;
};

async function graphGet<T>(url: string, f: Fetch): Promise<T> {
  const res = await f(url, { signal: AbortSignal.timeout(20_000) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!res.ok || data.error) throw new UserFacingError(`Facebook said: ${data.error?.message?.slice(0, 200) ?? `error ${res.status}`}`);
  return data;
}

/**
 * Facebook Login's callback: swaps the code for a long-lived user token, then lists the Pages the person granted with
 * their Page tokens (which don't expire when made from a long-lived token) and each Page's Instagram account.
 * Nothing is stored here and no token is logged.
 */
export async function exchangeSocialCode(code: string, redirectUri: string, deps: { fetch?: Fetch; app?: { appId: string; appSecret: string } | null } = {}): Promise<GrantedPage[]> {
  const f = deps.fetch ?? fetch;
  const app = deps.app === undefined ? socialMetaApp() : deps.app;
  if (!app) throw new UserFacingError("Facebook and Instagram publishing isn't set up yet.");
  const base = socialGraphUrl();
  const short = await graphGet<{ access_token: string }>(
    `${base}/oauth/access_token?${new URLSearchParams({ client_id: app.appId, client_secret: app.appSecret, redirect_uri: redirectUri, code })}`,
    f,
  );
  const long = await graphGet<{ access_token: string }>(
    `${base}/oauth/access_token?${new URLSearchParams({ grant_type: "fb_exchange_token", client_id: app.appId, client_secret: app.appSecret, fb_exchange_token: short.access_token })}`,
    f,
  );
  type PageRow = { id: string; name: string; access_token?: string; picture?: { data?: { url?: string } }; instagram_business_account?: { id: string; username?: string; name?: string; profile_picture_url?: string } };
  const pages: GrantedPage[] = [];
  const proof = createHmac("sha256", app.appSecret).update(long.access_token).digest("hex");
  // Who granted it, so a later data deletion request from Meta can find these accounts. Best effort.
  const me = await graphGet<{ id?: string }>(`${base}/me?${new URLSearchParams({ fields: "id", access_token: long.access_token, appsecret_proof: proof })}`, f).catch(() => ({ id: undefined }));
  const metaUserId = me.id && /^\d{1,40}$/.test(me.id) ? me.id : null;
  let next: string | null = `${base}/me/accounts?${new URLSearchParams({
    fields: "id,name,access_token,picture{url},instagram_business_account{id,username,name,profile_picture_url}",
    limit: "100",
    access_token: long.access_token,
    appsecret_proof: proof,
  })}`;
  for (let i = 0; next && i < 5; i++) {
    const page: { data?: PageRow[]; paging?: { next?: string } } = await graphGet(next, f);
    for (const p of page.data ?? []) {
      if (!p.access_token || !/^\d{1,30}$/.test(p.id)) continue;
      const ig = p.instagram_business_account && /^\d{1,30}$/.test(p.instagram_business_account.id) ? p.instagram_business_account : null;
      pages.push({
        pageId: p.id,
        name: (p.name || "Facebook Page").slice(0, 200),
        token: p.access_token,
        picture: httpsOrNull(p.picture?.data?.url),
        instagram: ig ? { id: ig.id, username: ig.username?.slice(0, 100) ?? null, name: ig.name?.slice(0, 200) ?? null, picture: httpsOrNull(ig.profile_picture_url) } : null,
        metaUserId,
      });
    }
    next = page.paging?.next?.startsWith("https://graph.facebook.com/") ? page.paging.next : null;
  }
  return pages;
}
const httpsOrNull = (u: string | undefined) => (u && /^https:\/\//.test(u) && u.length <= 2000 ? u : null);

/** Saves the granted Pages and their Instagram accounts (a reconnect refreshes the token and clears an error). */
export async function saveSocialAccounts(tx: UserTx, scope: Scope, pages: GrantedPage[]) {
  let facebook = 0;
  let instagram = 0;
  for (const p of pages) {
    const token = encryptSecret(p.token);
    const rows: (typeof socialAccounts.$inferInsert)[] = [
      { agencyId: scope.agencyId, subAccountId: scope.subAccountId, platform: "facebook", externalId: p.pageId, pageId: p.pageId, name: p.name, username: null, pictureUrl: p.picture, encryptedToken: token, connectedBy: scope.userId, metaUserId: p.metaUserId ?? null },
    ];
    if (p.instagram) {
      rows.push({
        agencyId: scope.agencyId,
        subAccountId: scope.subAccountId,
        platform: "instagram",
        externalId: p.instagram.id,
        pageId: p.pageId,
        name: p.instagram.name || (p.instagram.username ? `@${p.instagram.username}` : p.name),
        username: p.instagram.username,
        pictureUrl: p.instagram.picture,
        encryptedToken: token,
        connectedBy: scope.userId,
        metaUserId: p.metaUserId ?? null,
      });
    }
    for (const row of rows) {
      await tx
        .insert(socialAccounts)
        .values(row)
        .onConflictDoUpdate({
          target: [socialAccounts.subAccountId, socialAccounts.platform, socialAccounts.externalId],
          set: { pageId: row.pageId, name: row.name, username: row.username, pictureUrl: row.pictureUrl, encryptedToken: row.encryptedToken, status: "connected", lastError: null, connectedBy: scope.userId, metaUserId: row.metaUserId },
        })
        .catch(mapDbError);
      if (row.platform === "facebook") facebook++;
      else instagram++;
    }
  }
  return { facebook, instagram, withoutInstagram: pages.filter((p) => !p.instagram).map((p) => p.name) };
}

export type SocialAccountItem = {
  id: string;
  platform: SocialPlatform;
  externalId: string;
  pageId: string;
  name: string;
  username: string | null;
  pictureUrl: string | null;
  status: string;
  lastError: string | null;
  followersCount: number | null;
  /** Comments and messages (webhooks): "on", "error" or null (not turned on yet: reconnect or "Turn on"). */
  webhooksStatus: string | null;
  webhooksError: string | null;
};

const accountColumns = {
  id: socialAccounts.id,
  platform: socialAccounts.platform,
  externalId: socialAccounts.externalId,
  pageId: socialAccounts.pageId,
  name: socialAccounts.name,
  username: socialAccounts.username,
  pictureUrl: socialAccounts.pictureUrl,
  status: socialAccounts.status,
  lastError: socialAccounts.lastError,
  followersCount: socialAccounts.followersCount,
  webhooksStatus: socialAccounts.webhooksStatus,
  webhooksError: socialAccounts.webhooksError,
};

export async function listSocialAccounts(tx: UserTx, subAccountId: string): Promise<SocialAccountItem[]> {
  const rows = await tx.select(accountColumns).from(socialAccounts).where(eq(socialAccounts.subAccountId, subAccountId)).orderBy(asc(socialAccounts.platform), asc(socialAccounts.name));
  return rows as SocialAccountItem[];
}

/** Disconnects an account in the app (posts already published stay on Facebook / Instagram; queued ones for it go). */
export async function removeSocialAccount(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx.delete(socialAccounts).where(and(eq(socialAccounts.id, id), eq(socialAccounts.subAccountId, subAccountId))).returning({ id: socialAccounts.id }).catch(mapDbError);
  if (!rows.length) throw new UserFacingError("You can't remove that account.");
}

// ── Settings ─────────────────────────────────────────────────────────────────────────────────────────────────────

export async function getSocialSettings(tx: UserTx, subAccountId: string) {
  const [row] = await tx.select({ requireApproval: socialSettings.requireApproval }).from(socialSettings).where(eq(socialSettings.subAccountId, subAccountId));
  return { requireApproval: row?.requireApproval ?? false };
}
export async function saveSocialSettings(tx: UserTx, scope: Omit<Scope, "userId">, input: { requireApproval: boolean }) {
  await tx
    .insert(socialSettings)
    .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, requireApproval: !!input.requireApproval })
    .onConflictDoUpdate({ target: socialSettings.subAccountId, set: { requireApproval: !!input.requireApproval } })
    .catch(mapDbError);
}

// ── Posts ────────────────────────────────────────────────────────────────────────────────────────────────────────

export const socialPostInput = z.object({
  body: z.string().max(5000).default(""),
  media: z.array(z.object({ path: z.string().min(40).max(500) })).max(SOCIAL_MAX_MEDIA).default([]),
  format: z.enum(SOCIAL_FORMATS).default("post"),
  firstComment: z.string().trim().max(2200).nullable().optional(),
  accountIds: z.array(z.string().uuid()).max(30).default([]),
  /** Per account text: accountId → text (empty: the post's text). */
  overrides: z.record(z.string().uuid(), z.string().max(5000)).default({}),
  /** ISO date-time; null for drafts without a date (and "as soon as approved"). */
  scheduledAt: z.string().datetime({ offset: true }).nullable().optional(),
});
export type SocialPostInput = z.input<typeof socialPostInput>;
/** draft: save; approval: send for approval; schedule: schedule for scheduledAt; now: publish straight away. */
export type SocialSaveAction = "draft" | "approval" | "schedule" | "now";

/** Signed-in people's changes that a trigger refused come back with its message; other failures stay errors. */
function mapDbError(error: unknown): never {
  const cause = (error as { cause?: { code?: string; message?: string } }).cause;
  if (cause?.code === "42501" || cause?.code === "55000") throw new UserFacingError(cause.message && !/row-level security|permission denied/i.test(cause.message) ? cause.message : "You don't have permission to do that.");
  if (cause?.code === "23503") throw new UserFacingError("One of those accounts isn't connected here.");
  throw error;
}

async function resolveMedia(tx: UserTx, subAccountId: string, paths: string[]): Promise<SocialMedia[]> {
  if (!paths.length) return [];
  for (const p of paths) if (!p.startsWith(`${subAccountId}/`) || p.includes("..")) throw new UserFacingError("That file isn't in this account's Library.");
  const rows = await tx
    .select({ path: mediaAssets.path, storage: mediaAssets.storage, mime: mediaAssets.mime, width: mediaAssets.width, height: mediaAssets.height })
    .from(mediaAssets)
    .where(and(eq(mediaAssets.subAccountId, subAccountId), inArray(mediaAssets.path, paths), isNull(mediaAssets.deletedAt)));
  const byPath = new Map(rows.map((r) => [r.path, r]));
  return paths.map((p) => {
    const r = byPath.get(p);
    if (!r) throw new UserFacingError("One of the files isn't in the Library any more. Pick it again.");
    return { path: r.path, url: mediaFileUrl(r), mime: r.mime, kind: isVideoMime(r.mime) ? "video" : "image", width: r.width, height: r.height };
  });
}

async function checkPublishable(tx: UserTx, subAccountId: string, d: z.output<typeof socialPostInput>, media: SocialMedia[]) {
  const accounts = d.accountIds.length
    ? await tx.select({ id: socialAccounts.id, platform: socialAccounts.platform }).from(socialAccounts).where(and(eq(socialAccounts.subAccountId, subAccountId), inArray(socialAccounts.id, d.accountIds)))
    : [];
  if (accounts.length !== new Set(d.accountIds).size) throw new UserFacingError("One of those accounts isn't connected here.");
  const problems = socialPostProblems({
    body: d.body,
    media,
    format: d.format,
    firstComment: d.firstComment,
    targets: accounts.map((a) => ({ platform: a.platform as SocialPlatform, body: d.overrides[a.id] })),
  });
  if (problems.length) throw new UserFacingError(problems.join(" "));
}

function statusFor(action: SocialSaveAction): "draft" | "pending_approval" | "scheduled" {
  return action === "draft" ? "draft" : action === "approval" ? "pending_approval" : "scheduled";
}
function scheduleFor(action: SocialSaveAction, scheduledAt: string | null | undefined, now: Date) {
  if (action === "now") return now;
  const at = scheduledAt ? new Date(scheduledAt) : null;
  if (action === "schedule") {
    if (!at) throw new UserFacingError("Pick a date and time, or use Post now.");
    if (at.getTime() < now.getTime() - 60_000) throw new UserFacingError("That time has passed. Pick a later time, or use Post now.");
  }
  return at;
}

async function syncTargets(tx: UserTx, scope: Omit<Scope, "userId">, postId: string, d: z.output<typeof socialPostInput>) {
  const existing = await tx.select({ id: socialPostTargets.id, accountId: socialPostTargets.accountId, bodyOverride: socialPostTargets.bodyOverride }).from(socialPostTargets).where(eq(socialPostTargets.postId, postId));
  const keep = new Set(d.accountIds);
  const gone = existing.filter((t) => !keep.has(t.accountId)).map((t) => t.id);
  if (gone.length) await tx.delete(socialPostTargets).where(inArray(socialPostTargets.id, gone));
  for (const accountId of d.accountIds) {
    const text = d.overrides[accountId]?.trim() ? d.overrides[accountId]! : null;
    const row = existing.find((t) => t.accountId === accountId);
    if (!row) await tx.insert(socialPostTargets).values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, postId, accountId, bodyOverride: text });
    else if (row.bodyOverride !== text) await tx.update(socialPostTargets).set({ bodyOverride: text }).where(eq(socialPostTargets.id, row.id));
  }
}

/** Saves a new post: a draft, sent for approval, scheduled, or to publish now (then call publishSocialPostNow). */
export async function createSocialPost(tx: UserTx, scope: Scope, input: SocialPostInput, action: SocialSaveAction, now = new Date()) {
  const d = socialPostInput.parse(input);
  const media = await resolveMedia(tx, scope.subAccountId, d.media.map((m) => m.path));
  if (action !== "draft") await checkPublishable(tx, scope.subAccountId, d, media);
  const status = statusFor(action);
  try {
    // Saved as a draft first so the accounts are attached before it can be scheduled.
    const [row] = await tx
      .insert(socialPosts)
      .values({ agencyId: scope.agencyId, subAccountId: scope.subAccountId, status: "draft", body: d.body, media, format: d.format, firstComment: d.firstComment || null, scheduledAt: scheduleFor(action, d.scheduledAt, now), createdBy: scope.userId })
      .returning({ id: socialPosts.id });
    await syncTargets(tx, scope, row!.id, d);
    if (status !== "draft") await tx.update(socialPosts).set({ status }).where(eq(socialPosts.id, row!.id));
    return row!.id;
  } catch (error) {
    mapDbError(error);
  }
}

/** Changes a post that hasn't gone out (or a failed one before Retry). The action decides its new status. */
export async function updateSocialPost(tx: UserTx, scope: Scope, id: string, input: SocialPostInput, action: SocialSaveAction, now = new Date()) {
  const d = socialPostInput.parse(input);
  const [post] = await tx.select({ status: socialPosts.status }).from(socialPosts).where(and(eq(socialPosts.id, id), eq(socialPosts.subAccountId, scope.subAccountId)));
  if (!post) throw new UserFacingError("That post doesn't exist.");
  if (post.status === "publishing" || post.status === "posted" || post.status === "partial") throw new UserFacingError("This post has been published (or is being published), so it can't be changed.");
  const media = await resolveMedia(tx, scope.subAccountId, d.media.map((m) => m.path));
  if (action !== "draft") await checkPublishable(tx, scope.subAccountId, d, media);
  try {
    await syncTargets(tx, scope, id, d);
    // Going out again (after a failure): the accounts that failed are queued again.
    if (action !== "draft") {
      await tx.update(socialPostTargets).set({ status: "pending" }).where(and(eq(socialPostTargets.postId, id), eq(socialPostTargets.status, "failed")));
    }
    const rows = await tx
      .update(socialPosts)
      .set({ body: d.body, media, format: d.format, firstComment: d.firstComment || null, scheduledAt: scheduleFor(action, d.scheduledAt, now), status: statusFor(action) })
      .where(and(eq(socialPosts.id, id), eq(socialPosts.subAccountId, scope.subAccountId)))
      .returning({ id: socialPosts.id });
    if (!rows.length) throw new UserFacingError("You can't change that post.");
  } catch (error) {
    if (error instanceof UserFacingError) throw error;
    mapDbError(error);
  }
}

/** Drag and drop on the calendar: moves the post to another time (the status and approval stay). */
export async function rescheduleSocialPost(tx: UserTx, subAccountId: string, id: string, scheduledAt: string, now = new Date()) {
  const at = new Date(scheduledAt);
  if (Number.isNaN(at.getTime())) throw new UserFacingError("That isn't a valid time.");
  const [post] = await tx.select({ status: socialPosts.status }).from(socialPosts).where(and(eq(socialPosts.id, id), eq(socialPosts.subAccountId, subAccountId)));
  if (!post) throw new UserFacingError("That post doesn't exist.");
  if (!["draft", "pending_approval", "scheduled", "failed"].includes(post.status)) throw new UserFacingError("Published posts can't be moved.");
  if (post.status === "scheduled" && at.getTime() < now.getTime() - 60_000) throw new UserFacingError("Scheduled posts can only move to a time that hasn't passed.");
  const rows = await tx.update(socialPosts).set({ scheduledAt: at }).where(and(eq(socialPosts.id, id), eq(socialPosts.subAccountId, subAccountId))).returning({ id: socialPosts.id }).catch(mapDbError);
  if (!rows.length) throw new UserFacingError("You can't move that post.");
}

/** An approver's decision on a post sent for approval: approve (it's scheduled; "as soon as approved" or past: now) or ask for changes. */
export async function decideSocialPost(tx: UserTx, subAccountId: string, id: string, decision: "approve" | "reject", note?: string | null, now = new Date()) {
  const [post] = await tx.select({ status: socialPosts.status, scheduledAt: socialPosts.scheduledAt }).from(socialPosts).where(and(eq(socialPosts.id, id), eq(socialPosts.subAccountId, subAccountId)));
  if (!post) throw new UserFacingError("That post doesn't exist.");
  if (post.status !== "pending_approval") throw new UserFacingError("This post isn't waiting for approval.");
  const cleanNote = note?.trim().slice(0, 1000) || null;
  if (decision === "reject" && !cleanNote) throw new UserFacingError("Say what should change.");
  const set =
    decision === "approve"
      ? { status: "scheduled", scheduledAt: !post.scheduledAt || post.scheduledAt < now ? now : post.scheduledAt, approvalNote: cleanNote }
      : { status: "draft", approvalStatus: "rejected", approvalNote: cleanNote };
  const rows = await tx.update(socialPosts).set(set).where(and(eq(socialPosts.id, id), eq(socialPosts.subAccountId, subAccountId))).returning({ id: socialPosts.id }).catch(mapDbError);
  if (!rows.length) throw new UserFacingError("You can't approve posts here.");
}

/** Retry: puts the accounts that failed back in the queue, now. */
export async function retrySocialPost(tx: UserTx, subAccountId: string, id: string, now = new Date()) {
  const [post] = await tx.select({ status: socialPosts.status }).from(socialPosts).where(and(eq(socialPosts.id, id), eq(socialPosts.subAccountId, subAccountId)));
  if (!post || (post.status !== "failed" && post.status !== "partial")) throw new UserFacingError("Only failed posts can be tried again.");
  try {
    await tx.update(socialPostTargets).set({ status: "pending" }).where(and(eq(socialPostTargets.postId, id), eq(socialPostTargets.status, "failed")));
    await tx.update(socialPosts).set({ status: "scheduled", scheduledAt: now }).where(eq(socialPosts.id, id));
  } catch (error) {
    mapDbError(error);
  }
}

/** Removes a post from the planner (anything already published stays on Facebook / Instagram). */
export async function deleteSocialPost(tx: UserTx, subAccountId: string, id: string) {
  const rows = await tx.delete(socialPosts).where(and(eq(socialPosts.id, id), eq(socialPosts.subAccountId, subAccountId))).returning({ id: socialPosts.id }).catch(mapDbError);
  if (!rows.length) throw new UserFacingError("You can't delete that post (it may be publishing right now).");
}

export type SocialTargetItem = {
  id: string;
  accountId: string;
  platform: SocialPlatform;
  accountName: string;
  username: string | null;
  pictureUrl: string | null;
  bodyOverride: string | null;
  status: string;
  attempts: number;
  lastError: string | null;
  permalink: string | null;
  commentStatus: string | null;
  postedAt: string | null;
  /** Reach, impressions, engagement… (stage 2), and when they were read. */
  insights: SocialInsights | null;
  insightsAt: string | null;
  followersCount: number | null;
};
export type SocialPostItem = {
  id: string;
  status: SocialPostStatus;
  body: string;
  media: SocialMedia[];
  format: "post" | "reel";
  firstComment: string | null;
  scheduledAt: string | null;
  approvalStatus: string;
  approvalNote: string | null;
  approvedBy: string | null;
  approvedAt: string | null;
  publishedAt: string | null;
  createdBy: string | null;
  createdAt: string;
  targets: SocialTargetItem[];
};

async function loadPosts(tx: UserTx, where: ReturnType<typeof and>): Promise<SocialPostItem[]> {
  const posts = await tx.select().from(socialPosts).where(where).orderBy(asc(socialPosts.scheduledAt), asc(socialPosts.createdAt)).limit(1000);
  if (!posts.length) return [];
  const targets = await tx
    .select({
      id: socialPostTargets.id,
      postId: socialPostTargets.postId,
      accountId: socialPostTargets.accountId,
      platform: socialAccounts.platform,
      accountName: socialAccounts.name,
      username: socialAccounts.username,
      pictureUrl: socialAccounts.pictureUrl,
      bodyOverride: socialPostTargets.bodyOverride,
      status: socialPostTargets.status,
      attempts: socialPostTargets.attempts,
      lastError: socialPostTargets.lastError,
      permalink: socialPostTargets.permalink,
      commentStatus: socialPostTargets.commentStatus,
      postedAt: socialPostTargets.postedAt,
      insights: socialPostTargets.insights,
      insightsAt: socialPostTargets.insightsAt,
      followersCount: socialAccounts.followersCount,
    })
    .from(socialPostTargets)
    .innerJoin(socialAccounts, eq(socialAccounts.id, socialPostTargets.accountId))
    .where(inArray(socialPostTargets.postId, posts.map((p) => p.id)))
    .orderBy(asc(socialAccounts.platform), asc(socialAccounts.name));
  return posts.map((p) => ({
    id: p.id,
    status: p.status as SocialPostStatus,
    body: p.body,
    media: p.media,
    format: p.format as "post" | "reel",
    firstComment: p.firstComment,
    scheduledAt: p.scheduledAt?.toISOString() ?? null,
    approvalStatus: p.approvalStatus,
    approvalNote: p.approvalNote,
    approvedBy: p.approvedBy,
    approvedAt: p.approvedAt?.toISOString() ?? null,
    publishedAt: p.publishedAt?.toISOString() ?? null,
    createdBy: p.createdBy,
    createdAt: p.createdAt.toISOString(),
    targets: targets
      .filter((t) => t.postId === p.id)
      .map(({ postId: _postId, postedAt, insightsAt, insights, ...t }) => ({
        ...t,
        platform: t.platform as SocialPlatform,
        postedAt: postedAt?.toISOString() ?? null,
        insights: (insights as SocialInsights | null) ?? null,
        insightsAt: insightsAt?.toISOString() ?? null,
      })),
  }));
}

/** The calendar: posts planned (or posted) between from and to, plus drafts without a date when asked. */
export async function listSocialPosts(tx: UserTx, subAccountId: string, range: { from: Date; to: Date; undated?: boolean }) {
  const inRange = and(gte(socialPosts.scheduledAt, range.from), lt(socialPosts.scheduledAt, range.to));
  return loadPosts(tx, and(eq(socialPosts.subAccountId, subAccountId), range.undated ? or(inRange, isNull(socialPosts.scheduledAt)) : inRange));
}

export async function getSocialPost(tx: UserTx, subAccountId: string, id: string) {
  const [post] = await loadPosts(tx, and(eq(socialPosts.subAccountId, subAccountId), eq(socialPosts.id, id)));
  return post ?? null;
}

/** How many posts wait for approval (the planner's badge). */
export async function countSocialApprovals(tx: UserTx, subAccountId: string) {
  const [row] = await tx.select({ n: sql<number>`count(*)::int` }).from(socialPosts).where(and(eq(socialPosts.subAccountId, subAccountId), eq(socialPosts.status, "pending_approval")));
  return row?.n ?? 0;
}
