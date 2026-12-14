import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  agencyLibraryAccountId,
  createAgency,
  createSubAccount,
  getAgencyOnboardingVideo,
  getOnboardingVideoFor,
  markOnboardingVideoSeen,
  onboardingVideoPosterUrl,
  onboardingVideoTakesPoster,
  onboardingVideoUrl,
  setAgencyOnboardingVideo,
  setSubAccountManagement,
  startAgencyDelivery,
} from "../src";

// Onboarding video (docs/ONBOARDING-REVAMP.md "Onboarding video", 1209/1210).

describe("onboarding video address", () => {
  it("takes video links and Library files, and clears on empty", () => {
    for (const ok of ["https://youtu.be/abcdefgh", "https://vimeo.com/123456", "https://www.loom.com/share/0123456789abcdef0123", "https://media.example.com/a/b/video.mp4"]) expect(onboardingVideoUrl.parse(ok)).toBe(ok);
    expect(onboardingVideoUrl.parse("  ")).toBeNull();
    expect(onboardingVideoPosterUrl.parse(" https://files.example.com/a/poster.jpg ")).toBe("https://files.example.com/a/poster.jpg");
    expect(onboardingVideoPosterUrl.parse("")).toBeNull();
    for (const no of ["http://x.com/a.jpg", "javascript:alert(1)", 'https://x.com/a.jpg" onerror="x', `https://x.com/${"a".repeat(2000)}.jpg`]) expect(onboardingVideoPosterUrl.safeParse(no).success, no).toBe(false);
    // Only a video file shows it; YouTube and the like show their own thumbnail.
    expect(onboardingVideoTakesPoster("https://media.example.com/a/b/video.mp4")).toBe(true);
    expect(onboardingVideoTakesPoster("https://youtu.be/abcdefgh")).toBe(false);
    expect(onboardingVideoTakesPoster(null)).toBe(false);
    for (const no of ["http://youtu.be/abcdefgh", "https://example.com/page", "javascript:alert(1)", `https://x.com/${"a".repeat(2000)}.mp4`]) expect(onboardingVideoUrl.safeParse(no).success, no).toBe(false);
  });
});

let t: TestDb;
let owner: string;
let client: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const VIDEO = "https://youtu.be/abcdefgh";

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("video-owner@example.com");
  client = await t.createUser("video-client@example.com");
  outsider = await t.createUser("video-outsider@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "Video Agency", slug: "video-agency" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Video Clinic" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: client, role: "user", modules: ["onboarding"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("onboarding video (database)", () => {
  it("needs client delivery started, and only the agency's managers set it", async () => {
    await expect(as(owner, (tx) => setAgencyOnboardingVideo(tx, agencyId, VIDEO))).rejects.toThrow(/set up client delivery first/i);
    await as(owner, (tx) => startAgencyDelivery(tx, agencyId, null));
    expect(await as(owner, (tx) => setAgencyOnboardingVideo(tx, agencyId, VIDEO))).toBe(VIDEO);
    expect(await as(owner, (tx) => getAgencyOnboardingVideo(tx, agencyId))).toEqual({ started: true, url: VIDEO, posterUrl: null });
    // The client's people and outsiders can't change it (or read the agency's row).
    await expect(as(client, (tx) => setAgencyOnboardingVideo(tx, agencyId, "https://youtu.be/zzzzzzzz"))).rejects.toThrow();
    await expect(as(outsider, (tx) => setAgencyOnboardingVideo(tx, agencyId, "https://youtu.be/zzzzzzzz"))).rejects.toThrow();
    expect((await as(client, (tx) => getAgencyOnboardingVideo(tx, agencyId))).url).toBeNull();
    // Not even with a bad address written straight to the table.
    await expect(t.admin.execute(sql`update public.agency_delivery set onboarding_video_url = 'http://x.mp4' where agency_id = ${agencyId}::uuid`)).rejects.toThrow();
  });

  it("gives the client the address through app.onboarding_video, and remembers their dismissal per account", async () => {
    expect(await as(client, (tx) => getOnboardingVideoFor(tx, client, subAccountId))).toEqual({ url: VIDEO, posterUrl: null, seen: false });
    expect((await as(outsider, (tx) => getOnboardingVideoFor(tx, outsider, subAccountId))).url).toBeNull();
    await as(client, (tx) => tx.execute(sql`insert into public.user_preferences (user_id, prefs) values (${client}::uuid, '{"theme":"dark","onboardingVideoSeen":"junk"}'::jsonb)`));
    await as(client, (tx) => markOnboardingVideoSeen(tx, client, subAccountId));
    expect(await as(client, (tx) => getOnboardingVideoFor(tx, client, subAccountId))).toEqual({ url: VIDEO, posterUrl: null, seen: true });
    const [prefs] = await t.admin.execute<{ prefs: Record<string, unknown> }>(sql`select prefs from public.user_preferences where user_id = ${client}::uuid`);
    expect(prefs!.prefs.theme).toBe("dark");
    // Someone else can't mark it for them (their own row only).
    await as(outsider, (tx) => markOnboardingVideoSeen(tx, outsider, subAccountId));
    await expect(as(outsider, (tx) => markOnboardingVideoSeen(tx, client, subAccountId))).rejects.toThrow();
  });

  it("is only for managed client accounts, and clears on empty", async () => {
    await as(owner, (tx) => setSubAccountManagement(tx, subAccountId, "self"));
    expect((await as(client, (tx) => getOnboardingVideoFor(tx, client, subAccountId))).url).toBeNull();
    await as(owner, (tx) => setSubAccountManagement(tx, subAccountId, "managed"));
    expect(await as(owner, (tx) => setAgencyOnboardingVideo(tx, agencyId, ""))).toBeNull();
    expect((await as(client, (tx) => getOnboardingVideoFor(tx, client, subAccountId))).url).toBeNull();
  });

  it("gives the client a video file's poster through app.onboarding_video_poster; links show their own", async () => {
    const FILE = "https://files.example.com/own/09%20Onboarding/welcome.mp4";
    const POSTER = "https://files.example.com/own/09%20Onboarding/asr-onboarding-poster.jpg";
    await as(owner, (tx) => setAgencyOnboardingVideo(tx, agencyId, FILE, POSTER));
    expect(await as(owner, (tx) => getAgencyOnboardingVideo(tx, agencyId))).toEqual({ started: true, url: FILE, posterUrl: POSTER });
    expect(await as(client, (tx) => getOnboardingVideoFor(tx, client, subAccountId))).toMatchObject({ url: FILE, posterUrl: POSTER });
    expect((await as(outsider, (tx) => getOnboardingVideoFor(tx, outsider, subAccountId))).posterUrl).toBeNull();
    // Leaving the poster out keeps it; a YouTube video doesn't show it.
    await as(owner, (tx) => setAgencyOnboardingVideo(tx, agencyId, VIDEO));
    expect((await as(owner, (tx) => getAgencyOnboardingVideo(tx, agencyId))).posterUrl).toBe(POSTER);
    expect((await as(client, (tx) => getOnboardingVideoFor(tx, client, subAccountId))).posterUrl).toBeNull();
    // Bad addresses are refused, here and in the table; the client can't set it; empty removes it.
    expect(() => onboardingVideoPosterUrl.parse("http://x.com/a.jpg")).toThrow();
    await expect(as(owner, (tx) => setAgencyOnboardingVideo(tx, agencyId, FILE, "http://x.com/a.jpg"))).rejects.toThrow();
    await expect(t.admin.execute(sql`update public.agency_delivery set onboarding_video_poster_url = 'http://x.jpg' where agency_id = ${agencyId}::uuid`)).rejects.toThrow();
    await expect(as(client, (tx) => tx.execute(sql`update public.agency_delivery set onboarding_video_poster_url = 'https://evil.example/x.jpg' where agency_id = ${agencyId}::uuid returning agency_id`))).resolves.toHaveLength(0);
    await as(owner, (tx) => setAgencyOnboardingVideo(tx, agencyId, FILE, ""));
    expect(await as(owner, (tx) => getAgencyOnboardingVideo(tx, agencyId))).toEqual({ started: true, url: FILE, posterUrl: null });
    await as(owner, (tx) => setAgencyOnboardingVideo(tx, agencyId, ""));
  });

  it("finds the agency's own account for the Library picker", async () => {
    expect(await as(owner, (tx) => agencyLibraryAccountId(tx, agencyId))).toBeNull();
    const own = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Our own" }));
    await t.admin.execute(sql`update public.sub_accounts set kind = 'internal' where id = ${own}::uuid`);
    expect(await as(owner, (tx) => agencyLibraryAccountId(tx, agencyId))).toBe(own);
  });
});
