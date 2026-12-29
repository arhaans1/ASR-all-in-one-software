import { expect, test, type Page } from "@playwright/test";
import { addToTeam, db, newWorkspace, signInAdded, unique } from "./helpers";

// docs/PROJECTS.md "Tasks": tasks can be ticked in any stage while an earlier one (Meta or Razorpay access, ...) is
// still open, in Client Hub → Projects & Tasks and on the Project overview, by the team and (their own tasks) the client.
test("project tasks: a later stage's tasks are ticked while onboarding is still open, in the Client Hub and on the Project overview", async ({ page, browser }) => {
  test.setTimeout(150_000);
  const { agencyId, subAccountId: sub } = await newWorkspace(page, "AnyStage");
  // The project the account got from its funnel type: Client Onboarding, then the stages.
  const [project] = await db<{ id: string }[]>`select id from projects where sub_account_id = ${sub}`;
  const phases = await db<{ id: string; name: string }[]>`select id, name from project_phases where project_id = ${project!.id} order by position`;
  expect(phases[0]!.name).toBe("Client Onboarding");
  const stage2 = phases[2]!;
  const stage3 = phases[3]!;
  const tasksOf = (phase: string) => db<{ id: string; name: string }[]>`select id, name from project_tasks where phase_id = ${phase} and owner = 'team' order by position`;
  const hubTask = (await tasksOf(stage2.id))[0]!;
  const overviewTask = (await tasksOf(stage3.id))[0]!;
  const [clientTask] = await db<{ id: string }[]>`insert into project_tasks (agency_id, sub_account_id, project_id, phase_id, name, owner, position)
    values (${agencyId}, ${sub}, ${project!.id}, ${stage3.id}, 'Record the launch video', 'client', 99) returning id`;
  const isDone = async (id: string) => (await db<{ done: boolean }[]>`select done from project_tasks where id = ${id}`)[0]!.done;
  const total = async (phase: string) => (await db<{ n: number }[]>`select count(*)::int as n from project_tasks where phase_id = ${phase}`)[0]!.n;

  const phaseOf = (p: Page, name: string) => p.locator(`[data-project-board] [data-phase="${name}"]`);
  const openPhase = async (p: Page, name: string) => {
    const toggle = phaseOf(p, name).getByRole("button").first();
    await expect(async () => {
      if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
      await expect(toggle).toHaveAttribute("aria-expanded", "true", { timeout: 1000 });
    }).toPass();
  };
  const noLock = (p: Page) => expect(p.getByText("can be ticked once the phase above is done")).toHaveCount(0);
  /** Ticks the task, checks the count, the badge and the database, and unticks it when `undo`. */
  const tick = async (p: Page, phase: { id: string; name: string }, task: { id: string; name: string }, undo: boolean) => {
    await openPhase(p, phase.name);
    await noLock(p);
    const n = await total(phase.id);
    const box = phaseOf(p, phase.name).getByLabel(`Done: ${task.name}`);
    await expect(box).toBeEnabled();
    await expect(phaseOf(p, phase.name)).toContainText(`0 of ${n} done`);
    await box.click();
    await expect.poll(() => isDone(task.id)).toBe(true);
    await expect(box).toBeChecked();
    await expect(phaseOf(p, phase.name)).toContainText(`1 of ${n} done`);
    await expect(phaseOf(p, phase.name)).toContainText("In progress");
    if (!undo) return;
    await expect(box).toBeEnabled(); // the tick is saved
    await box.click();
    await expect.poll(() => isDone(task.id)).toBe(false);
    await expect(phaseOf(p, phase.name)).toContainText(`0 of ${n} done`);
  };

  // Client Hub → Projects & Tasks (the agency).
  await page.goto(`/agency/${agencyId}/chat?c=${sub}&tab=projects`);
  await tick(page, stage2, hubTask, true);
  await tick(page, stage2, hubTask, false);
  await page.reload();
  await openPhase(page, stage2.name);
  await expect(phaseOf(page, stage2.name).getByLabel(`Done: ${hubTask.name}`)).toBeChecked();
  await expect(phaseOf(page, "Client Onboarding")).toContainText("0 of 7 done");
  await expect(phaseOf(page, "Client Onboarding")).toContainText("In progress");

  // The client account's Project overview, as the team.
  await page.goto(`/s/${sub}/dashboard/project`);
  await tick(page, stage3, overviewTask, true);

  // And as the client: the project is open with onboarding at 0 of 7, their own tasks tick, the team's don't.
  const email = `${unique("anystage")}@e2e.test`;
  await addToTeam(page, sub, email);
  await db`update memberships set role_id = (select id from roles where key = 'sub_owner' and agency_id is null)
    where sub_account_id = ${sub} and user_id = (select id from profiles where email = lower(${email}))`;
  const ctx = await browser.newContext();
  const client = await ctx.newPage();
  await signInAdded(client, "Meera Iyer", email);
  await client.goto(`/s/${sub}/dashboard/project`);
  await expect(client.getByTestId("onboarding-missing")).toContainText("0 of 7 done");
  await tick(client, stage3, { id: clientTask!.id, name: "Record the launch video" }, true);
  await expect(phaseOf(client, stage3.name).getByLabel(`Done: ${overviewTask.name}`)).toBeDisabled();
  // The Board view takes the same tick.
  await client.getByRole("tab", { name: "Board" }).click();
  const card = client.getByTestId("project-kanban").getByLabel("Done: Record the launch video");
  await expect(card).toBeEnabled();
  await card.click();
  await expect.poll(() => isDone(clientTask!.id)).toBe(true);
  await expect(client.getByTestId("project-kanban").getByLabel(`Done: ${overviewTask.name}`)).toBeDisabled();
  expect((await db<{ n: number }[]>`select count(*)::int as n from project_tasks where project_id = ${project!.id} and is_onboarding and done`)[0]!.n).toBe(0);
  await ctx.close();
});
