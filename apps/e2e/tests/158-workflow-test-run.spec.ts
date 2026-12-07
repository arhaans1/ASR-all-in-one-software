import { expect, test } from "@playwright/test";
import { db, newWorkspace, tick } from "./helpers";

// docs/AUTOMATIONS-MCP.md "Test run": Test runs the automation for one contact now, as a draft, skipping the waits.
test("automation test run: runs a draft for a picked contact straight through, saving unsaved changes first", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "TestRun");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  const create = page.getByRole("dialog");
  await create.getByLabel("Name").fill("Welcome series");
  await create.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  const workflowId = page.url().split("/").pop()!;

  const steps = [
    { id: "n", type: "add_note", body: "Welcome {{contact.first_name}}" },
    { id: "w", type: "wait", amount: 2, unit: "days" },
    { id: "t", type: "add_tag", tag: "welcomed" },
  ];
  await db`update workflows set steps = ${db.json(steps)}, trigger = ${db.json({ type: "tag_added", tag: "new" })} where id = ${workflowId}`;
  const [c] = await db<{ id: string }[]>`
    insert into contacts (agency_id, sub_account_id, first_name, last_name, email)
    values (${agencyId}, ${subAccountId}, 'Tara', 'Tester', 'tara.tester@example.com') returning id`;
  await page.reload();

  // An unsaved rename is saved before the test starts.
  await page.getByLabel("Workflow name").fill("Welcome series v2");
  await page.getByRole("button", { name: "Test", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Test this automation" });
  await expect(dialog.getByText("Your changes are saved before the test starts.")).toBeVisible();
  await dialog.getByLabel("Contact", { exact: true }).fill("tara");
  await dialog.getByRole("listbox", { name: "Contacts to test with" }).getByRole("button", { name: /Tara Tester/ }).click();
  await dialog.getByRole("button", { name: "Test with Tara Tester" }).click();
  await expect(page.getByText("Test started for Tara Tester.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  const [w] = await db<{ name: string; status: string }[]>`select name, status from workflows where id = ${workflowId}`;
  expect(w).toEqual({ name: "Welcome series v2", status: "draft" });

  await tick();
  const [contact] = await db<{ tags: string[] }[]>`select tags from contacts where id = ${c!.id}`;
  expect(contact!.tags).toContain("welcomed");
  const [e] = await db<{ status: string }[]>`select status from workflow_enrollments where workflow_id = ${workflowId}`;
  expect(e!.status).toBe("completed");
  await page.reload();
  await expect(page.getByText("Wait 2 days: skipped in a test run")).toBeVisible();
});
