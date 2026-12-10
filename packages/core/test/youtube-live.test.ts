import { subAccountMembers, webinars, youtubeConnections, withUser, type UserTx } from "@asr/db";
import { eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  connectYouTube,
  createAgency,
  createSubAccount,
  createWebinar,
  createYouTubeLive,
  disconnectYouTube,
  getWebinar,
  parseYouTubeLive,
  signYouTubeState,
  transitionYouTubeLive,
  updateWebinar,
  verifyYouTubeState,
  youtubeAuthorizeUrl,
  youtubeConfigured,
  youtubeConnection,
  youtubeStreamStatus,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.GOOGLE_OAUTH_CLIENT_ID = "client-id.apps.googleusercontent.com";
process.env.GOOGLE_OAUTH_CLIENT_SECRET = "client-secret";
process.env.YOUTUBE_OAUTH_ENABLED = "true";

type Call = { method: string; url: URL; body: Record<string, unknown> | null; auth: string | null };

/** A fake of Google's token endpoint and the YouTube Data API. */
function fakeGoogle(calls: Call[], opts: { liveEnabled?: boolean } = {}): typeof fetch {
  let tokens = 0;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const body = init?.body instanceof URLSearchParams ? Object.fromEntries(init.body) : init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ method: init?.method ?? "GET", url, body, auth: (init?.headers as Record<string, string> | undefined)?.Authorization ?? null });
    const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });
    if (url.href === "https://oauth2.googleapis.com/revoke") return new Response("{}", { status: 200 });
    if (url.href === "https://oauth2.googleapis.com/token") {
      tokens += 1;
      return json({ access_token: `access-${tokens}`, refresh_token: body?.grant_type === "authorization_code" ? "refresh-1" : undefined, expires_in: 3600 });
    }
    const path = url.pathname.replace("/youtube/v3/", "");
    if (path === "channels") return json({ items: [{ id: "UC123", snippet: { title: "Dr Mehta Smiles" } }] });
    if (path === "liveBroadcasts" && init?.method === "POST") {
      if (opts.liveEnabled === false) return json({ error: { message: "nope", errors: [{ reason: "liveStreamingNotEnabled" }] } }, 403);
      return json({ id: "bcast123456" });
    }
    if (path === "liveStreams" && init?.method === "POST") return json({ id: "stream1", cdn: { ingestionInfo: { ingestionAddress: "rtmp://a.rtmp.youtube.com/live2", rtmpsIngestionAddress: "rtmps://a.rtmps.youtube.com/live2", streamName: "abcd-efgh-ijkl-mnop" } } });
    if (path === "liveBroadcasts/bind") return json({ id: "bcast123456" });
    if (path === "liveStreams") return json({ items: [{ status: { streamStatus: "active", healthStatus: { status: "good" } } }] });
    if (path === "liveBroadcasts/transition") return url.searchParams.get("broadcastStatus") === "live" && calls.filter((c) => c.url.pathname.endsWith("transition")).length === 1 ? json({ error: { errors: [{ reason: "errorStreamInactive" }] } }, 403) : json({ status: {} });
    return json({ error: { message: `unknown ${path}` } }, 404);
  }) as typeof fetch;
}

let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
let webinarId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Dr Mehta" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["webinars"] });
  webinarId = await as(owner, (tx) => createWebinar(tx, { agencyId, subAccountId, userId: owner }, "Smile Makeover Live"));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Connect YouTube", () => {
  it("is off without YOUTUBE_OAUTH_ENABLED=true, and then never asks Google for the YouTube scope", () => {
    const before = process.env.YOUTUBE_OAUTH_ENABLED;
    try {
      for (const v of [undefined, "", "false", "1", "TRUE"]) {
        if (v === undefined) delete process.env.YOUTUBE_OAUTH_ENABLED;
        else process.env.YOUTUBE_OAUTH_ENABLED = v;
        expect(youtubeConfigured()).toBe(false);
        expect(() => youtubeAuthorizeUrl("https://app.test/api/youtube-oauth/callback", "s")).toThrow(/isn't switched on/);
      }
      process.env.YOUTUBE_OAUTH_ENABLED = "true";
      expect(youtubeConfigured()).toBe(true);
    } finally {
      process.env.YOUTUBE_OAUTH_ENABLED = before;
    }
  });

  it("signs the OAuth state and asks for YouTube access with offline tokens", () => {
    const state = signYouTubeState({ subAccountId, userId: owner, webinarId });
    expect(verifyYouTubeState(state)).toMatchObject({ subAccountId, userId: owner, webinarId });
    expect(verifyYouTubeState(state.replace(/.$/, (c) => (c === "x" ? "y" : "x")))).toBeNull();
    expect(verifyYouTubeState(state, Date.now() + 11 * 60_000)).toBeNull();
    const url = new URL(youtubeAuthorizeUrl("https://app.test/api/youtube-oauth/callback", state));
    expect(url.searchParams.get("scope")).toBe("https://www.googleapis.com/auth/youtube.force-ssl");
    expect(url.searchParams.get("access_type")).toBe("offline");
  });

  it("connects the channel, creates an unlisted ultra-low-latency embeddable stream, and switches it live / complete", async () => {
    const calls: Call[] = [];
    const f = fakeGoogle(calls);
    expect(await as(owner, (tx) => connectYouTube(tx, { agencyId, subAccountId, userId: owner }, "code-1", "https://app.test/cb", f))).toBe("Dr Mehta Smiles");
    expect(await as(staff, (tx) => youtubeConnection(tx, subAccountId))).toMatchObject({ channelTitle: "Dr Mehta Smiles", channelId: "UC123" });
    const [stored] = await t.admin.select().from(youtubeConnections);
    expect(stored!.encryptedRefreshToken).not.toContain("refresh-1");
    await expect(as(owner, (tx) => tx.execute(sql`select encrypted_refresh_token from youtube_connections`))).rejects.toThrow();

    // Evergreen webinars can't; live ones can.
    await expect(as(owner, (tx) => createYouTubeLive(tx, subAccountId, webinarId, f))).rejects.toThrow("Switch the webinar to Live");
    await as(owner, (tx) =>
      updateWebinar(tx, subAccountId, webinarId, { title: "Smile Makeover Live", description: "", kind: "live", status: "draft", videoUrl: "", durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: new Date(Date.now() + 86_400_000).toISOString(), dailyTimes: [], replayHours: 24, tags: [] }),
    );
    const details = await as(owner, (tx) => createYouTubeLive(tx, subAccountId, webinarId, f));
    expect(details).toMatchObject({ watchUrl: "https://www.youtube.com/watch?v=bcast123456", ingestionAddress: "rtmp://a.rtmp.youtube.com/live2", streamKey: "abcd-efgh-ijkl-mnop" });
    const insert = calls.find((c) => c.method === "POST" && c.url.pathname.endsWith("/liveBroadcasts"))!;
    expect(insert.body).toMatchObject({
      status: { privacyStatus: "unlisted", selfDeclaredMadeForKids: false },
      contentDetails: { latencyPreference: "ultraLow", enableEmbed: true, enableAutoStart: false, enableAutoStop: false, recordFromStart: true, monitorStream: { enableMonitorStream: false } },
    });
    expect(calls.find((c) => c.url.pathname.endsWith("/bind"))!.url.searchParams.get("streamId")).toBe("stream1");
    const w = (await as(owner, (tx) => getWebinar(tx, subAccountId, webinarId)))!;
    expect(w.videoUrl).toBe("https://www.youtube.com/watch?v=bcast123456");
    const live = parseYouTubeLive(w.youtube)!;
    expect(live.encryptedStreamKey).not.toContain("abcd");

    expect(await as(owner, (tx) => youtubeStreamStatus(tx, subAccountId, live, f))).toEqual({ stream: "active", health: "good" });
    await expect(as(owner, (tx) => transitionYouTubeLive(tx, subAccountId, live, "live", f))).rejects.toThrow("isn't receiving your stream");
    await as(owner, (tx) => transitionYouTubeLive(tx, subAccountId, live, "live", f));
    await as(owner, (tx) => transitionYouTubeLive(tx, subAccountId, live, "complete", f));
    // Team members who aren't admins can't use the tokens.
    await expect(as(staff, (tx) => youtubeStreamStatus(tx, subAccountId, live, f))).rejects.toThrow("Only admins");

    // An expired access token is refreshed with the stored refresh token.
    await t.admin.update(youtubeConnections).set({ accessExpiresAt: new Date(Date.now() - 1000) });
    calls.length = 0;
    await as(owner, (tx) => youtubeStreamStatus(tx, subAccountId, live, f));
    expect(calls[0]!.body).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh-1" });
    expect(calls[1]!.auth).toBe("Bearer access-2");
  });

  it("explains a channel without live streaming in plain words", async () => {
    const f = fakeGoogle([], { liveEnabled: false });
    await t.admin.update(webinars).set({ youtube: null }).where(eq(webinars.id, webinarId));
    await expect(as(owner, (tx) => createYouTubeLive(tx, subAccountId, webinarId, f))).rejects.toThrow("Live streaming isn't turned on");
  });

  it("disconnect revokes the sign-in at Google and deletes the tokens and every stored broadcast at once", async () => {
    const calls: Call[] = [];
    const f = fakeGoogle(calls);
    await t.admin.update(webinars).set({ youtube: null, videoUrl: null }).where(eq(webinars.id, webinarId));
    const created = await as(owner, (tx) => createYouTubeLive(tx, subAccountId, webinarId, f));
    const other = await as(owner, (tx) => createWebinar(tx, { agencyId, subAccountId, userId: owner }, "Pasted link"));
    await t.admin.update(webinars).set({ youtube: { broadcastId: "x", streamId: "y", encryptedStreamKey: "v1.z" }, videoUrl: "https://vimeo.com/1" }).where(eq(webinars.id, other));

    // Team members who aren't admins can't.
    await expect(as(staff, (tx) => disconnectYouTube(tx, subAccountId, f))).rejects.toThrow("Only admins");
    expect(await as(staff, (tx) => youtubeConnection(tx, subAccountId))).not.toBeNull();

    calls.length = 0;
    await as(owner, (tx) => disconnectYouTube(tx, subAccountId, f));
    expect(calls.map((c) => [c.url.href, c.body])).toEqual([["https://oauth2.googleapis.com/revoke", { token: "refresh-1" }]]);
    expect(await t.admin.select().from(youtubeConnections).where(eq(youtubeConnections.subAccountId, subAccountId))).toEqual([]);
    const rows = await t.admin.select({ id: webinars.id, youtube: webinars.youtube, videoUrl: webinars.videoUrl }).from(webinars).where(eq(webinars.subAccountId, subAccountId));
    expect(rows.find((w) => w.id === webinarId)).toMatchObject({ youtube: null, videoUrl: null });
    expect(created.watchUrl).toContain("youtube.com");
    expect(rows.find((w) => w.id === other)).toMatchObject({ youtube: null, videoUrl: "https://vimeo.com/1" });

    // Google being down doesn't block it.
    await as(owner, (tx) => connectYouTube(tx, { agencyId, subAccountId, userId: owner }, "code-2", "https://app.test/cb", f));
    const down = (async (input: string | URL | Request) => (String(input).endsWith("/revoke") ? Promise.reject(new Error("offline")) : f(input))) as typeof fetch;
    await as(owner, (tx) => disconnectYouTube(tx, subAccountId, down));
    expect(await as(owner, (tx) => youtubeConnection(tx, subAccountId))).toBeNull();
  });
});
