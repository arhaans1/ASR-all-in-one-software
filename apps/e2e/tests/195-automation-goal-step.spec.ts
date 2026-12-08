import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/AUTOMATIONS-MCP.md `goal`: a Goal event step built in the editor, saved and read back.
test("Automation builder: a Goal event step (they get a tag, else wait) is saved and reads back", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "GoalStep");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Booking reminders");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  const workflowId = page.url().split("/").pop()!;

  await page.getByRole("button", { name: "Add step", exact: true }).click();
  await page.getByRole("menuitem", { name: "Goal event (jump here when they reach a goal)", exact: true }).click();
  await page.getByLabel("Goal", { exact: true }).selectOption({ label: "They get a tag" });
  await page.getByLabel("Tag", { exact: true }).fill("booked-call");
  await page.getByLabel("If they get here without it").selectOption({ label: "Wait here until they reach it" });
  await expect(page.getByText("Goal: they get the tag “booked-call” (waits for it)").first()).toBeVisible();

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  const stored = async () => (await db<{ steps: { type: string; goal: string; tag: string; ifNotMet: string }[] }[]>`select steps from workflows where id = ${workflowId}`)[0]!.steps[0]!;
  expect(await stored()).toMatchObject({ type: "goal", goal: "tag_added", tag: "booked-call", ifNotMet: "wait" });

  // After a reload the step shows collapsed with its summary; opening it shows the saved settings.
  await page.reload();
  await page.getByRole("button", { name: /Goal: they get the tag “booked-call” \(waits for it\)/ }).click();
  await expect(page.getByLabel("If they get here without it")).toHaveValue("wait");
  await expect(page.getByLabel("Tag", { exact: true })).toHaveValue("booked-call");
});
