import { expect, test } from "@playwright/test";
import { db, newWorkspace, eventually } from "./helpers";

test("opportunities: edit the pipeline (rename, add, reorder, delete a stage with a deal) and mark a deal lost with a reason", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Pipes");
  const stagesNow = async () => (await db`select s.name from pipeline_stages s join pipelines p on p.id = s.pipeline_id where p.sub_account_id = ${subAccountId} order by s.position`).map((r) => r.name as string);
  const initial = await stagesNow();
  expect(initial.length).toBeGreaterThanOrEqual(3);
  const [first, second] = initial;

  // A contact (every deal belongs to one), then a deal in the first stage.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Kiran");
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  await page.goto(`/s/${subAccountId}/opportunities`);
  await page.getByRole("button", { name: "Add deal" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Deal name").fill("Braces for Kiran");
  await dialog.getByLabel("Contact").selectOption({ label: "Kiran" });
  await dialog.getByLabel("Value (₹)").fill("60000");
  await dialog.getByRole("button", { name: /Add deal|Create|Save/ }).click();
  await expect(dialog).toBeHidden();
  // The card shows at once; the deal is saved a moment later.
  const deal = await eventually(async () => (await db`select id from opportunities where sub_account_id = ${subAccountId} and title = 'Braces for Kiran'`)[0], "the saved deal");

  await page.getByRole("button", { name: "Edit pipeline" }).click();
  dialog = page.getByRole("dialog");
  // Rename the second stage.
  const secondName = dialog.getByRole("textbox", { name: "Stage name" }).nth(1);
  await secondName.fill("Called back");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(stagesNow).toContain("Called back");
  // A stage name that's already used (ignoring case) is refused inline.
  const before = await stagesNow();
  await dialog.getByLabel("New stage name").fill(before.at(-1)!.toLowerCase());
  await dialog.getByRole("button", { name: "Add stage" }).click();
  await expect(dialog.getByText("already has a stage")).toBeVisible();
  expect(await stagesNow()).toEqual(before);
  // Add a stage at the end.
  await dialog.getByLabel("New stage name").fill("Follow-up");
  await dialog.getByRole("button", { name: "Add stage" }).click();
  await expect.poll(async () => (await stagesNow()).at(-1)).toBe("Follow-up");
  await expect(dialog.getByLabel("New stage name")).toHaveValue("");
  // Move "Follow-up" up one place with the keyboard.
  const grip = dialog.getByRole("button", { name: "Reorder Follow-up" });
  await grip.focus();
  // dnd-kit's keyboard sensor needs a moment between steps.
  for (const key of ["Space", "ArrowUp", "Space"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(250);
  }
  await expect.poll(async () => (await stagesNow()).at(-2)).toBe("Follow-up");
  // Delete the first stage; its deal moves to "Called back".
  await dialog.getByRole("button", { name: `Delete ${first}` }).click();
  await dialog.getByLabel("Move its deals to").selectOption({ label: "Called back" });
  await dialog.getByRole("button", { name: "Delete stage" }).click();
  await expect.poll(stagesNow).not.toContain(first);
  const [moved] = await db`select s.name from opportunities o join pipeline_stages s on s.id = o.stage_id where o.id = ${deal.id}`;
  expect(moved!.name).toBe("Called back");
  expect(second).not.toBe("Called back");
  await page.keyboard.press("Escape");

  // Lost, with a reason: leaves the open board, shows under Lost.
  await page.reload();
  await page.getByRole("button", { name: /^Braces for Kiran, .*Open deal$/ }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Status").selectOption("lost");
  await dialog.getByLabel("Why was it lost?").fill("Went with another clinic");
  await dialog.getByRole("button", { name: /Save/ }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(async () => (await db`select status, lost_reason from opportunities where id = ${deal.id}`)[0]).toMatchObject({ status: "lost", lost_reason: "Went with another clinic" });
  await expect(page.getByText("Braces for Kiran")).toBeHidden();
  await page.getByRole("link", { name: "Lost" }).click();
  await expect(page.getByText("Braces for Kiran")).toBeVisible();
});
