import { agencyMembers, aiJobs, aiSkills, mediaAssets, platformAdmins, studioItems, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  approveImages,
  buildInventory,
  camInputsSchema,
  createAgency,
  createSubAccount,
  cutoutBackground,
  enqueueJob,
  fitExact,
  fitSafeZone,
  imagePrompt,
  qaPrompt,
  STORY_SAFE,
  getJob,
  instantiateFunnelTemplate,
  listMedia,
  logoBox,
  parseBatchOutput,
  redoImages,
  retryJob,
  reviewDecide,
  runAiJobs,
  saveAgencyAiKey,
  serverMediaStorage,
  sendForReview,
  setAgencySuperadminKey,
  sizeFor,
  type BatchClient,
  type CamInputs,
  type ImageItem,
  type ImageRequest,
  type MediaStorage,
  type TextRequest,
} from "../src";

process.env.APP_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");

let t: TestDb;
const u: Record<"owner" | "staff" | "clientAdmin" | "platform", string> = {} as never;
let agencyId: string;
let subA: string;
let funnelId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const service = <T>(fn: (tx: UserTx) => Promise<T>) => withService(t.admin, fn);
const errorOf = (p: Promise<unknown>) => p.then(() => null, (e: Error & { cause?: Error }) => e.cause?.message ?? e.message);

const LOGO = "https://cdn.example.com/logo.png";
const inputs: Partial<CamInputs> = {
  courseName: "Smile Bright",
  umName: "The 3-Step Glow Method",
  price: "₹699",
  modules: ["Foundations", "Daily routine"],
  bonuses: [{ title: "Whitening checklist" }],
  logoUrl: LOGO,
  brandColors: ["#0f766e"],
};

/** A PNG of the given size with a red band across the top tenth (to tell a crop from a stretch). */
const png = (w: number, h: number) =>
  sharp({ create: { width: w, height: h, channels: 3, background: "#2244aa" } })
    .composite([{ input: { create: { width: w, height: Math.round(h / 10), channels: 3, background: "#ff0000" } }, top: 0, left: 0 }])
    .png()
    .toBuffer();

/** In-memory Storage: media paths and the public logo URL. */
function fakeStorage() {
  const files = new Map<string, Buffer>();
  const storage: MediaStorage = {
    put: async (p, d) => void files.set(p, d),
    get: async (p) => {
      if (p === LOGO) return sharp({ create: { width: 400, height: 200, channels: 4, background: "#ffffff" } }).png().toBuffer();
      const f = files.get(p);
      if (!f) throw new Error(`missing ${p}`);
      return f;
    },
    publicUrl: (p) => `https://files.example.com/${p}`,
    skillAssets: async () => ["ai-skills/cam-digital-product-mockup-creator/v1/assets/layout.png"],
    skillAsset: async () => png(1536, 768),
    signSkillAsset: async (p) => `https://signed.example.com/${p}`,
  };
  return { files, storage };
}

/** Scripted text model (plans and vision checks) plus an image provider that records requests. */
function fakes(answers: unknown[], imageSize: [number, number] = [1024, 1536]) {
  const textCalls: TextRequest[] = [];
  const imageCalls: ImageRequest[] = [];
  return {
    textCalls,
    imageCalls,
    text: async (req: TextRequest) => {
      textCalls.push(req);
      const next = answers.shift();
      if (next === undefined) throw new Error(`no scripted answer for: ${req.prompt.slice(0, 80)}`);
      return { text: JSON.stringify(next), usage: { inputTokens: 500, outputTokens: 200 } };
    },
    image: async (req: ImageRequest) => {
      imageCalls.push(req);
      return { b64: (await png(imageSize[0], imageSize[1])).toString("base64"), usage: { imageCount: 1, quality: req.quality ?? "medium" } };
    },
  };
}
const plan = (keys: string[]) => ({ style: "Teal and white, soft studio light, bold sans-serif.", prompts: keys.map((key) => ({ key, prompt: `Design for ${key}` })) });
const PASS = { pass: true, issues: [] };
const FAIL = (issue: string) => ({ pass: false, issues: [issue] });
const items = async (jobId: string) => ((await t.admin.select().from(aiJobs).where(eq(aiJobs.id, jobId)))[0]!.state as { items: ImageItem[] }).items;

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "clientAdmin", "platform"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.execute(sql`update agencies set plan = 'unlimited' where id = ${agencyId}`);
  subA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subA, userId: u.clientAdmin, role: "admin" });
  await t.admin.insert(platformAdmins).values({ userId: u.platform, role: "owner" });
  await as(u.platform, (tx) => setAgencySuperadminKey(tx, agencyId, "project_studio.generate", true));
  await as(u.owner, (tx) => saveAgencyAiKey(tx, agencyId, { provider: "anthropic", apiKey: "sk-ant-test-1234567890" }));
  await as(u.owner, (tx) => saveAgencyAiKey(tx, agencyId, { provider: "openai", apiKey: "sk-openai-test-1234567890" })); // OpenAI makes images by default
  funnelId = (await as(u.owner, (tx) => instantiateFunnelTemplate(tx, { agencyId, subAccountId: subA, userId: u.owner }, { type: "cam", name: "Smile CAM" }))).id;
  for (const slug of ["cam-digital-product-mockup-creator", "cam-image-ad-designer"]) {
    await t.admin.insert(aiSkills).values({ slug, title: slug, kind: "image", jobType: "image", systemPrompt: `You are the ${slug} skill. Follow the layout reference.`, storagePrefix: `${slug}/v1/` });
  }
});

afterAll(async () => {
  await t?.cleanup();
});

describe("sizes, fitting and the inventory", () => {
  it("asks each provider for the closest shape, then fits exactly with a crop (never a stretch)", async () => {
    expect(sizeFor("openai", "gpt-image-2.6", 1080, 1350)).toEqual({ size: "1088x1360" });
    expect(sizeFor("openai", "gpt-image-2.6", 1280, 720)).toEqual({ size: "1280x720" });
    expect(sizeFor("openai", "gpt-image-1", 1080, 1920)).toEqual({ size: "1024x1536" });
    expect(sizeFor("xai", "grok-imagine-image-2.0", 1080, 1350)).toEqual({ aspectRatio: "3:4" });
    expect(sizeFor("xai", "grok-imagine-image-2.0", 1080, 1920)).toEqual({ aspectRatio: "9:16" });
    const out = await fitExact(await png(1024, 1536), 1080, 1080);
    expect(await sharp(out).metadata()).toMatchObject({ width: 1080, height: 1080 });
    // The red band at the top was cropped away; a stretch would have kept it.
    const { data } = await sharp(out).extract({ left: 540, top: 2, width: 1, height: 1 }).raw().toBuffer({ resolveWithObject: true });
    expect(data[0]).toBeLessThan(100);
    expect(logoBox(1080, 1920).top / 1920).toBeGreaterThan(0.14); // 9:16 keeps the logo below Meta's top bar
  });

  it("makes a box per module and bonus plus the bundle (no box for the standard inclusions); ads in three recomposed sizes", () => {
    const cam = camInputsSchema.parse(inputs);
    const mock = buildInventory("mockups", cam);
    expect(mock.map((i) => [i.key, i.title])).toEqual([
      ["module_box:1", "Foundations"],
      ["module_box:2", "Daily routine"],
      ["bonus_box:1", "Whitening checklist"],
      ["mega_bundle", "Smile Bright"],
    ]);
    expect(JSON.stringify(mock)).not.toMatch(/Community Access|Assessment Call/);
    expect(buildInventory("lms_banners", cam).every((i) => i.w === 1280 && i.h === 720)).toBe(true);
    const ads = buildInventory("image_ads", cam, [{ angle: "Busy moms", onImage: { preheadline: "", headline: "Whiter smile in 30 days", sub: "", bullets: [], course: "Smile Bright", price: "₹699", cta: "Join now", noLine: "NO clinic visits", evenIf: "" }, primaryText: "x", headlines: ["a", "b"] }]);
    expect(ads.map((i) => `${i.key} ${i.w}x${i.h}`)).toEqual(["ad:1:1x1 1080x1080", "ad:1:4x5 1080x1350", "ad:1:9x16 1080x1920"]);
    expect(ads[1]!.refs[0]).toBe("ad:1:1x1"); // recomposed from the accepted square, not cropped
    // 9:16: the Stories/Reels layout goes into the image prompt, and the check asks for the safe zone separately.
    const story = ads[2]!;
    expect(imagePrompt(story, "image_ads", "style")).toContain("THIS IMAGE IS 9:16 FOR META STORIES AND REELS");
    expect(imagePrompt(ads[0]!, "image_ads", "style")).not.toContain("THIS IMAGE IS 9:16");
    expect(qaPrompt(story, "image_ads", { logo: true, master: true })).toMatch(/above y=269px.*below y=1536px/);
    expect(qaPrompt(story, "image_ads", { logo: true, master: true })).toContain('"safe_zone"');
    expect(qaPrompt(ads[1]!, "image_ads", { logo: true, master: true })).not.toContain("safe_zone");
    expect(parseBatchOutput('{"custom_id":"a","response":{"status_code":200,"body":{"data":[{"b64_json":"QQ=="}]}}}\n{"custom_id":"b","response":{"status_code":400}}')).toEqual(new Map([["a", "QQ=="], ["b", null]]));
  });
});

describe("transparent product boxes and bundle", () => {
  // A white canvas with an orange "box" holding a white label, and a soft grey edge.
  const scene = (bg = { r: 255, g: 255, b: 255 }) =>
    sharp({ create: { width: 400, height: 200, channels: 3, background: bg } })
      .composite([
        { input: { create: { width: 204, height: 104, channels: 3, background: { r: 245, g: 245, b: 245 } } }, left: 98, top: 48 },
        { input: { create: { width: 200, height: 100, channels: 3, background: { r: 244, g: 163, b: 0 } } }, left: 100, top: 50 },
        { input: { create: { width: 60, height: 20, channels: 3, background: { r: 255, g: 255, b: 255 } } }, left: 170, top: 90 },
      ])
      .png()
      .toBuffer();
  const alphaAt = async (img: Buffer, x: number, y: number) => (await sharp(img).ensureAlpha().extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())[3];

  it("clears the background joined to the edges (white on the box stays) and trims the bundle to its contents", async () => {
    const out = await cutoutBackground(await scene());
    expect(out.cut).toBe(true);
    expect(await sharp(out.data).metadata()).toMatchObject({ width: 400, height: 200, hasAlpha: true });
    expect(await alphaAt(out.data, 5, 5)).toBe(0);
    expect(await alphaAt(out.data, 150, 70)).toBe(255); // the box
    expect(await alphaAt(out.data, 200, 100)).toBe(255); // the white label on it
    const trimmed = await cutoutBackground(await scene(), { trim: true });
    expect(trimmed.width).toBeLessThan(230);
    expect(trimmed.height).toBeLessThan(120);
    expect(await sharp(trimmed.data).metadata()).toMatchObject({ width: trimmed.width, height: trimmed.height });
    // Already transparent: kept, and still trimmed.
    const again = await cutoutBackground(out.data, { trim: true });
    expect(again).toMatchObject({ cut: true, width: trimmed.width, height: trimmed.height });
  });

  it("leaves a busy or nearly empty image alone", async () => {
    const busy = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#ffffff" } })
      .composite([{ input: { create: { width: 50, height: 100, channels: 3, background: "#123456" } }, left: 0, top: 0 }, { input: { create: { width: 25, height: 100, channels: 3, background: "#ab3456" } }, left: 75, top: 0 }])
      .png()
      .toBuffer();
    expect((await cutoutBackground(busy)).cut).toBe(false);
    const blank = await sharp({ create: { width: 100, height: 100, channels: 3, background: "#ffffff" } }).png().toBuffer();
    const r = await cutoutBackground(blank, { trim: true });
    expect(r).toMatchObject({ cut: false, width: 100, height: 100 });
  });
});

describe("9:16 safe zone", () => {
  it("shrinks the whole design into the area Stories and Reels leave clear, over a blurred copy of itself", async () => {
    // A blue design with a red band across its top 10% (where a headline might be).
    const out = await fitSafeZone(await png(1080, 1920), 1080, 1920);
    expect(await sharp(out).metadata()).toMatchObject({ width: 1080, height: 1920 });
    const px = async (x: number, y: number) => [...(await sharp(out).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())];
    const top = Math.ceil(1920 * STORY_SAFE.top);
    const bottom = 1920 - Math.ceil(1920 * STORY_SAFE.bottom);
    // The red band now starts just inside the safe area, sharp (not blurred).
    expect((await px(540, top + 10))[0]).toBeGreaterThan(240);
    expect((await px(540, top + 10))[2]).toBeLessThan(15);
    // Above and below the safe area there's only the darker, blurred background (no sharp design).
    const above = await px(540, top - 30);
    expect(above[0]).toBeLessThan(240);
    const below = await px(540, bottom + 30);
    expect(below[2]).toBeLessThan(0xaa); // darker than the design's blue
    // The design keeps its shape and sits between the bands.
    expect((await px(540, bottom - 5))[2]).toBeGreaterThan(0xa0);
  });
});

describe("skill assets in Storage", () => {
  it("are read from the ai-skills bucket by their key inside it (the stored folder starts with the bucket's name)", async () => {
    const urls: string[] = [];
    const bodies: unknown[] = [];
    const f = (async (url: string | URL, init?: RequestInit) => {
      urls.push(String(url));
      if (String(url).endsWith("/object/list/ai-skills")) {
        const { prefix } = JSON.parse(String(init!.body)) as { prefix: string };
        bodies.push(prefix);
        const rows = prefix === "cam-digital-product-mockup-creator/v1/" ? [{ name: "assets", id: null }] : prefix === "cam-digital-product-mockup-creator/v1/assets/" ? [{ name: "layout.png", id: "1" }] : [];
        return new Response(JSON.stringify(rows), { status: 200 });
      }
      if (String(url).includes("/object/sign/")) return new Response(JSON.stringify({ signedURL: "/object/sign/x?token=t" }), { status: 200 });
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    }) as typeof fetch;
    const storage = serverMediaStorage({ NEXT_PUBLIC_SUPABASE_URL: "https://proj.supabase.co", SUPABASE_SECRET_KEY: "sb_secret_test" }, f);
    const files = await storage.skillAssets("ai-skills/cam-digital-product-mockup-creator/v1/");
    expect(bodies).toEqual(["cam-digital-product-mockup-creator/v1/", "cam-digital-product-mockup-creator/v1/assets/"]);
    expect(files).toEqual(["ai-skills/cam-digital-product-mockup-creator/v1/assets/layout.png"]);
    await storage.skillAsset(files[0]!);
    await storage.signSkillAsset(files[0]!);
    expect(urls.slice(-2)).toEqual([
      "https://proj.supabase.co/storage/v1/object/ai-skills/cam-digital-product-mockup-creator/v1/assets/layout.png",
      "https://proj.supabase.co/storage/v1/object/sign/ai-skills/cam-digital-product-mockup-creator/v1/assets/layout.png",
    ]);
  });
});

describe("image generators", () => {
  let mockJob: string;
  const store = fakeStorage();

  it("need a funnel, the logo, the mockups before banners and approved ad copy before ads", async () => {
    expect(await errorOf(as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "mockups", funnelId, inputs: { ...inputs, logoUrl: "" } })))).toMatch(/Fill these in first: Logo/);
    expect(await errorOf(as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "mockups", funnelId: null, inputs })))).toMatch(/pick the funnel/i);
    expect(await errorOf(as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "lms_banners", funnelId, inputs })))).toMatch(/mockups for this funnel first/);
    expect(await errorOf(as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "image_ads", funnelId, inputs })))).toMatch(/approve the image ad copy/i);
    expect(await errorOf(as(u.clientAdmin, (tx) => enqueueJob(tx, subA, { kind: "mockups", funnelId, inputs })))).toMatch(/permission/);
  });

  it("mockups: master first, each image checked, repaired up to twice then flagged, saved to Product Boxes at exact sizes", async () => {
    mockJob = await as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "mockups", funnelId, inputs }));
    const f = fakes([plan(["module_box:1", "module_box:2", "bonus_box:1", "mega_bundle"]), FAIL("Title misspelt"), PASS, PASS, FAIL("Logo missing"), FAIL("Logo missing"), FAIL("Logo missing"), PASS]);
    const r = await runAiJobs(service, { text: f.text, image: f.image, storage: store.storage, env: {} });
    expect(r).toMatchObject({ claimed: 1, finished: 1, failed: 0 });
    expect(f.textCalls[0]!.cachedSystem![0]).toContain("cam-digital-product-mockup-creator");
    expect(f.textCalls[0]!.prompt).toContain('Exact title: "Foundations"');
    expect(f.imageCalls).toHaveLength(7);
    expect(f.imageCalls[0]!.references).toHaveLength(1); // the master gets the real logo
    expect(f.imageCalls[1]!.prompt).toContain("Fix these problems from the last attempt: Title misspelt");
    expect(f.imageCalls[2]!.references).toHaveLength(2); // later boxes: the accepted master + logo
    expect(f.imageCalls[6]!.references).toHaveLength(3); // bundle: master, logo, the skill's layout reference
    expect(f.imageCalls[0]).toMatchObject({ provider: "openai", size: "1024x1536", quality: "medium" });
    // Vision checks see the image, the real logo and (after the master) the master.
    expect(f.textCalls[1]!.images).toHaveLength(2);
    expect(f.textCalls[3]!.images).toHaveLength(3);
    const job = await as(u.staff, (tx) => getJob(tx, subA, mockJob));
    expect(job).toMatchObject({ status: "needs_review", output: { done: 3, flagged: ["bonus_box:1"] } });
    const list = await items(mockJob);
    expect(list.find((i) => i.key === "bonus_box:1")).toMatchObject({ status: "flagged", issues: ["Logo missing"] });
    const media = await as(u.staff, (tx) => listMedia(tx, subA, { folder: "product_boxes" }));
    expect(media.map((m) => [m.role, m.width, m.height, m.generated, m.quality]).sort()).toEqual([
      ["bonus_box:1", 1024, 1536, true, "medium"],
      ["mega_bundle", 1536, 768, true, "medium"],
      ["module_box:1", 1024, 1536, true, "medium"],
      ["module_box:2", 1024, 1536, true, "medium"],
    ]);
    const bundle = list.find((i) => i.key === "mega_bundle")!;
    expect(await sharp(store.files.get(bundle.path!)!).metadata()).toMatchObject({ width: 1536, height: 768 });
    // Cost: 7 images at the price book's OpenAI $0.03 (medium), plus the text calls.
    const [usage] = await t.admin.execute<{ images: number; qa: number }>(sql`select sum(image_count)::int as images, count(*) filter (where job_type = 'vision_qa')::int as qa from ai_usage_events where job_id = ${mockJob}`);
    expect(usage).toEqual({ images: 7, qa: 7 });
    expect(Number(job!.costUsd)).toBeGreaterThan(0.21);
  });

  it("redo re-runs only the chosen images with the note; approve re-renders at high quality and keeps the draft", async () => {
    const before = await items(mockJob);
    expect(await errorOf(as(u.clientAdmin, (tx) => redoImages(tx, mockJob, ["bonus_box:1"], "x")))).toMatch(/permission/);
    await as(u.staff, (tx) => redoImages(tx, mockJob, ["bonus_box:1"], "Use the gold accent"));
    const f = fakes([PASS]);
    await runAiJobs(service, { text: f.text, image: f.image, storage: store.storage, env: {} });
    expect(f.imageCalls).toHaveLength(1);
    expect(f.imageCalls[0]!.prompt).toContain("The client asked: Use the gold accent");
    const after = await items(mockJob);
    expect(after.find((i) => i.key === "bonus_box:1")!.status).toBe("done");
    expect(after.find((i) => i.key === "module_box:2")!.path).toBe(before.find((i) => i.key === "module_box:2")!.path);

    const draftPath = after.find((i) => i.key === "module_box:2")!.path!;
    await as(u.staff, (tx) => approveImages(tx, mockJob, ["module_box:2"]));
    const g = fakes([PASS]);
    await runAiJobs(service, { text: g.text, image: g.image, storage: store.storage, env: {} });
    expect(g.imageCalls).toMatchObject([{ quality: "high" }]);
    const [asset] = await t.admin.select().from(mediaAssets).where(and(eq(mediaAssets.jobId, mockJob), eq(mediaAssets.role, "module_box:2")));
    expect(asset).toMatchObject({ quality: "high", draftPath });
    expect(asset!.path).not.toBe(draftPath);
    expect((await as(u.staff, (tx) => getJob(tx, subA, mockJob)))!.status).toBe("needs_review");
  });

  it("LMS banners: exactly 1280x720, in the mockups' style, with the real logo placed on top", async () => {
    const id = await as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "lms_banners", funnelId, inputs }));
    const f = fakes([plan(["lms_banner:course", "lms_banner:module:1", "lms_banner:module:2", "lms_banner:bonus:1"]), PASS, PASS, PASS, PASS], [1536, 1024]);
    await runAiJobs(service, { text: f.text, image: f.image, storage: store.storage, env: {} });
    expect((await as(u.staff, (tx) => getJob(tx, subA, id)))!.status).toBe("needs_review");
    expect(f.imageCalls[0]!.references).toHaveLength(1); // the accepted master box; no logo (placed afterwards)
    expect(f.imageCalls[0]!.prompt).toMatch(/No prices, no buttons/);
    for (const i of await items(id)) expect(await sharp(store.files.get(i.path!)!).metadata()).toMatchObject({ width: 1280, height: 720 });
  });

  it("image ads, Batch path: the square runs now, the other sizes go to OpenAI Batch at half price, then are checked and saved", async () => {
    // No routing saved: OpenAI is the default image provider, so Batch is available.
    // Approved ad copy for this funnel.
    const [ad] = await t.admin
      .insert(studioItems)
      .values({ agencyId, subAccountId: subA, funnelId, itemType: "ad_copy", title: "Ads", content: { blocks: [{ type: "text", text: "Ads" }] }, data: { concepts: [{ angle: "Busy moms", onImage: { preheadline: "", headline: "Whiter smile in 30 days", sub: "", bullets: [], course: "Smile Bright", price: "₹699", cta: "Join now", noLine: "", evenIf: "" }, primaryText: "x", headlines: ["a", "b"] }] } })
      .returning();
    await as(u.clientAdmin, async (tx) => reviewDecide(tx, await as(u.owner, (o) => sendForReview(o, ad!.id)), "approved"));
    const id = await as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "image_ads", funnelId, inputs, batch: true }));
    const submitted: { endpoint: string; lines: { custom_id: string; body: Record<string, unknown> }[] }[] = [];
    let status = "in_progress";
    const batch: BatchClient = {
      submit: async (endpoint, lines) => (submitted.push({ endpoint, lines }), "batch_1"),
      status: async () => ({ status, outputFileId: status === "completed" ? "file_out" : null, errorFileId: null }),
      file: async () => {
        const b64 = (await png(1088, 1920)).toString("base64");
        return submitted[0]!.lines.map((l) => JSON.stringify({ custom_id: l.custom_id, response: { status_code: 200, body: { data: [{ b64_json: b64 }] } } })).join("\n");
      },
    };
    const f = fakes([plan(["ad:1:1x1", "ad:1:4x5", "ad:1:9x16"]), PASS], [1088, 1088]);
    await runAiJobs(service, { text: f.text, image: f.image, storage: store.storage, batch: () => batch, env: {} });
    expect(f.imageCalls).toHaveLength(1); // only the square (the master)
    expect(f.imageCalls[0]).toMatchObject({ provider: "openai", size: "1088x1088" });
    expect(submitted).toHaveLength(1);
    expect(submitted[0]!.endpoint).toBe("/v1/images/edits");
    expect(submitted[0]!.lines.map((l) => [l.custom_id, l.body.size, l.body.quality])).toEqual([
      ["ad:1:4x5", "1088x1360", "medium"],
      ["ad:1:9x16", "1088x1920", "medium"],
    ]);
    expect(JSON.stringify(submitted[0]!.lines[0]!.body.images)).toContain("ad-1-1x1"); // recomposed from the accepted square
    let job = (await t.admin.select().from(aiJobs).where(eq(aiJobs.id, id)))[0]!;
    expect(job.status).toBe("queued");
    expect(job.runAfter!.getTime()).toBeGreaterThan(Date.now());
    // Not picked up before run_after; then still in progress; then done.
    expect(await runAiJobs(service, { text: f.text, image: f.image, storage: store.storage, batch: () => batch, env: {} })).toMatchObject({ claimed: 0 });
    await t.admin.update(aiJobs).set({ runAfter: null }).where(eq(aiJobs.id, id));
    await runAiJobs(service, { text: f.text, image: f.image, storage: store.storage, batch: () => batch, env: {} });
    expect((await t.admin.select().from(aiJobs).where(eq(aiJobs.id, id)))[0]!.status).toBe("queued");
    status = "completed";
    await t.admin.update(aiJobs).set({ runAfter: null }).where(eq(aiJobs.id, id));
    const g = fakes([PASS, PASS]);
    await runAiJobs(service, { text: g.text, image: g.image, storage: store.storage, batch: () => batch, env: {} });
    expect(g.imageCalls).toHaveLength(0);
    job = (await t.admin.select().from(aiJobs).where(eq(aiJobs.id, id)))[0]!;
    expect(job.status).toBe("needs_review");
    const list = await items(id);
    expect(await sharp(store.files.get(list.find((i) => i.key === "ad:1:4x5")!.path!)!).metadata()).toMatchObject({ width: 1080, height: 1350 });
    expect(await sharp(store.files.get(list.find((i) => i.key === "ad:1:9x16")!.path!)!).metadata()).toMatchObject({ width: 1080, height: 1920 });
    const [usage] = await t.admin.execute<{ batched: number; cost: string }>(sql`select count(*) filter (where batch = 1)::int as batched, sum(cost_usd) filter (where batch = 1) as cost from ai_usage_events where job_id = ${id}`);
    expect(usage!.batched).toBe(2);
    expect(Number(usage!.cost)).toBeCloseTo(2 * 0.03 * 0.5, 6); // GPT Image medium at half price
    expect((await as(u.staff, (tx) => listMedia(tx, subA, { folder: "image_ads" }))).map((m) => m.role).sort()).toEqual(["ad:1:1x1", "ad:1:4x5", "ad:1:9x16"]);
  });
  it("image ads: a 9:16 with text under the Stories/Reels interface is remade with the fix, then shrunk into the safe area", async () => {
    const id = await as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "image_ads", funnelId, inputs }));
    const UNSAFE = { pass: false, safe_zone: false, issues: ["The CTA button is in the bottom 20%"] };
    const f = fakes([plan(["ad:1:1x1", "ad:1:4x5", "ad:1:9x16"]), PASS, PASS, UNSAFE, UNSAFE, UNSAFE, { pass: true, safe_zone: true, issues: [] }], [1088, 1088]);
    await runAiJobs(service, { text: f.text, image: f.image, storage: store.storage, env: {} });
    const story = f.imageCalls.filter((c) => c.prompt.includes("THIS IMAGE IS 9:16"));
    expect(f.imageCalls).toHaveLength(5); // square, 4:5, then the 9:16 three times; no fourth try after the shrink
    expect(story).toHaveLength(3);
    expect(story[1]!.prompt).toContain("Fix these problems from the last attempt: Safe zone:");
    expect(story[2]!.prompt).toContain("The CTA button is in the bottom 20%");
    const item = (await items(id)).find((i) => i.key === "ad:1:9x16")!;
    expect(item).toMatchObject({ status: "done", safeFit: true, safeRetries: 0, repairs: 0 });
    expect(await sharp(store.files.get(item.path!)!).metadata()).toMatchObject({ width: 1080, height: 1920 });
    expect((await as(u.staff, (tx) => getJob(tx, subA, id)))!.status).toBe("needs_review");
  });
});

describe("pauses at the run's deadline", () => {
  it("a paused job waits for the next run instead of burning its attempts; a stuck job can be retried", async () => {
    const store = fakeStorage();
    const id = await as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "mockups", funnelId, inputs }));
    const f = fakes([plan(["module_box:1", "module_box:2", "bonus_box:1", "mega_bundle"])]);
    // 90 s left: enough to claim (more than 60 s) but not for an image step (100 s), so the job pauses at once.
    const r = await runAiJobs(service, { text: f.text, image: f.image, storage: store.storage, env: {}, deadline: Date.now() + 90_000 });
    expect(r).toMatchObject({ claimed: 1, paused: 1, failed: 0 });
    let job = (await t.admin.select().from(aiJobs).where(eq(aiJobs.id, id)))[0]!;
    expect(job).toMatchObject({ status: "queued", attempts: 0 });
    // Many short runs in a row never use up the attempts.
    for (let i = 0; i < 10; i++) await runAiJobs(service, { text: f.text, image: f.image, storage: store.storage, env: {}, deadline: Date.now() + 90_000 });
    job = (await t.admin.select().from(aiJobs).where(eq(aiJobs.id, id)))[0]!;
    expect(job).toMatchObject({ status: "queued", attempts: 0 });

    // Runs that crashed used all 8 attempts: not claimed any more; Retry puts it back with its progress.
    expect(await errorOf(as(u.staff, (tx) => retryJob(tx, id)))).toMatch(/isn't stuck/);
    await t.admin.update(aiJobs).set({ attempts: 8 }).where(eq(aiJobs.id, id));
    expect(await runAiJobs(service, { text: f.text, image: f.image, storage: store.storage, env: {}, deadline: Date.now() + 90_000 })).toMatchObject({ claimed: 0 });
    expect(await errorOf(as(u.clientAdmin, (tx) => retryJob(tx, id)))).toMatch(/permission/);
    await as(u.staff, (tx) => retryJob(tx, id));
    job = (await t.admin.select().from(aiJobs).where(eq(aiJobs.id, id)))[0]!;
    expect(job).toMatchObject({ status: "queued", attempts: 0, error: null });
    expect((job.state as { items?: unknown[] }).items?.length).toBeGreaterThan(0);
    await t.admin.update(aiJobs).set({ status: "cancelled" }).where(eq(aiJobs.id, id));
  });
});
