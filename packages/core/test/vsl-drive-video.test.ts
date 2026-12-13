import { funnels, pages, webinars, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  assertNoNewDriveVideo,
  blankSection,
  createAgency,
  createSubAccount,
  createWebinar,
  funnelListHealth,
  getFunnel,
  instantiateFunnelTemplate,
  isGoogleDriveLink,
  NO_DRIVE_VIDEO,
  saveFunnelSettings,
  savePageContent,
  updatePaidVsl,
  updateWebinar,
} from "../src";
import { paidVslCall } from "../src/funnel-templates/paid-vsl";
import { parseFunnelSettings } from "../src/funnel-settings";

const videoItem = (settings: Record<string, unknown>) => paidVslCall.checklist({ settings: parseFunnelSettings(settings), webinarId: null }).find((c) => c.key === "video")!;

// Paid VSL and evergreen webinar videos take no new Google Drive links (docs/FUNNELS.md "Videos for VSLs and
// webinars"); a Drive link saved before keeps working and can be saved again unchanged.
process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
process.env.APP_URL = "https://crm.example.test";

const DRIVE = "https://drive.google.com/file/d/1AbCdEfGhIjKlMn_op-QrStUv/view?usp=sharing";
const DRIVE2 = "https://drive.google.com/file/d/1ZyXwVuTsRqPoNm_lk-JiHgFe/view";
const LIBRARY = "https://abc.supabase.co/storage/v1/object/public/media/acct/videos/vsl.mp4";

let t: TestDb;
let owner: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: owner }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Coach Co" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("isGoogleDriveLink / assertNoNewDriveVideo", () => {
  it("spots Drive file links only", () => {
    expect(isGoogleDriveLink(DRIVE)).toBe(true);
    expect(isGoogleDriveLink("https://drive.usercontent.google.com/download?id=1AbC&export=download")).toBe(true);
    expect(isGoogleDriveLink("https://docs.google.com/file/d/1AbCdEfGhIjKlMn/edit")).toBe(true);
    expect(isGoogleDriveLink("https://docs.google.com/document/d/1AbCdEfGhIjKlMn/edit")).toBe(false);
    expect(isGoogleDriveLink("https://youtu.be/dQw4w9WgXcQ")).toBe(false);
    expect(isGoogleDriveLink(LIBRARY)).toBe(false);
    expect(isGoogleDriveLink("")).toBe(false);
    expect(isGoogleDriveLink(null)).toBe(false);
  });

  it("refuses a new Drive link and allows the saved one", () => {
    expect(() => assertNoNewDriveVideo(DRIVE)).toThrow(NO_DRIVE_VIDEO);
    expect(() => assertNoNewDriveVideo(DRIVE, [DRIVE2])).toThrow(NO_DRIVE_VIDEO);
    expect(() => assertNoNewDriveVideo(` ${DRIVE} `, [DRIVE])).not.toThrow();
    expect(() => assertNoNewDriveVideo("https://vimeo.com/42")).not.toThrow();
    expect(() => assertNoNewDriveVideo("")).not.toThrow();
    expect(() => assertNoNewDriveVideo(undefined)).not.toThrow();
  });
});

describe("paid VSL funnels", () => {
  it("can't be made with a Drive video", async () => {
    await expect(
      as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "Drive VSL", settings: { price: "₹99", videoUrl: DRIVE } })),
    ).rejects.toThrow(NO_DRIVE_VIDEO);
  });

  it("settings refuse a new Drive link, keep a saved one, and the funnel flags it", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "Library VSL", settings: { price: "₹99", videoUrl: LIBRARY } }));
    const settings = async () => (await as((tx) => getFunnel(tx, subAccountId, id)))!.settings as Record<string, unknown>;
    await expect(as(async (tx) => saveFunnelSettings(tx, scope(), id, { ...(await settings()), videoUrl: DRIVE }))).rejects.toThrow(NO_DRIVE_VIDEO);
    expect((await settings()).videoUrl).toBe(LIBRARY);
    await expect(as((tx) => updatePaidVsl(tx, scope(), id, { videoUrl: DRIVE }))).rejects.toThrow(NO_DRIVE_VIDEO);

    // A funnel saved with a Drive link before this change: saving the same link again is fine, a different one isn't.
    const [row] = await t.admin.select({ settings: funnels.settings }).from(funnels).where(eq(funnels.id, id));
    await t.admin.update(funnels).set({ settings: { ...(row!.settings as object), videoUrl: DRIVE }, status: "published" }).where(eq(funnels.id, id));
    await as(async (tx) => saveFunnelSettings(tx, scope(), id, { ...(await settings()), price: "₹149" }));
    expect(await settings()).toMatchObject({ videoUrl: DRIVE, price: "₹149" });
    await expect(as(async (tx) => saveFunnelSettings(tx, scope(), id, { ...(await settings()), videoUrl: DRIVE2 }))).rejects.toThrow(NO_DRIVE_VIDEO);

    // The checklist and the Funnels list ask to replace it.
    const item = videoItem(await settings());
    expect(item).toMatchObject({ label: "Replace the Google Drive video", done: false });
    const health = await as(async (tx) => funnelListHealth(tx, subAccountId, [{ id, status: "published", settings: await settings() }]));
    expect(health[id]?.join(" ")).toContain("Google Drive link");

    // Replacing it with a Library MP4 clears both.
    await as(async (tx) => saveFunnelSettings(tx, scope(), id, { ...(await settings()), videoUrl: LIBRARY }));
    expect(videoItem(await settings())).toMatchObject({ done: true });
    const after = await as(async (tx) => funnelListHealth(tx, subAccountId, [{ id, status: "published", settings: await settings() }]));
    expect((after[id] ?? []).join(" ")).not.toContain("Google Drive");
  });

  it("the watch page's player refuses a new Drive link and keeps a saved one", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "Watch VSL", settings: { price: "₹99", videoUrl: LIBRARY } }));
    const watch = (await as((tx) => getFunnel(tx, subAccountId, id)))!.steps.find((s) => s.key === "watch")!.pageId!;
    const content = async () => (await t.admin.select({ content: pages.content }).from(pages).where(eq(pages.id, watch)))[0]!.content as { sections: Record<string, unknown>[] };
    const withVideo = (c: { sections: Record<string, unknown>[] }, videoUrl: string) => ({ ...c, sections: c.sections.map((s) => (s.type === "vsl_watch" ? { ...s, videoUrl } : s)) });

    await expect(as(async (tx) => savePageContent(tx, subAccountId, watch, withVideo(await content(), DRIVE)))).rejects.toThrow(NO_DRIVE_VIDEO);
    await expect(as((tx) => updatePaidVsl(tx, scope(), id, { player: { videoUrl: DRIVE } }))).rejects.toThrow(NO_DRIVE_VIDEO);
    await as(async (tx) => savePageContent(tx, subAccountId, watch, withVideo(await content(), "https://vimeo.com/42")));

    // Saved before this change: it stays, and the page can still be saved.
    await t.admin.update(pages).set({ content: withVideo(await content(), DRIVE) }).where(eq(pages.id, watch));
    await as(async (tx) => savePageContent(tx, subAccountId, watch, { ...(await content()) }));
    expect((await content()).sections.find((s) => s.type === "vsl_watch")).toMatchObject({ videoUrl: DRIVE });
    await expect(as(async (tx) => savePageContent(tx, subAccountId, watch, withVideo(await content(), DRIVE2)))).rejects.toThrow(NO_DRIVE_VIDEO);
  });

  it("ordinary page Video sections still take Drive links", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "paid_vsl_call", name: "Sales VSL", settings: { price: "₹99" } }));
    const sales = (await as((tx) => getFunnel(tx, subAccountId, id)))!.steps.find((s) => s.key === "sales")!.pageId!;
    const [p] = await t.admin.select({ content: pages.content }).from(pages).where(eq(pages.id, sales));
    const c = p!.content as { sections: Record<string, unknown>[] };
    await as((tx) => savePageContent(tx, subAccountId, sales, { ...c, sections: [...c.sections, { ...blankSection("video"), id: "vid1", videoUrl: DRIVE }] }));
  });
});

describe("evergreen webinars", () => {
  const base = { description: "", kind: "evergreen" as const, startsAt: "", status: "draft" as const, joinUrl: "", durationMinutes: 60, timezone: "Asia/Kolkata", dailyTimes: ["11:00"], replayHours: 24, tags: [] };

  it("refuse a new Drive video and keep a saved one", async () => {
    const id = await as((tx) => createWebinar(tx, scope(), "Evergreen"));
    await expect(as((tx) => updateWebinar(tx, subAccountId, id, { ...base, title: "Evergreen", videoUrl: DRIVE }))).rejects.toThrow(NO_DRIVE_VIDEO);
    await as((tx) => updateWebinar(tx, subAccountId, id, { ...base, title: "Evergreen", videoUrl: LIBRARY }));

    await t.admin.update(webinars).set({ videoUrl: DRIVE }).where(eq(webinars.id, id));
    await as((tx) => updateWebinar(tx, subAccountId, id, { ...base, title: "Evergreen 2", videoUrl: DRIVE }));
    const [w] = await t.admin.select({ title: webinars.title, videoUrl: webinars.videoUrl }).from(webinars).where(eq(webinars.id, id));
    expect(w).toEqual({ title: "Evergreen 2", videoUrl: DRIVE });
    await expect(as((tx) => updateWebinar(tx, subAccountId, id, { ...base, title: "Evergreen 2", videoUrl: DRIVE2 }))).rejects.toThrow(NO_DRIVE_VIDEO);
  });
});
