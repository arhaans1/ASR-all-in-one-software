import { forms, funnels, pages, pipelineStages, workflows, withUser, type UserTx } from "@asr/db";
import { asc, eq, inArray } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, duplicateFunnel, getFunnel, instantiateFunnelTemplate, publishFunnel } from "../src";

process.env.APP_URL = "https://crm.example.test";

let t: TestDb;
let owner: string;
let outsider: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(fn: (tx: UserTx) => Promise<T>, sub = owner) => withUser(t.admin, { sub }, fn);
const scope = () => ({ agencyId, subAccountId, userId: owner });
const funnel = async (id: string) => (await as((tx) => getFunnel(tx, subAccountId, id)))!;

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  outsider = await t.createUser("outsider@example.com");
  agencyId = await as((tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
});

afterAll(async () => {
  await t?.cleanup();
});

describe("duplicateFunnel", () => {
  it("copies a webinar funnel: its own pages, forms, automations, pipeline and webinar, with every id swapped", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "free_webinar", name: "March class" }));
    await as((tx) => publishFunnel(tx, subAccountId, id)).catch(() => {});
    const original = await funnel(id);
    const before = JSON.stringify(await t.admin.select().from(funnels).where(eq(funnels.id, id)));

    const copy = await as((tx) => duplicateFunnel(tx, scope(), id));
    expect(copy.name).toBe("March class (copy)");
    const f = await funnel(copy.id);
    expect(f.type).toBe("free_webinar");
    expect(f.status).toBe("draft");
    expect(f.settings).toEqual(original.settings);

    // Steps: same keys, names and order; new draft pages at addresses based on the new name.
    expect(f.steps.map((s) => [s.key, s.name, s.kind])).toEqual(original.steps.map((s) => [s.key, s.name, s.kind]));
    const pageSteps = f.steps.filter((s) => s.kind === "page");
    expect(pageSteps.length).toBeGreaterThan(1);
    for (const [i, s] of pageSteps.entries()) {
      const o = original.steps.filter((x) => x.kind === "page")[i]!;
      expect(s.pageId).not.toBe(o.pageId);
      expect(s.slug).toBe(o.slug!.replace(/^march-class/, "march-class-copy"));
      expect(s.publishedAt).toBeNull();
    }

    // Forms: new and paused; workflows: new drafts; pipeline and webinar: new.
    expect(f.forms).toHaveLength(original.forms.length);
    expect(f.forms.every((x) => x.status === "paused" && x.name.startsWith("March class (copy): "))).toBe(true);
    expect(f.forms.map((x) => x.id)).not.toContain(original.forms[0]!.id);
    expect(f.workflows).toHaveLength(original.workflows.length);
    expect(f.workflows.every((w) => w.status === "draft" && w.name.startsWith("March class (copy): "))).toBe(true);
    expect(f.pipeline!.id).not.toBe(original.pipeline!.id);
    const stages = async (pid: string) => (await t.admin.select({ name: pipelineStages.name }).from(pipelineStages).where(eq(pipelineStages.pipelineId, pid)).orderBy(asc(pipelineStages.position))).map((s) => s.name);
    expect(await stages(f.pipeline!.id)).toEqual(await stages(original.pipeline!.id));
    expect(f.webinar!.id).not.toBe(original.webinar!.id);

    // No id or page address of the original is left anywhere in the copies.
    const oldIds = [
      id,
      ...original.forms.map((x) => x.id),
      ...original.workflows.map((x) => x.id),
      original.pipeline!.id,
      original.webinar!.id,
      ...original.steps.map((s) => s.pageId).filter(Boolean),
    ] as string[];
    const oldPaths = original.steps.filter((s) => s.slug).map((s) => `/p/${subAccountId}/${s.slug}"`);
    const pageRows = await t.admin.select({ content: pages.content }).from(pages).where(inArray(pages.id, pageSteps.map((s) => s.pageId!)));
    const formRows = await t.admin.select({ settings: forms.settings }).from(forms).where(inArray(forms.id, f.forms.map((x) => x.id)));
    const wfRows = await t.admin.select({ trigger: workflows.trigger, steps: workflows.steps }).from(workflows).where(inArray(workflows.id, f.workflows.map((x) => x.id)));
    const copied = JSON.stringify([pageRows, formRows, wfRows, f.assets]);
    for (const old of oldIds) expect(copied).not.toContain(old);
    for (const p of oldPaths) expect(copied).not.toContain(p);
    // …and the new ones are wired in: the forms' redirects go to the copy's pages, triggers to the copy's forms.
    expect(copied).toContain(`/p/${subAccountId}/march-class-copy`);
    expect(JSON.stringify(wfRows)).toContain(f.forms[0]!.id);
    expect(JSON.stringify(pageRows)).toContain(f.forms[0]!.id);

    // The original is untouched.
    expect(JSON.stringify(await t.admin.select().from(funnels).where(eq(funnels.id, id)))).toBe(before);
    expect((await funnel(id)).forms.map((x) => x.status)).toEqual(original.forms.map((x) => x.status));
  });

  it("names copies of copies uniquely and is admin-only", async () => {
    const { id } = await as((tx) => instantiateFunnelTemplate(tx, scope(), { type: "lead_magnet", name: "Free guide" }));
    const a = await as((tx) => duplicateFunnel(tx, scope(), id));
    const b = await as((tx) => duplicateFunnel(tx, scope(), id));
    expect([a.name, b.name]).toEqual(["Free guide (copy)", "Free guide (copy 2)"]);
    const slugs = (await funnel(id)).steps.map((s) => s.slug).filter(Boolean) as string[];
    expect((await funnel(b.id)).steps.map((s) => s.slug).filter(Boolean)).toEqual(slugs.map((s) => s.replace(/^free-guide/, "free-guide-copy-2")));

    await expect(as((tx) => duplicateFunnel(tx, scope(), id), outsider)).rejects.toThrow();
  });
});
