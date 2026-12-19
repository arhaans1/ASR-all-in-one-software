import { expect, test, type Locator, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/** dnd-kit's pointer drag: press, move past its 6px threshold, then over the target column, and let go. */
async function drag(page: Page, card: Locator, target: Locator) {
  const a = (await card.boundingBox())!;
  const b = (await target.boundingBox())!;
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(a.x + a.width / 2 + 12, a.y + a.height / 2 + 12, { steps: 4 });
  await page.mouse.move(b.x + b.width / 2, b.y + 60, { steps: 12 });
  await page.mouse.up();
}

test("My board: an assigned project task is a card; dragging it to Done ticks the project; Archive, Previous done, Reopen and Unassign", async ({ page }) => {
  const { email, agencyId, subAccountId } = await newWorkspace(page, "Cards");
  const [me] = await db<{ id: string }[]>`select id from profiles where email = lower(${email})`;
  const [project] = await db<{ id: string }[]>`insert into projects (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Launch Project') returning id`;
  const [phase] = await db<{ id: string }[]>`insert into project_phases (agency_id, sub_account_id, project_id, name) values (${agencyId}, ${subAccountId}, ${project!.id}, 'Build') returning id`;
  const [task] = await db<{ id: string }[]>`insert into project_tasks (agency_id, sub_account_id, project_id, phase_id, name) values (${agencyId}, ${subAccountId}, ${project!.id}, ${phase!.id}, 'Write the VSL script') returning id`;
  // Assigning it (as the project board does) puts a card on the assignee's board.
  await db`update project_tasks set assignee_id = ${me!.id} where id = ${task!.id}`;
  const projectTask = async () => (await db<{ done: boolean; assignee_id: string | null }[]>`select done, assignee_id from project_tasks where id = ${task!.id}`)[0]!;

  await page.goto(`/agency/${agencyId}/board`);
  const todo = page.getByRole("region", { name: "To do", exact: true });
  const doing = page.getByRole("region", { name: "Doing", exact: true });
  const done = page.getByRole("region", { name: "Done", exact: true });
  const card = page.getByRole("button", { name: /Write the VSL script/ });
  await expect(todo.getByRole("button", { name: /Write the VSL script/ })).toContainText("Launch Project · Build");
  await expect(card).toContainText("Cards Clinic");
  await expect(page.getByRole("heading", { name: "Project tasks assigned to you" })).toHaveCount(0);

  // Doing is the board's own; Done ticks the task on the project.
  await drag(page, card, doing);
  await expect(doing.getByRole("button", { name: /Write the VSL script/ })).toBeVisible();
  await expect.poll(async () => (await db<{ status: string }[]>`select status from team_tasks where project_task_id = ${task!.id}`)[0]?.status).toBe("doing");
  expect((await projectTask()).done).toBe(false);
  await drag(page, doing.getByRole("button", { name: /Write the VSL script/ }), done);
  await expect(page.getByText("Ticked on the project.")).toBeVisible();
  await expect(done.getByRole("button", { name: /Write the VSL script/ })).toBeVisible();
  await expect.poll(async () => (await projectTask()).done).toBe(true);
  await expect(done.getByText("Done tasks move to Previous done after 10 days.")).toBeVisible();

  // Archive clears Done; the task is listed under Previous done, and Reopen brings it back (unticking it).
  await done.getByRole("button", { name: "Archive" }).click();
  await expect(page.getByText("1 task moved to Previous done.")).toBeVisible();
  await expect(done.getByRole("button", { name: /Write the VSL script/ })).toHaveCount(0);
  const previous = page.getByRole("region", { name: "Previous done" });
  await expect(previous).toContainText("1");
  await previous.getByRole("button", { name: /Previous done/ }).click();
  await expect(previous.getByText("Write the VSL script")).toBeVisible();
  await expect(previous.getByText("Cards Clinic · Launch Project")).toBeVisible();
  await previous.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByText("Back in To do.")).toBeVisible();
  await expect(todo.getByRole("button", { name: /Write the VSL script/ })).toBeVisible();
  await expect.poll(async () => (await projectTask()).done).toBe(false);

  // A project card has no Delete: Unassign me sends the task back to unassigned on its project.
  await todo.getByRole("button", { name: /Write the VSL script/ }).click();
  const dlg = page.getByRole("dialog");
  await expect(dlg.getByText("Cards Clinic · Launch Project · Build")).toBeVisible();
  await expect(dlg.getByRole("link", { name: "Open project" })).toHaveAttribute("href", `/agency/${agencyId}/chat?c=${subAccountId}&tab=projects&project=${project!.id}`);
  await expect(dlg.getByRole("button", { name: "Delete" })).toHaveCount(0);
  page.once("dialog", (d) => void d.accept());
  await dlg.getByRole("button", { name: "Unassign me" }).click();
  await expect(page.getByText("Unassigned.")).toBeVisible();
  await expect(page.getByRole("button", { name: /Write the VSL script/ })).toHaveCount(0);
  expect((await projectTask()).assignee_id).toBeNull();
});
