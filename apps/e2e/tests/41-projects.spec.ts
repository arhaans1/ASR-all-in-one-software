import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("projects: an empty board, a phase with a team task and a client task; ticking one updates progress and what's waiting on the client", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Launch");
  await page.goto(`/s/${subAccountId}/dashboard/project`);
  await page.getByRole("button", { name: "New project" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Project name").fill("Website relaunch");
  await dialog.getByLabel("Start from").selectOption("");
  await dialog.getByRole("button", { name: "Create project" }).click();
  await page.waitForURL(/dashboard\/project\?project=[0-9a-f-]{36}/);
  const projectId = /project=([0-9a-f-]{36})/.exec(page.url())![1]!;

  await page.getByRole("button", { name: "Add phase" }).click();
  await expect(page.getByText("Phase 1").first()).toBeVisible();
  const add = async (name: string, who: "team" | "client") => {
    await page.getByLabel("New task").first().fill(name);
    await page.getByLabel("Who does it").first().selectOption(who);
    await page.getByRole("button", { name: "Add", exact: true }).first().click();
    await expect(page.getByLabel(`Done: ${name}`)).toBeVisible();
  };
  await add("Write the home page copy", "team");
  await add("Send us your logo", "client");

  const stands = page.locator("main"); // "Where it stands": Progress, Waiting on client, Team to-dos
  await expect(stands.getByText("0% · 0/2")).toBeVisible();
  await expect(stands.locator("p").filter({ hasText: /^Waiting on client\s*1$/ })).toBeVisible();
  await expect(stands.getByRole("listitem").filter({ hasText: /^Send us your logo$/ })).toBeVisible(); // the client can do it now

  await page.getByLabel("Done: Write the home page copy").check();
  await expect(stands.getByText("50% · 1/2")).toBeVisible();
  await page.reload();
  await expect(page.getByLabel("Done: Write the home page copy")).toBeChecked();
  await expect(stands.getByText("50% · 1/2")).toBeVisible();
  const tasks = await db`select t.name, t.owner, t.done from project_tasks t join project_phases p on p.id = t.phase_id where p.project_id = ${projectId} order by t.name`;
  expect(tasks.map((t) => ({ ...t }))).toEqual([
    { name: "Send us your logo", owner: "client", done: false },
    { name: "Write the home page copy", owner: "team", done: true },
  ]);

  // The client filter shows only theirs.
  await page.getByRole("tab", { name: /client/i }).click();
  await expect(page.getByLabel("Done: Send us your logo")).toBeVisible();
  await expect(page.getByLabel("Done: Write the home page copy")).toHaveCount(0);
});
