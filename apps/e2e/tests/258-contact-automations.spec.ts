import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The contact page's Automations card (docs/CONTACTS.md "Automations"): the automations a contact is in with their next
// step, the ones that ended, Add (switched-on automations only) and Stop (admins).
test("contact page: Automations card shows runs, adds the contact to one and stops it", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "ContactAuto");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  const [c] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Asha", last_name: "Rao", email: "asha@example.com" })} returning id`;
  const trigger = db.json({ type: "tag_added", tag: "never" });
  const welcome = [
    { id: "w1", type: "wait", amount: 1, unit: "days" },
    { id: "t1", type: "add_tag", tag: "welcomed" },
  ];
  const [wf] = await db<{ id: string }[]>`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps)
    values (${agencyId}, ${subAccountId}, 'Welcome series', 'active', ${trigger}, ${db.json(welcome)}) returning id`;
  const [done] = await db<{ id: string }[]>`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps)
    values (${agencyId}, ${subAccountId}, 'Old nurture', 'active', ${trigger}, ${db.json([{ id: "x1", type: "add_tag", tag: "nurtured" }])}) returning id`;
  await db`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps)
    values (${agencyId}, ${subAccountId}, 'Draft idea', 'draft', ${trigger}, ${db.json([{ id: "d1", type: "add_tag", tag: "draft" }])})`;
  await db`insert into workflow_enrollments (agency_id, sub_account_id, workflow_id, contact_id, status, current_step)
    values (${agencyId}, ${subAccountId}, ${done!.id}, ${c!.id}, 'completed', 1)`;

  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  const card = page.getByTestId("automations-card");
  const runs = card.getByRole("list", { name: "Automation runs" });
  await expect(runs.locator("li")).toHaveCount(1);
  const ended = runs.locator('li[data-run="completed"]');
  await expect(ended.getByRole("link", { name: "Old nurture" })).toHaveAttribute("href", `/s/${subAccountId}/automations/${done!.id}`);
  await expect(ended).toContainText("Finished");

  // Add lists only switched-on automations (not the draft).
  await card.getByRole("button", { name: "Add" }).click();
  const dialog = page.getByRole("dialog", { name: "Add to an automation" });
  const select = dialog.getByLabel("Automation");
  await expect(select.locator("option")).toHaveText(["Pick an automation", "Old nurture", "Welcome series"]);
  await select.selectOption({ label: "Welcome series" });
  await dialog.getByRole("button", { name: "Add to automation" }).click();
  await expect(page.getByText("Added to the automation. It starts at the first step.")).toBeVisible();

  const running = runs.locator('li[data-run="active"]');
  await expect(running).toHaveCount(1);
  await expect(running.getByRole("link", { name: "Welcome series" })).toBeVisible();
  await expect(running).toContainText("Running");
  await expect(running).toContainText("Step 1 of 2: Wait 1 day");
  await expect(card).toContainText("1 running");
  const [row] = await db`select status from workflow_enrollments where workflow_id = ${wf!.id} and contact_id = ${c!.id}`;
  expect(row!.status).toBe("active");

  // Stop (the owner is an admin), confirmed.
  page.once("dialog", (d) => void d.accept());
  await running.getByRole("button", { name: "Stop “Welcome series” for this contact" }).click();
  await expect(page.getByText("Stopped. They can be added again later.")).toBeVisible();
  await expect(runs.locator('li[data-run="cancelled"]')).toContainText("Stopped");
  await expect(runs.locator('li[data-run="active"]')).toHaveCount(0);
  const [after] = await db`select status from workflow_enrollments where workflow_id = ${wf!.id} and contact_id = ${c!.id}`;
  expect(after!.status).toBe("cancelled");

  // Without the Automations module the card isn't there.
  await db`update sub_accounts set enabled_modules = array_remove(enabled_modules, 'automations') where id = ${subAccountId}`;
  await page.reload();
  await expect(page.getByRole("heading", { name: "Asha Rao" })).toBeVisible();
  await expect(page.getByTestId("automations-card")).toHaveCount(0);
});
