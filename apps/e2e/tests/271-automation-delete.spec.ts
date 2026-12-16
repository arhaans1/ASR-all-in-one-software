import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Deleting automations (docs/AUTOMATIONS-MCP.md "Deleting automations"): each row's "⋯" menu (Rename, Duplicate,
// Pause / Turn on, Move to…, Delete), Turn off and Delete for the ticked ones, the confirmation's warnings (contacts in
// progress, other automations that use it, type DELETE), the editor's Delete, people without "Delete automations",
// and the list and dialog at phone width (390px) and in dark mode.

const menuOf = (page: Page, name: string) => page.getByRole("button", { name: `Actions for ${name}`, exact: true });
const rowOf = (page: Page, name: string) => page.getByRole("row", { name: new RegExp(name) });
const noWiderThanScreen = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test("Automations: delete one, several and from the editor, with warnings; only with Delete automations", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "AutoDelete");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  const list = `/s/${subAccountId}/automations`;
  const trigger = db.json({ type: "tag_added", tag: "vip" });
  const wait = [{ id: "w1", type: "wait", amount: 1, unit: "days" }];
  const add = async (name: string, status: string, steps: unknown = wait) =>
    (await db<{ id: string }[]>`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps) values (${agencyId}, ${subAccountId}, ${name}, ${status}, ${trigger}, ${db.json(steps as never)}) returning id`)[0]!.id;
  const welcome = await add("W1 Welcome", "active");
  await add("W2 Starter", "draft", [{ id: "s1", type: "start_workflow", workflowId: welcome }]);
  const oldDraft = await add("W3 Old draft", "draft");
  const promoA = await add("W4 Promo A", "active");
  const promoB = await add("W5 Promo B", "active");
  const editorOne = await add("W6 Editor one", "draft");
  const people = await db<{ id: string }[]>`insert into contacts ${db([{ ...ids, first_name: "Asha" }, { ...ids, first_name: "Ravi" }])} returning id`;
  await db`insert into workflow_enrollments ${db(people.map((c) => ({ ...ids, workflow_id: welcome, contact_id: c.id })))}`;

  await page.goto(list);
  // The row menu, Delete in red at the bottom.
  await menuOf(page, "W1 Welcome").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Rename", "Duplicate", "Pause", "Move to…", "Delete"]);
  await expect(page.getByRole("menuitem", { name: "Delete" })).toHaveClass(/text-danger/);
  await page.keyboard.press("Escape");

  // Rename, Duplicate, Pause / Turn on.
  await menuOf(page, "W6 Editor one").click();
  await page.getByRole("menuitem", { name: "Rename" }).click();
  await page.getByRole("dialog", { name: "Rename workflow" }).getByLabel("Workflow name").fill("W6 Editor test");
  await page.getByRole("dialog", { name: "Rename workflow" }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Renamed to “W6 Editor test”.")).toBeVisible();
  await expect(page.getByRole("link", { name: "W6 Editor test" })).toBeVisible();
  await menuOf(page, "W3 Old draft").click();
  await page.getByRole("menuitem", { name: "Duplicate" }).click();
  await expect(page.getByText("Copied as “W3 Old draft (copy)” (a draft).")).toBeVisible();
  await expect(page.getByRole("link", { name: "W3 Old draft (copy)" })).toBeVisible();
  await menuOf(page, "W5 Promo B").click();
  await page.getByRole("menuitem", { name: "Pause" }).click();
  await expect(page.getByText("Paused “W5 Promo B”.")).toBeVisible();
  await expect(rowOf(page, "W5 Promo B")).toContainText("Paused");
  await menuOf(page, "W5 Promo B").click();
  await page.getByRole("menuitem", { name: "Turn on" }).click();
  await expect(page.getByText("“W5 Promo B” is on.")).toBeVisible();
  await expect(rowOf(page, "W5 Promo B")).toContainText("On");

  // Deleting one that's on, with contacts in progress and another automation starting it: warned, DELETE typed.
  await menuOf(page, "W1 Welcome").click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const one = page.getByRole("dialog", { name: "Delete “W1 Welcome”?" });
  await expect(one.getByRole("alert")).toContainText("2 contacts are in progress and will stop.");
  await expect(one.getByRole("alert")).toContainText("It's on");
  await expect(one.locator("[data-workflow-references]")).toContainText("“W2 Starter” starts “W1 Welcome”");
  await expect(one).toContainText("Pause instead");
  await expect(one.getByRole("button", { name: "Pause instead" })).toBeVisible();
  const confirm = one.getByRole("button", { name: "Delete workflow" });
  await expect(confirm).toBeDisabled();
  await one.getByLabel("Type DELETE to confirm").fill("DELET");
  await expect(confirm).toBeDisabled();
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.screenshot({ path: `test-results/271-delete-one-${scheme}.png`, animations: "disabled" });
  }
  await page.emulateMedia({ colorScheme: "light" });
  await one.getByLabel("Type DELETE to confirm").fill("delete");
  await confirm.click();
  await expect(page.getByText("Deleted “W1 Welcome”.")).toBeVisible();
  await expect(page.getByRole("link", { name: "W1 Welcome" })).toHaveCount(0);
  expect(await db`select 1 from workflows where id = ${welcome}`).toHaveLength(0);
  expect(await db`select 1 from workflow_enrollments where workflow_id = ${welcome}`).toHaveLength(0);
  const [logged] = await db<{ n: number }[]>`select count(*)::int as n from audit_log where entity_type = 'workflows' and entity_id = ${welcome} and action = 'delete'`;
  expect(logged!.n).toBe(1);

  // A folder's last workflow (a draft, nothing running: no typing); the folder stays, empty.
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "New folder" }).click();
  await page.getByRole("dialog").getByLabel("Folder name").fill("Archive");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await expect(page.getByRole("link", { name: "Archive", exact: true })).toBeVisible();
  await menuOf(page, "W3 Old draft").click();
  await page.getByRole("menuitem", { name: "Move to…" }).click();
  await page.getByRole("dialog").getByLabel("Folder").selectOption({ label: "Archive" });
  await page.getByRole("dialog").getByRole("button", { name: "Move" }).click();
  await expect(page.getByText("Moved “W3 Old draft” to Archive.")).toBeVisible();
  await page.getByRole("link", { name: "Archive", exact: true }).click();
  await menuOf(page, "W3 Old draft").click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  const draft = page.getByRole("dialog", { name: "Delete “W3 Old draft”?" });
  await expect(draft).toContainText("Leave it paused or as a draft instead");
  await expect(draft.getByLabel("Type DELETE to confirm")).toHaveCount(0);
  await draft.getByRole("button", { name: "Delete workflow" }).click();
  await expect(page.getByText("Deleted “W3 Old draft”.")).toBeVisible();
  await expect(page.getByText("This folder is empty.")).toBeVisible();
  expect(await db`select 1 from workflows where id = ${oldDraft}`).toHaveLength(0);
  await page.getByRole("navigation", { name: "Folder path" }).getByRole("link", { name: "All workflows" }).click();
  await expect(page.locator("[data-folder-row=Archive]")).toContainText("0 workflows");

  // Ticked: Turn off, then Delete (several at once: DELETE typed).
  const bulk = page.getByRole("region", { name: "Selected workflows" });
  await page.getByRole("checkbox", { name: "Select W4 Promo A" }).check();
  await page.getByRole("checkbox", { name: "Select W5 Promo B" }).check();
  await expect(bulk).toContainText("2 workflows selected");
  await bulk.getByRole("button", { name: "Turn off" }).click();
  await expect(page.getByText("Turned off 2 workflows.")).toBeVisible();
  await expect(bulk).toHaveCount(0);
  await expect(rowOf(page, "W4 Promo A")).toContainText("Paused");
  await page.getByRole("checkbox", { name: "Select W4 Promo A" }).check();
  await page.getByRole("checkbox", { name: "Select W5 Promo B" }).check();
  await bulk.getByRole("button", { name: "Delete" }).click();
  const several = page.getByRole("dialog", { name: "Delete 2 workflows?" });
  await expect(several.getByRole("list", { name: "Workflows to delete" })).toContainText("W4 Promo A");
  await expect(several.getByRole("list", { name: "Workflows to delete" })).toContainText("W5 Promo B");
  await expect(several.getByRole("button", { name: "Delete 2 workflows" })).toBeDisabled();
  await several.getByLabel("Type DELETE to confirm").fill("DELETE");
  await several.getByRole("button", { name: "Delete 2 workflows" }).click();
  await expect(page.getByText("Deleted 2 workflows.")).toBeVisible();
  await expect(bulk).toHaveCount(0);
  await expect(page.getByRole("link", { name: /W[45] Promo/ })).toHaveCount(0);
  expect(await db`select 1 from workflows where id in ${db([promoA, promoB])}`).toHaveLength(0);

  // The editor's Delete.
  await page.getByRole("link", { name: "W6 Editor test" }).click();
  await page.waitForURL(new RegExp(editorOne));
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("dialog", { name: "Delete “W6 Editor test”?" }).getByRole("button", { name: "Delete workflow" }).click();
  await page.waitForURL((u) => u.pathname === list);
  await expect(page.getByText("Deleted “W6 Editor test”.")).toBeVisible();
  await expect(page.getByRole("link", { name: "W6 Editor test" })).toHaveCount(0);

  // Phone width and dark mode: the menu and the dialog fit the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(list);
    expect(await noWiderThanScreen(page)).toBe(true);
    await menuOf(page, "W2 Starter").click();
    await expect(page.getByRole("menuitem", { name: "Delete" })).toBeVisible();
    await page.screenshot({ path: `test-results/271-menu-390-${scheme}.png`, animations: "disabled" });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await expect(page.getByRole("dialog", { name: "Delete “W2 Starter”?" })).toBeVisible();
    await expect(page.getByRole("dialog").getByText(/Checking contacts/)).toHaveCount(0);
    expect(await noWiderThanScreen(page)).toBe(true);
    await page.screenshot({ path: `test-results/271-dialog-390-${scheme}.png`, animations: "disabled" });
    await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  }
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1280, height: 720 });

  // Without "Delete automations" (taken away from the owner here): no Delete anywhere; the rest stays.
  const [m] = await db<{ id: string }[]>`select id from memberships where agency_id = ${agencyId} and sub_account_id is null`;
  await db`insert into membership_overrides (membership_id, permission_key, effect) values (${m!.id}, 'automations.delete', 'deny')`;
  await page.goto(list);
  await menuOf(page, "W2 Starter").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Rename", "Duplicate", "Turn on", "Move to…"]);
  await page.keyboard.press("Escape");
  await page.getByRole("checkbox", { name: "Select W2 Starter" }).check();
  await expect(bulk.getByRole("button", { name: "Delete" })).toHaveCount(0);
  await expect(bulk.getByRole("button", { name: "Turn off" })).toBeVisible();
  await page.getByRole("link", { name: "W2 Starter" }).click();
  await expect(page.getByRole("button", { name: "Pause" }).or(page.getByRole("button", { name: "Turn on" }))).toBeVisible();
  await expect(page.getByRole("button", { name: "Delete", exact: true })).toHaveCount(0);
  await db`delete from membership_overrides where membership_id = ${m!.id} and permission_key = 'automations.delete'`;
});
