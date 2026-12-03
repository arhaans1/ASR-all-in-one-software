import { agencyMembers, aiJobs, aiSkills, pages, platformAdmins, studioItems, studioItemVersions, subAccountMembers, withService, withUser, type UserTx } from "@asr/db";
import { and, eq, sql } from "drizzle-orm";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import {
  cancelJob,
  createAgency,
  createSubAccount,
  enqueueJob,
  extractJson,
  getCamInputs,
  getStudioItem,
  getJob,
  instantiateFunnelTemplate,
  listSkills,
  patchCamInputs,
  readSkillFolder,
  reviewDecide,
  reviseJob,
  runAiJobs,
  saveAgencyAiKey,
  saveSkillVersion,
  sendForReview,
  setAgencySuperadminKey,
  setBudget,
  toDraftPage,
  type CamInputs,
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

const inputs: Partial<CamInputs> = {
  courseName: "Smile Bright",
  umName: "The 3-Step Glow Method",
  price: "₹699",
  guarantee: "7-day money back",
  modules: ["Foundations", "Daily routine", "Diet for teeth"],
  originStory: "Dr Mehta fixed her own smile first.",
  credentials: "12 years, 4,000 patients",
};
const salesCopy = (headline: string) => ({
  headline,
  subhead: "In 30 days with The 3-Step Glow Method — no clinic visits",
  checkpoints: ["Whiter", "Healthier", "Confident"],
  noLine: "NO expensive treatments",
  sections: [{ key: "hero", title: "Hero", body: "Body" }],
  modules: [{ title: "Foundations", outcome: "Basics" }],
  bonuses: [],
  valueStack: [{ item: "Course", value: "₹4,999" }, { item: "1:1 Assessment call", value: "₹15,000" }],
  faq: [{ q: "Is it safe?", a: "Yes." }],
  pricing: { price: "₹699", anchor: "₹19,999", whySoCheap: "So you can try before the Glow Programme" },
  guarantee: "7-day money back",
  ctaLabel: "Get Smile Bright",
});
const page = (title: string) => ({
  title,
  theme: { primaryColor: "#0f766e", style: "light", font: "sans" },
  seo: { title, description: "x" },
  sections: [
    { type: "hero", eyebrow: null, heading: "Smile Bright", subheading: "₹699", ctaLabel: "Get it", ctaHref: "https://elsewhere.example", secondaryCtaLabel: null, secondaryCtaHref: null, imageUrl: null, align: "center" },
    { type: "pricing", heading: "Join", subheading: null, plans: [{ name: "Course", price: "₹699", period: null, features: ["All modules"], ctaLabel: "Buy", ctaHref: "/checkout", highlighted: true }] },
  ],
});

/** A scripted model: answers in order, recording each request. */
function fakeModel(answers: unknown[]) {
  const calls: TextRequest[] = [];
  return {
    calls,
    text: async (req: TextRequest) => {
      calls.push(req);
      const next = answers.shift();
      return { text: typeof next === "string" ? next : JSON.stringify(next), usage: { inputTokens: 1000, outputTokens: 2000, cacheReadTokens: 50_000 } };
    },
  };
}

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
  funnelId = (await as(u.owner, (tx) => instantiateFunnelTemplate(tx, { agencyId, subAccountId: subA, userId: u.owner }, { type: "cam", name: "Smile CAM" }))).id;
  // Platform default skills (as the import script writes them).
  for (const [slug, kind, deps] of [["cam-persuasion-playbook", "copy", []], ["cam-sales-page-copywriting", "copy", ["cam-persuasion-playbook"]], ["cam-image-ad-copywriting", "copy", ["cam-persuasion-playbook"]], ["ghl-sales-page", "page_build", []]] as const) {
    await t.admin.insert(aiSkills).values({ slug, title: slug, kind, jobType: kind, systemPrompt: `You are the ${slug} skill. Follow the section map.`, references: [{ path: "references/map.md", content: `${slug} reference` }], dependsOn: [...deps] });
  }
});

afterAll(async () => {
  await t?.cleanup();
});

describe("skills", () => {
  it("the team runs skills; only the agency owner saves a new version (old versions stay)", async () => {
    const skills = await as(u.staff, (tx) => listSkills(tx, agencyId));
    expect(skills.map((s) => s.slug)).toContain("cam-sales-page-copywriting");
    const def = { slug: "cam-sales-page-copywriting", title: "Sales copy", kind: "copy" as const, jobType: "copy" as const, systemPrompt: "Agency version of the sales copy skill.", dependsOn: ["cam-persuasion-playbook"] };
    expect(await errorOf(as(u.staff, (tx) => saveSkillVersion(tx, agencyId, def)))).toMatch(/only the agency owner/i);
    expect(await errorOf(as(u.owner, (tx) => saveSkillVersion(tx, null, def)))).toMatch(/platform owner/i);
    await as(u.owner, (tx) => saveSkillVersion(tx, agencyId, def));
    await as(u.owner, (tx) => saveSkillVersion(tx, agencyId, { ...def, systemPrompt: "Agency version 2 of the sales copy skill." }));
    const mine = (await as(u.owner, (tx) => listSkills(tx, agencyId))).find((s) => s.slug === "cam-sales-page-copywriting");
    expect(mine).toMatchObject({ overridden: true, version: 2 });
    expect(await as(u.staff, (tx) => tx.select().from(aiSkills).where(and(eq(aiSkills.agencyId, agencyId), eq(aiSkills.slug, "cam-sales-page-copywriting"))))).toHaveLength(2);
    expect(await errorOf(as(u.staff, (tx) => tx.insert(aiSkills).values({ slug: "x-skill", title: "x", kind: "copy", jobType: "copy", systemPrompt: "x".repeat(30) })))).toMatch(/permission denied/i);
  });

  it("the import script reads SKILL.md, text references and assets", () => {
    const dir = mkdtempSync(join(tmpdir(), "skill-"));
    mkdirSync(join(dir, "references"));
    mkdirSync(join(dir, "assets"));
    writeFileSync(join(dir, "SKILL.md"), "---\nname: cam-image-ad-copywriting\ndescription: Ads\n---\nWrite ads.");
    writeFileSync(join(dir, "references", "angles.md"), "Angles");
    writeFileSync(join(dir, "assets", "layout.png"), "png");
    const s = readSkillFolder(dir);
    expect(s).toMatchObject({ slug: "cam-image-ad-copywriting", kind: "copy", systemPrompt: "Write ads.", dependsOn: ["cam-persuasion-playbook"], references: [{ path: "references/angles.md", content: "Angles" }] });
    expect(s.assets.map((a) => a.path)).toEqual(["assets/layout.png"]);
    // The shared playbook's own folder is named persuasion-playbook; it imports as cam-persuasion-playbook.
    const pb = mkdtempSync(join(tmpdir(), "skill-"));
    writeFileSync(join(pb, "SKILL.md"), '---\nname: "persuasion-playbook"\n---\nThe playbook.');
    expect(readSkillFolder(pb)).toMatchObject({ slug: "cam-persuasion-playbook", kind: "copy", dependsOn: [] });
    // The image-ad designer's front matter carries its display name; it imports under its slug.
    const designer = readSkillFolder(fileURLToPath(new URL("../../../skill-pack/cam-image-ad-designer", import.meta.url)));
    expect(designer).toMatchObject({ slug: "cam-image-ad-designer", kind: "image", jobType: "image", dependsOn: [] });
    expect(designer.references.map((r) => r.path)).toEqual([
      "references/approval-and-drive.md",
      "references/design-principles.md",
      "references/generation-and-review.md",
      "references/production-record.md",
    ]);
  });
});

describe("copy generators", () => {
  let jobId: string;

  it("a missing input stops the job with a checklist; only people who may generate start jobs", async () => {
    expect(await errorOf(as(u.owner, (tx) => enqueueJob(tx, subA, { kind: "sales_copy", funnelId, inputs: { courseName: "X" } })))).toMatch(/Fill these in first: Unique mechanism \(UM\) name, Exact module titles/);
    expect(await errorOf(as(u.clientAdmin, (tx) => enqueueJob(tx, subA, { kind: "sales_copy", funnelId, inputs })))).toMatch(/permission/);
    expect(await errorOf(as(u.owner, (tx) => enqueueJob(tx, subA, { kind: "page_build", funnelId, inputs })))).toMatch(/approve the sales page copy/i);
  });

  it("drafts with the skill in the cached prefix, scores, rewrites until 90+, saves a draft document and logs cost", async () => {
    jobId = await as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "sales_copy", funnelId, inputs }));
    const model = fakeModel([salesCopy("Draft one"), { score: 82, weakSections: ["hero"], notes: "Hero lacks a timeline" }, "```json\n" + JSON.stringify(salesCopy("Better hero in 30 days")) + "\n```", { score: 93, weakSections: [], notes: "" }]);
    const r = await runAiJobs(service, { text: model.text, env: {} });
    expect(r).toMatchObject({ claimed: 1, finished: 1, failed: 0 });
    // The agency's own skill version (v2) and the playbook dependency are the cached prefix.
    expect(model.calls[0]!.cachedSystem![0]).toContain("Agency version 2");
    expect(model.calls[0]!.cachedSystem![1]).toContain("cam-persuasion-playbook");
    expect(model.calls[0]!.system).toMatch(/Never use em dashes/);
    expect(model.calls[0]!.prompt).toContain("Complimentary 1:1 Personalised Assessment Call");
    const job = await as(u.staff, (tx) => getJob(tx, subA, jobId));
    expect(job).toMatchObject({ status: "needs_review", output: { score: 93 } });
    expect(Number(job!.costUsd)).toBeCloseTo(4 * (0.002 + 0.02 + 0.005), 6); // 4 Sonnet calls: 1k in, 2k out, 50k cache reads
    const item = await as(u.staff, (tx) => getStudioItem(tx, subA, job!.itemId!));
    expect(item!.item).toMatchObject({ itemType: "sales_page_copy", status: "draft", funnelId });
    expect((item!.item.data as { headline: string }).headline).toBe("Better hero in 30 days");
    expect(JSON.stringify(item!.item.data)).not.toContain("—"); // no em dashes
  });

  it("revise re-runs from the accepted copy with the feedback and keeps the old version", async () => {
    expect(await errorOf(as(u.clientAdmin, (tx) => reviseJob(tx, jobId, "Shorter")))).toMatch(/permission/);
    await as(u.staff, (tx) => reviseJob(tx, jobId, "Make the hero punchier"));
    const model = fakeModel([salesCopy("Punchy hero"), { score: 95, weakSections: [], notes: "" }]);
    await runAiJobs(service, { text: model.text, env: {} });
    expect(model.calls[0]!.prompt).toContain("Make the hero punchier");
    expect(model.calls[0]!.prompt).toContain("Better hero in 30 days");
    const job = await as(u.staff, (tx) => getJob(tx, subA, jobId));
    expect(job!.status).toBe("needs_review");
    expect(await t.admin.select().from(studioItemVersions).where(eq(studioItemVersions.itemId, job!.itemId!))).toHaveLength(1);
  });

  it("the budget hard stop refuses new jobs and stops a running one", async () => {
    await as(u.owner, (tx) => setBudget(tx, subA, 0.05));
    expect(await errorOf(as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "ad_copy", funnelId, inputs })))).toMatch(/AI budget/);
    await as(u.owner, (tx) => setBudget(tx, subA, 0.2));
    const id = await as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "ad_copy", funnelId, inputs }));
    const warnings: string[][] = [];
    const ad = { concepts: [{ angle: "Busy moms", onImage: { headline: "Moms: whiter smile in 30 days", course: "Smile Bright", price: "₹699", cta: "Join now" }, primaryText: "Story", headlines: ["Whiter in 30 days", "Smile again"] }] };
    await runAiJobs(service, { text: fakeModel([ad, { score: 50, weakSections: ["1"], notes: "" }, ad]).text, env: {}, onBudgetWarning: async (w) => void warnings.push(w.recipients) });
    const job = await as(u.staff, (tx) => getJob(tx, subA, id));
    expect(job).toMatchObject({ status: "failed" });
    expect(job!.error).toMatch(/monthly AI budget/);
    expect(warnings[0]).toEqual(["owner@example.com"]);
    await as(u.owner, (tx) => setBudget(tx, subA, null));
    await as(u.staff, (tx) => cancelJob(tx, id));
  });
});

describe("page build", () => {
  it("reads only the approved copy, writes only the funnel's draft pages (never publishes), every CTA opens the popup", async () => {
    const [copyItem] = await t.admin.select().from(studioItems).where(and(eq(studioItems.subAccountId, subA), eq(studioItems.itemType, "sales_page_copy")));
    const review = await as(u.owner, (tx) => sendForReview(tx, copyItem!.id));
    await as(u.clientAdmin, (tx) => reviewDecide(tx, review, "approved"));
    // Editing the draft after approval doesn't change what the page build reads.
    await as(u.owner, (tx) => tx.update(studioItems).set({ title: "Edited after approval" }).where(eq(studioItems.id, copyItem!.id)));
    const id = await as(u.staff, (tx) => enqueueJob(tx, subA, { kind: "page_build", funnelId, inputs: { ...inputs, whatsappGroupLink: "https://chat.whatsapp.com/abc" } }));
    const model = fakeModel([page("Sales"), page("Welcome")]);
    await runAiJobs(service, { text: model.text, env: {} });
    expect(model.calls[0]!.prompt).toContain("Punchy hero");
    const job = await as(u.staff, (tx) => getJob(tx, subA, id));
    expect(job).toMatchObject({ status: "needs_review" });
    const sales = (await t.admin.select().from(pages).where(eq(pages.id, (job!.output as { salesPageId: string }).salesPageId)))[0]!;
    expect(sales.publishedContent).toBeNull();
    expect(sales.publishedAt).toBeNull();
    const content = sales.content as { sections: { ctaHref?: string; plans?: { ctaHref: string }[] }[]; popup: { formId: string | null } };
    expect(content.sections[0]!.ctaHref).toBe("#popup");
    expect(content.sections[1]!.plans![0]!.ctaHref).toBe("#popup");
    expect(content.popup.formId).toBeTruthy();
    const welcome = (await t.admin.select().from(pages).where(eq(pages.id, (job!.output as { thankYouPageId: string }).thankYouPageId)))[0]!;
    expect(welcome.publishedContent).toBeNull();
    expect((welcome.content as { popup: unknown }).popup).toBeNull();
    expect(model.calls[1]!.prompt).toContain("https://chat.whatsapp.com/abc");
  });

  it("service helpers reject jobs that don't exist; people can't call them", async () => {
    expect(await errorOf(as(u.owner, (tx) => tx.execute(sql`select app.ai_jobs_claim(1)`)))).toMatch(/permission denied/);
    expect(await errorOf(as(u.owner, (tx) => tx.execute(sql`select app.ai_job_write_page(gen_random_uuid(), 'sales', 'x', '{}'::jsonb)`)))).toMatch(/permission denied/);
    expect(await errorOf(service((tx) => tx.execute(sql`select app.ai_job_write_page(gen_random_uuid(), 'sales', 'x', '{"sections": []}'::jsonb)`)))).toMatch(/job not found/);
    expect(await as(u.clientAdmin, (tx) => tx.select().from(aiJobs))).not.toEqual([]); // reviewers see jobs (Project Studio module)
  });
});

describe("helpers", () => {
  it("extract JSON from fenced or chatty answers; draft pages force the popup", () => {
    expect(extractJson('Here you go:\n```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(extractJson("no json")).toBeNull();
    const c = toDraftPage(page("x") as never, { popupFormId: "f1", everyCtaToPopup: true });
    expect(c.popup).toMatchObject({ formId: "f1" });
    expect(c.sections.every((s) => typeof s.id === "string")).toBe(true);
  });

  it("patching the CAM inputs changes only the fields given (the MCP connector's save_cam_inputs)", async () => {
    const scope = { agencyId, subAccountId: subA, userId: u.owner };
    const [other] = await t.admin.execute<{ id: string }>(sql`select id from funnels where sub_account_id = ${subA} limit 1`);
    const fid = other!.id;
    await as(u.owner, (tx) => patchCamInputs(tx, scope, fid, { courseName: "Glow Up", modules: ["One", "Two"], price: "₹999" }));
    const saved = await as(u.owner, (tx) => patchCamInputs(tx, scope, fid, { umName: "The Glow Loop" }));
    expect(saved).toMatchObject({ courseName: "Glow Up", umName: "The Glow Loop", modules: ["One", "Two"], price: "₹999", conceptCount: 5 });
    expect((await as(u.owner, (tx) => getCamInputs(tx, subA, fid))).inputs).toMatchObject({ courseName: "Glow Up", umName: "The Glow Loop", price: "₹999" });
    await expect(as(u.owner, (tx) => patchCamInputs(tx, scope, fid, { brandColors: ["red"] }))).rejects.toThrow();
  });
});
