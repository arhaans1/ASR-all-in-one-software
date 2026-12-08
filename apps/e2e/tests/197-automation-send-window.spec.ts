import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/AUTOMATIONS-MCP.md "Time window": set in the builder, saved, read back and turned off again.
test("Automation builder: a time window for messages is saved, reads back and can be turned off", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "SendWindow");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Office hours only");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  const workflowId = page.url().split("/").pop()!;
  const stored = async () => (await db<{ send_window: { days: string[]; from: string; to: string } | null }[]>`select send_window from workflows where id = ${workflowId}`)[0]!.send_window;
  expect(await stored()).toBeNull();

  const box = page.getByRole("checkbox", { name: "Only send messages in a time window" });
  await box.check();
  await page.getByRole("checkbox", { name: "Time window: sat" }).uncheck();
  await page.getByLabel("Until").fill("17:30");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  await expect.poll(stored).toEqual({ days: ["mon", "tue", "wed", "thu", "fri"], from: "09:00", to: "17:30" });

  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Only send messages in a time window" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Time window: sat" })).not.toBeChecked();
  await expect(page.getByLabel("Until")).toHaveValue("17:30");

  await page.getByRole("checkbox", { name: "Only send messages in a time window" }).uncheck();
  await expect(page.getByLabel("Until")).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.").first()).toBeVisible();
  await expect.poll(stored).toBeNull();
});
