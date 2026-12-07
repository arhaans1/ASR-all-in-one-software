import { workflows, withUser, type UserTx } from "@asr/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { applyWorkflowRecipe, createAgency, createSubAccount, createWorkflow, WORKFLOW_RECIPES, workflowInput } from "../src";

/** Automation recipes (docs/AUTOMATIONS-MCP.md "Recipes"). */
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
  subAccountId = await as((tx) => createSubAccount(tx, { agencyId, name: "Clinic A" }));
});
afterAll(async () => {
  await t?.cleanup();
});

describe("automation recipes", () => {
  it("are all valid workflows with unique keys", () => {
    expect(new Set(WORKFLOW_RECIPES.map((r) => r.key)).size).toBe(WORKFLOW_RECIPES.length);
    for (const r of WORKFLOW_RECIPES) {
      const parsed = workflowInput.safeParse({ name: r.name, trigger: r.trigger, steps: r.steps, exitOn: r.exitOn });
      expect(parsed.success, `${r.key}: ${parsed.error?.message}`).toBe(true);
      expect(r.description.length).toBeLessThan(140);
    }
  });

  it("fill in a new draft workflow, keeping its name", async () => {
    for (const r of WORKFLOW_RECIPES) {
      const id = await as((tx) => createWorkflow(tx, scope(), `Mine: ${r.name}`));
      await as((tx) => applyWorkflowRecipe(tx, subAccountId, id, r.key));
      const [w] = await t.admin.select().from(workflows).where(eq(workflows.id, id));
      expect(w).toMatchObject({ name: `Mine: ${r.name}`, status: "draft" });
      expect((w!.trigger as { type: string }).type).toBe(r.trigger.type);
      expect((w!.steps as unknown[]).length).toBe(r.steps.length);
      expect(w!.exitOn).toEqual(r.exitOn);
    }
    const id = await as((tx) => createWorkflow(tx, scope(), "Unknown"));
    await expect(as((tx) => applyWorkflowRecipe(tx, subAccountId, id, "nope"))).rejects.toThrow("Choose one of the recipes");
  });
});
