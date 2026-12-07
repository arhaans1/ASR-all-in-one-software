import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

async function addStep(page: Page, type: string, button = "Add step") {
  await page.getByRole("button", { name: button, exact: true }).click();
  await page.getByRole("menuitem", { name: type, exact: true }).click();
}

// docs/AUTOMATIONS-MCP.md "if_else": "Else if" branches between Yes and No, built in the editor.
test("Automation builder: an If / else with two Else if branches, saved, reloaded and one removed", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "ElseIf");
  await page.goto(`/s/${subAccountId}/automations`);
  await page.getByRole("button", { name: "New workflow" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Lead routing");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/automations\/[0-9a-f-]{36}/);
  const workflowId = page.url().split("/").pop()!;

  await addStep(page, "If / else");
  await page.getByLabel("If", { exact: true }).selectOption({ label: "they have the tag" });
  await page.getByLabel("Tag", { exact: true }).last().fill("hot");
  await addStep(page, "Add tag", "Add step (yes)");
  await page.getByLabel("Tag", { exact: true }).last().fill("path-hot");

  await page.getByRole("button", { name: "Add else if" }).click();
  const first = page.locator("[data-else-if='1']");
  await first.getByLabel("If", { exact: true }).selectOption({ label: "they have the tag" });
  await first.getByLabel("Tag", { exact: true }).fill("warm");
  await expect(first.getByText("If they have the tag “warm”")).toBeVisible();
  await addStep(page, "Add tag", "Add step (else if 1)");
  await first.getByLabel("Tag", { exact: true }).last().fill("path-warm");

  await page.getByRole("button", { name: "Add else if" }).click();
  const second = page.locator("[data-else-if='2']");
  await second.getByLabel("If", { exact: true }).selectOption({ label: "they have a phone number" });
  await addStep(page, "Add tag", "Add step (else if 2)");
  await second.getByLabel("Tag", { exact: true }).last().fill("path-phone");
  await expect(page.getByText("No (none matched)")).toBeVisible();
  await addStep(page, "Add tag", "Add step (no)");
  await page.getByLabel("Tag", { exact: true }).last().fill("path-cold");

  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  type Branch = { condition: string; tag: string; steps: { tag: string }[] };
  const stored = async () => (await db<{ steps: { type: string; yes: { tag: string }[]; no: { tag: string }[]; branches?: Branch[] }[] }[]>`select steps from workflows where id = ${workflowId}`)[0]!.steps[0]!;
  const s = await stored();
  expect(s.yes.map((x) => x.tag)).toEqual(["path-hot"]);
  expect(s.branches!.map((b) => [b.condition, b.tag, b.steps.map((x) => x.tag)])).toEqual([
    ["has_tag", "warm", ["path-warm"]],
    ["has_phone", "", ["path-phone"]],
  ]);
  expect(s.no.map((x) => x.tag)).toEqual(["path-cold"]);

  // After a reload the branches read back; removing the first leaves the phone branch as Else if 1.
  await page.reload();
  await expect(page.locator("[data-else-if='1']").getByText("If they have the tag “warm”")).toBeVisible();
  await page.getByRole("button", { name: "Remove else if 1" }).click();
  await expect(page.locator("[data-else-if='1']").getByText("If they have a phone number")).toBeVisible();
  await expect(page.locator("[data-else-if='2']")).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Workflow saved.")).toBeVisible();
  await expect.poll(async () => (await stored()).branches!.map((b) => b.condition)).toEqual(["has_phone"]);
});
