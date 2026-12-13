import { subAccountMembers, webinars, youtubeConnections, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  createAgency,
  createSubAccount,
  createWebinar,
  disconnectYouTube,
  encryptSecret,
  getWebinarLiveLink,
  setWebinarLiveLink,
  updateWebinar,
  webinarInput,
  youtubeConnection,
  youtubeLiveLinkError,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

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

/** Every source file under a folder (no tests, no build output). */
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (name === "node_modules" || name === ".next" || name === "test") return [];
    return statSync(p).isDirectory() ? sources(p) : /\.(ts|tsx)$/.test(name) ? [p] : [];
  });
}

describe("No YouTube permission", () => {
  it("the app never asks Google for a YouTube scope (Google verification covers Calendar only)", () => {
    const root = join(__dirname, "../../..");
    const files = [...sources(join(root, "packages/core/src")), ...sources(join(root, "apps/web/src"))];
    expect(files.length).toBeGreaterThan(100);
    const asking = files.filter((f) => /auth\/youtube|youtube\.force-ssl|youtube-oauth/.test(readFileSync(f, "utf8")));
    expect(asking).toEqual([]);
  });
});

describe("YouTube live link", () => {
  it("takes watch, /live/, youtu.be and mobile links, and explains channel pages and other sites", () => {
    for (const ok of ["", "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "https://youtube.com/live/dQw4w9WgXcQ?feature=share", "https://youtu.be/dQw4w9WgXcQ?si=abc", "https://m.youtube.com/watch?v=dQw4w9WgXcQ&t=5"])
      expect(youtubeLiveLinkError(ok)).toBeNull();
    expect(youtubeLiveLinkError("https://www.youtube.com/@drmehta/live")).toMatch(/channel's page, not the stream/);
    expect(youtubeLiveLinkError("https://www.youtube.com/channel/UC123")).toMatch(/channel's page/);
    expect(youtubeLiveLinkError("https://vimeo.com/123")).toMatch(/isn't a YouTube live link/);
  });

  it("a live webinar saves only a YouTube live link; evergreen ones keep any video", () => {
    const base = { title: "W", description: "", status: "draft" as const, durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: null, dailyTimes: [] as string[], replayHours: 24, tags: [] as string[] };
    expect(webinarInput.safeParse({ ...base, kind: "live", startsAt: "2026-12-20T10:00", videoUrl: "https://youtu.be/dQw4w9WgXcQ" }).success).toBe(true);
    const bad = webinarInput.safeParse({ ...base, kind: "live", startsAt: "2026-12-20T10:00", videoUrl: "https://vimeo.com/1" });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.path).toEqual(["videoUrl"]);
    expect(webinarInput.safeParse({ ...base, kind: "evergreen", startsAt: null, dailyTimes: ["10:00"], videoUrl: "https://vimeo.com/1" }).success).toBe(true);
  });

  it("sets and reads a live webinar's link (admins only, live webinars only)", async () => {
    await expect(as(owner, (tx) => setWebinarLiveLink(tx, subAccountId, webinarId, "https://youtu.be/dQw4w9WgXcQ"))).rejects.toThrow("Only live webinars");
    await t.admin.update(webinars).set({ kind: "live", startsAt: new Date("2026-12-20T04:30:00Z") }).where(eq(webinars.id, webinarId));

    const set = await as(owner, (tx) => setWebinarLiveLink(tx, subAccountId, webinarId, "  https://www.youtube.com/live/dQw4w9WgXcQ?si=x  "));
    expect(set).toMatchObject({ kind: "live", liveLink: "https://www.youtube.com/live/dQw4w9WgXcQ?si=x", videoId: "dQw4w9WgXcQ", watchUrl: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" });
    expect(await as(staff, (tx) => getWebinarLiveLink(tx, subAccountId, webinarId))).toEqual(set);

    await expect(as(owner, (tx) => setWebinarLiveLink(tx, subAccountId, webinarId, "https://www.youtube.com/@drmehta/live"))).rejects.toThrow("channel's page");
    await expect(as(staff, (tx) => setWebinarLiveLink(tx, subAccountId, webinarId, "https://youtu.be/aaaaaaaaaaa"))).rejects.toThrow("Only admins");
    expect((await as(owner, (tx) => getWebinarLiveLink(tx, subAccountId, webinarId))).videoId).toBe("dQw4w9WgXcQ");

    expect(await as(owner, (tx) => setWebinarLiveLink(tx, subAccountId, webinarId, ""))).toMatchObject({ liveLink: null, videoId: null, watchUrl: null });

    // The Setup tab's save takes the same rule.
    const w = { title: "Live", description: "", kind: "live" as const, status: "draft" as const, durationMinutes: 60, timezone: "Asia/Kolkata", startsAt: "2026-12-20T10:00", dailyTimes: [] as string[], replayHours: 24, tags: [] as string[] };
    await expect(as(owner, (tx) => updateWebinar(tx, subAccountId, webinarId, { ...w, videoUrl: "https://example.com/x" }))).rejects.toThrow();
    await as(owner, (tx) => updateWebinar(tx, subAccountId, webinarId, { ...w, videoUrl: "https://youtu.be/dQw4w9WgXcQ" }));
    expect((await as(owner, (tx) => getWebinarLiveLink(tx, subAccountId, webinarId))).watchUrl).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });
});

describe("Old YouTube connection", () => {
  it("removing it revokes the saved sign-in at Google and deletes it and every stored broadcast", async () => {
    const calls: { url: string; body: Record<string, string> }[] = [];
    const f = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(input), body: Object.fromEntries(init?.body as URLSearchParams) });
      return new Response("{}", { status: 200 });
    }) as typeof fetch;
    await t.admin.insert(youtubeConnections).values({ agencyId, subAccountId, channelId: "UC1", channelTitle: "Dr Mehta Smiles", encryptedRefreshToken: encryptSecret("refresh-1"), connectedBy: owner });
    await t.admin.update(webinars).set({ youtube: { broadcastId: "b", streamId: "s", encryptedStreamKey: "v1.z", watchUrl: "https://youtu.be/bbbbbbbbbbb" }, videoUrl: "https://youtu.be/bbbbbbbbbbb" }).where(eq(webinars.id, webinarId));

    await expect(as(staff, (tx) => disconnectYouTube(tx, subAccountId, f))).rejects.toThrow("Only admins");
    await as(owner, (tx) => disconnectYouTube(tx, subAccountId, f));
    expect(calls).toEqual([{ url: "https://oauth2.googleapis.com/revoke", body: { token: "refresh-1" } }]);
    expect(await as(owner, (tx) => youtubeConnection(tx, subAccountId))).toBeNull();
    const [w] = await t.admin.select({ youtube: webinars.youtube, videoUrl: webinars.videoUrl }).from(webinars).where(eq(webinars.id, webinarId));
    expect(w).toEqual({ youtube: null, videoUrl: null });
  });
});
