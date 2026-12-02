import { agencyMembers, aiJobs, aiUsageEvents, subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, getSpend, instantiateFunnelTemplate, jobUsage, spendCsv } from "../src";

/** The budgets dashboard (AI generators PR D): spend by day, project, person and job; per-job breakdown; CSV. */
let t: TestDb;
const u: Record<"owner" | "staff" | "clientAdmin" | "outsider", string> = {} as never;
let agencyId: string;
let subA: string;
let subB: string;
let funnelId: string;
let jobId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);
const month = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7);

beforeAll(async () => {
  t = await createTestDb();
  for (const k of ["owner", "staff", "clientAdmin", "outsider"] as const) u[k] = await t.createUser(`${k}@example.com`);
  agencyId = await as(u.owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  await t.admin.execute(sql`update agencies set plan = 'unlimited' where id = ${agencyId}`);
  subA = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  subB = await as(u.owner, (tx) => createSubAccount(tx, { agencyId, name: "Fit Gym" }));
  await t.admin.insert(agencyMembers).values({ agencyId, userId: u.staff, role: "staff" });
  await t.admin.insert(subAccountMembers).values({ agencyId, subAccountId: subA, userId: u.clientAdmin, role: "admin" });
  await as(u.outsider, (tx) => createAgency(tx, { name: "Other", slug: "other" }));
  funnelId = (await as(u.owner, (tx) => instantiateFunnelTemplate(tx, { agencyId, subAccountId: subA, userId: u.owner }, { type: "cam", name: "Smile CAM" }))).id;
  const [job] = await t.admin.insert(aiJobs).values({ agencyId, subAccountId: subA, kind: "mockups", funnelId, status: "needs_review", createdBy: u.staff }).returning();
  jobId = job!.id;
  await t.admin.insert(aiUsageEvents).values([
    { agencyId, subAccountId: subA, jobId, projectId: funnelId, userId: u.staff, jobType: "copy", provider: "anthropic", model: "claude-sonnet-5-5", inputTokens: 1000, outputTokens: 500, costUsd: "0.0105" },
    { agencyId, subAccountId: subA, jobId, projectId: funnelId, userId: u.staff, jobType: "image", provider: "openai", model: "gpt-image-2.6", imageCount: 1, quality: "medium", batch: 1, costUsd: "0.015" },
  ]);
  await t.admin.insert(aiUsageEvents).values({ agencyId, subAccountId: subB, userId: u.owner, jobType: "copy", provider: "anthropic", model: "claude-sonnet-5-5", inputTokens: 10, outputTokens: 10, costUsd: "0.5" });
  // A project named like a spreadsheet formula must not run as one in the CSV.
  await t.admin.execute(sql`update funnels set name = '=HYPERLINK("x")' where id = ${funnelId}`);
});

afterAll(async () => {
  await t?.cleanup();
});

describe("spend dashboard", () => {
  it("adds up per day, project (with names), person and job for the agency", async () => {
    const s = await as(u.staff, (tx) => getSpend(tx, { agencyId }, month));
    expect(s.total).toBeCloseTo(0.5255, 6);
    expect(s.byDay.reduce((a, r) => a + r.cost, 0)).toBeCloseTo(0.5255, 6);
    expect(s.byProject.find((p) => p.project_id === funnelId)).toMatchObject({ name: '=HYPERLINK("x")', account: "Smile Dental", calls: 2 });
    expect(s.topJobs).toMatchObject([{ job_id: jobId, kind: "mockups", account: "Smile Dental", calls: 2 }]);
    expect(s.topJobs[0]!.cost).toBeCloseTo(0.0255, 6);
  });

  it("a client account sees only its own spend; another agency sees nothing", async () => {
    const mine = await as(u.clientAdmin, (tx) => getSpend(tx, { agencyId }, month));
    expect(mine.bySubAccount.map((r) => r.name)).toEqual(["Smile Dental"]);
    expect(mine.total).toBeCloseTo(0.0255, 6);
    expect((await as(u.outsider, (tx) => getSpend(tx, { agencyId }, month))).total).toBe(0);
  });

  it("the job page lists every call with its cost", async () => {
    const rows = await as(u.clientAdmin, (tx) => jobUsage(tx, jobId));
    expect(rows.map((r) => [r.job_type, r.images, r.batch, r.cost])).toEqual([
      ["copy", 0, 0, 0.0105],
      ["image", 1, 1, 0.015],
    ]);
    expect(await as(u.outsider, (tx) => jobUsage(tx, jobId))).toEqual([]);
  });

  it("the CSV has one row per call, respects row-level security and neutralises formulas", async () => {
    const all = (await as(u.owner, (tx) => spendCsv(tx, { agencyId }, month))).trim().split("\n");
    expect(all[0]).toBe("time_ist,account,project,person,job,job_type,provider,model,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,image_count,quality,batch,cost_usd");
    expect(all).toHaveLength(4);
    expect(all.join("\n")).toContain(`"'=HYPERLINK(""x"")"`);
    expect((await as(u.clientAdmin, (tx) => spendCsv(tx, { agencyId }, month))).trim().split("\n")).toHaveLength(3);
    expect((await as(u.outsider, (tx) => spendCsv(tx, { agencyId }, month))).trim().split("\n")).toHaveLength(1);
    await expect(as(u.owner, (tx) => spendCsv(tx, { agencyId }, "2026"))).rejects.toThrow(/Pick a month/);
  });
});
