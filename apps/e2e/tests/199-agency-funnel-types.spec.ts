import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/ONBOARDING-REVAMP.md §9: each agency keeps its own funnel types and their task templates in Client delivery.
// The first change copies the built-in list; a project launched from a type gets Client Onboarding, then its phases.
test("agency funnel types: add one with its tasks, archive a built-in, launch a client's project from it", async ({ page }) => {
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "FunnelTypes");

  await page.goto(`/agency/${agencyId}/client-delivery`);
  await expect(page.getByText("Built-in list: your first change makes it your own copy")).toBeVisible();
  await expect(page.getByTestId("funnel-type-cam")).toBeVisible();
  await expect(page.getByTestId("funnel-type-lead_gen")).toContainText("Lead generation");
  await expect(page.getByTestId("funnel-type-blank")).toContainText("Start from scratch");

  // A new type with no tasks opens its editor.
  await page.getByRole("button", { name: "New funnel type" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Workshop");
  await dialog.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/client-delivery\/funnel-types\/agency_workshop$/);
  await expect(page.getByRole("heading", { name: "Workshop", exact: true })).toBeVisible();
  expect(await db`select key from agency_funnel_types where agency_id = ${agencyId} order by position`).toHaveLength(11); // 10 built-ins copied + this one

  // A phase due 3 days after the client's approval, with a team task and a client approval.
  await page.getByLabel("Project name").fill("Workshop Launch");
  await page.getByRole("button", { name: "Add a phase" }).click();
  const phase = page.getByTestId("phase-0");
  await phase.getByLabel("Phase name").fill("Workshop prep");
  await phase.getByLabel("Days for Workshop prep").fill("3");
  await phase.getByLabel("Due after for Workshop prep").selectOption("approval");
  await phase.getByRole("button", { name: "Add a task" }).click();
  await phase.getByLabel("Task in Workshop prep").last().fill("Workshop slides");
  await phase.getByRole("button", { name: "Add a task" }).click();
  await phase.getByLabel("Task in Workshop prep").last().fill("Approve the slides");
  await phase.getByLabel("Who does Approve the slides").selectOption("client");
  await phase.getByText("Client approval").last().click();
  await page.getByRole("button", { name: "Save funnel type" }).click();
  await expect(page.getByText("Funnel type saved. Projects launched from now on get these tasks.")).toBeVisible();
  const [saved] = await db<{ project_name: string; template: unknown }[]>`select project_name, template from agency_funnel_types where agency_id = ${agencyId} and key = 'agency_workshop'`;
  expect(saved).toEqual({
    project_name: "Workshop Launch",
    template: [{ name: "Workshop prep", dueAfter: "approval", dueDays: 3, tasks: [{ name: "Workshop slides", owner: "team" }, { name: "Approve the slides", owner: "client", isApproval: true }] }],
  });

  // Back on the list: archive Lead magnet; it drops off the client's picker.
  await page.getByRole("link", { name: "← Client delivery" }).click();
  await expect(page.getByTestId("funnel-type-agency_workshop")).toContainText("2 tasks after onboarding");
  await page.getByRole("button", { name: "Archive Lead magnet" }).click();
  await expect(page.getByText("Lead magnet archived. Accounts already on it keep it.")).toBeVisible();
  await expect(page.getByText("Archived (1)")).toBeVisible();

  // The client's Project overview: pick Workshop and launch its project.
  await page.goto(`/s/${sub}/dashboard/project`);
  const card = page.getByTestId("funnel-launch");
  await expect(card.getByLabel("Funnel type").locator("option", { hasText: "Lead magnet" })).toHaveCount(0);
  await card.getByLabel("Funnel type").selectOption("agency_workshop");
  await card.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Funnel type saved.")).toBeVisible();
  await card.getByRole("button", { name: "Launch Workshop Launch" }).click();
  await page.waitForURL(/dashboard\/project\?project=[0-9a-f-]{36}/);
  const [project] = await db<{ id: string; name: string; funnel_type: string }[]>`select id, name, funnel_type from projects where sub_account_id = ${sub}`;
  expect(project).toMatchObject({ name: "Workshop Launch", funnel_type: "agency_workshop" });
  const phases = await db<{ name: string }[]>`select name from project_phases where project_id = ${project!.id} order by position`;
  expect(phases.map((p) => p.name)).toEqual(["Client Onboarding", "Workshop prep"]);
  const tasks = await db<{ name: string; owner: string; is_approval: boolean }[]>`select t.name, t.owner, t.is_approval from project_tasks t
    join project_phases p on p.id = t.phase_id where p.project_id = ${project!.id} and p.name = 'Workshop prep' order by t.position`;
  expect(tasks).toEqual([
    { name: "Workshop slides", owner: "team", is_approval: false },
    { name: "Approve the slides", owner: "client", is_approval: true },
  ]);
});
