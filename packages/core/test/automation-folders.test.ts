import { subAccountMembers, withUser, type UserTx } from "@asr/db";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTestDb, type TestDb } from "../../db/test/helpers";
import { createAgency, createSubAccount, createWorkflow, createWorkflowFolder, deleteWorkflowFolder, duplicateWorkflow, listWorkflowFolders, listWorkflows, moveWorkflowFolder, moveWorkflowsIntoFolder, moveWorkflowsToFolder, renameWorkflowFolder, workflowFolderByPath, workflowFolderLabel } from "../src";

// Automation folders (GHL's workflow folders).
let t: TestDb;
let owner: string;
let staff: string;
let agencyId: string;
let subAccountId: string;
const as = <T>(userId: string, fn: (tx: UserTx) => Promise<T>) => withUser(t.admin, { sub: userId }, fn);

beforeAll(async () => {
  t = await createTestDb();
  owner = await t.createUser("owner@example.com");
  staff = await t.createUser("staff@example.com");
  agencyId = await as(owner, (tx) => createAgency(tx, { name: "ASR", slug: "asr" }));
  subAccountId = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Smile Dental" }));
  await t.admin.insert(subAccountMembers).values({ subAccountId, agencyId, userId: staff, role: "user", modules: ["automations"] });
});

afterAll(async () => {
  await t?.cleanup();
});

describe("Automation folders", () => {
  it("are set when creating, moved, cleared and kept by Duplicate; only admins move them", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const a = await as(owner, (tx) => createWorkflow(tx, scope, "Webinar reminders", "  Webinar  "));
    const b = await as(owner, (tx) => createWorkflow(tx, scope, "New lead follow-up"));
    const c = await as(owner, (tx) => createWorkflow(tx, scope, "Replay", ""));
    const folders = async () => Object.fromEntries((await as(owner, (tx) => listWorkflows(tx, subAccountId))).map((w) => [w.name, w.folder]));
    expect(await folders()).toEqual({ "Webinar reminders": "Webinar", "New lead follow-up": null, Replay: null });

    expect(await as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [b, c], "Onboarding"))).toBe(2);
    await as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [c], "Webinar"));
    expect(await folders()).toEqual({ "Webinar reminders": "Webinar", "New lead follow-up": "Onboarding", Replay: "Webinar" });
    await as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [b], " "));
    expect((await folders())["New lead follow-up"]).toBeNull();

    await expect(as(owner, (tx) => moveWorkflowsToFolder(tx, subAccountId, [a], "x".repeat(41)))).rejects.toThrow("Keep the folder name to 40 characters");
    await expect(as(owner, (tx) => createWorkflow(tx, scope, "Too long", "x".repeat(41)))).rejects.toThrow("Keep the folder name to 40 characters");
    await expect(as(staff, (tx) => moveWorkflowsToFolder(tx, subAccountId, [a], "Mine"))).rejects.toThrow("only admins can change automations");
    expect((await folders())["Webinar reminders"]).toBe("Webinar");

    const copy = await as(owner, (tx) => duplicateWorkflow(tx, scope, a));
    expect((await as(owner, (tx) => listWorkflows(tx, subAccountId))).find((w) => w.id === copy)?.folder).toBe("Webinar");
  });

  it("nest (GHL style): subfolders, counts, rename, move, delete keeps everything, and no folder inside itself", async () => {
    const scope = { agencyId, subAccountId, userId: owner };
    const clients = await as(owner, (tx) => createWorkflowFolder(tx, scope, "Clients"));
    const onboarding = await as(owner, (tx) => createWorkflowFolder(tx, scope, " Onboarding ", clients));
    const week1 = await as(owner, (tx) => createWorkflowFolder(tx, scope, "Week 1", onboarding));
    await expect(as(owner, (tx) => createWorkflowFolder(tx, scope, "onboarding", clients))).rejects.toThrow("There's already a folder with that name here.");
    await expect(as(owner, (tx) => createWorkflowFolder(tx, scope, "A/B", clients))).rejects.toThrow("can't contain /");
    await expect(as(staff, (tx) => createWorkflowFolder(tx, scope, "Mine"))).rejects.toThrow("Only admins");

    // A new automation straight into a subfolder; its folder name follows.
    const w1 = await as(owner, (tx) => createWorkflow(tx, scope, "Welcome", { id: week1 }));
    const w2 = await as(owner, (tx) => createWorkflow(tx, scope, "Kick-off call"));
    expect(await as(owner, (tx) => moveWorkflowsIntoFolder(tx, subAccountId, [w2], onboarding))).toBe(1);
    const row = async (id: string) => (await as(owner, (tx) => listWorkflows(tx, subAccountId))).find((w) => w.id === id)!;
    expect(await row(w1)).toMatchObject({ folderId: week1, folder: "Week 1" });
    expect(await row(w2)).toMatchObject({ folderId: onboarding, folder: "Onboarding" });

    let folders = await as(owner, (tx) => listWorkflowFolders(tx, subAccountId));
    expect(folders.find((f) => f.id === clients)).toMatchObject({ count: 0, total: 2 });
    expect(folders.find((f) => f.id === onboarding)).toMatchObject({ count: 1, total: 2 });
    expect(workflowFolderLabel(folders, week1)).toBe("Clients / Onboarding / Week 1");

    // Rename: the automations show the new name. A copy stays in the same (nested) folder.
    await as(owner, (tx) => renameWorkflowFolder(tx, subAccountId, week1, "First week"));
    expect(await row(w1)).toMatchObject({ folderId: week1, folder: "First week" });
    const copy = await as(owner, (tx) => duplicateWorkflow(tx, scope, w1));
    expect(await row(copy)).toMatchObject({ folderId: week1, folder: "First week" });

    // Not inside itself or its own subfolder; not deeper than 5.
    await expect(as(owner, (tx) => moveWorkflowFolder(tx, subAccountId, clients, week1))).rejects.toThrow("can't go inside itself");
    await expect(as(owner, (tx) => moveWorkflowFolder(tx, subAccountId, clients, clients))).rejects.toThrow();
    const deep = await as(owner, (tx) => workflowFolderByPath(tx, scope, "Clients / Onboarding / First week / Day 1 / Morning"));
    expect(workflowFolderLabel(await as(owner, (tx) => listWorkflowFolders(tx, subAccountId)), deep)).toBe("Clients / Onboarding / First week / Day 1 / Morning");
    await expect(as(owner, (tx) => createWorkflowFolder(tx, scope, "Too deep", deep))).rejects.toThrow("5 levels deep at most");
    expect(await as(owner, (tx) => workflowFolderByPath(tx, scope, "clients/ONBOARDING", false))).toBe(onboarding);
    await expect(as(owner, (tx) => workflowFolderByPath(tx, scope, "Clients/Nope", false))).rejects.toThrow('no folder "Clients / Nope"');

    // Move a folder to the top, then delete its parent: nothing is lost.
    await as(owner, (tx) => moveWorkflowFolder(tx, subAccountId, week1, null));
    await as(owner, (tx) => moveWorkflowFolder(tx, subAccountId, week1, onboarding));
    await as(owner, (tx) => createWorkflowFolder(tx, scope, "First week", clients));
    expect(await as(owner, (tx) => deleteWorkflowFolder(tx, subAccountId, onboarding))).toBe(1);
    folders = await as(owner, (tx) => listWorkflowFolders(tx, subAccountId));
    expect(folders.find((f) => f.id === onboarding)).toBeUndefined();
    expect(folders.find((f) => f.id === week1)).toMatchObject({ parentId: clients, name: "First week (2)", count: 2 });
    expect(await row(w2)).toMatchObject({ folderId: clients, folder: "Clients" });
    expect(await row(w1)).toMatchObject({ folderId: week1, folder: "First week (2)" });

    // Out of any folder; the other account sees none of it.
    await as(owner, (tx) => moveWorkflowsIntoFolder(tx, subAccountId, [w2], null));
    expect(await row(w2)).toMatchObject({ folderId: null, folder: null });
    const other = await as(owner, (tx) => createSubAccount(tx, { agencyId, name: "Other" }));
    await expect(as(owner, (tx) => moveWorkflowsIntoFolder(tx, other, [w2], clients))).rejects.toThrow("Folder not found.");
    // A copy into another account (a funnel copy or template) lands in the top-level folder of that name.
    const [moved] = await t.admin.execute<{ folder: string; folder_id: string; parent: string | null }>(
      sql`insert into workflows (agency_id, sub_account_id, name, folder, folder_id) values (${agencyId}, ${other}, 'Copied', 'First week (2)', ${week1})
          returning folder, folder_id, (select parent_id from workflow_folders f where f.id = folder_id) as parent`,
    );
    expect(moved).toMatchObject({ folder: "First week (2)", parent: null });
    expect(moved!.folder_id).not.toBe(week1);
  });
});
