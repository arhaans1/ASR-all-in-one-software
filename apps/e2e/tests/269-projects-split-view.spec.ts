import { expect, test } from "@playwright/test";
import { createClientAccount, db, newWorkspace } from "./helpers";

// docs/PROJECTS.md "Agency Projects page": one split view, the clients on the left grouped by status (Closed folded,
// archived left out) and the chosen client's project on the right with its tasks; on a phone they take turns.
test("projects split view: each new managed client has its project; pick one and change its status", async ({ page }) => {
  const { agencyId, subAccountId: first } = await newWorkspace(page, "Split");
  await db`update agencies set plan = 'starter' where id = ${agencyId}`; // room for more client accounts
  const second = await createClientAccount(page, agencyId, "Second Studio");
  const third = await createClientAccount(page, agencyId, "Third Bakery");
  const projects = await db<{ id: string; sub_account_id: string; name: string }[]>`select id, sub_account_id, name from projects where agency_id = ${agencyId}`;
  expect(projects).toHaveLength(3); // one per new managed client account, from its funnel type
  const projectOf = (sub: string) => projects.find((p) => p.sub_account_id === sub)!.id;
  await db`update projects set status = 'closed' where id = ${projectOf(third)}`;

  await page.goto(`/agency/${agencyId}/projects`);
  const rail = page.getByRole("navigation", { name: "Clients" });
  const activeGroup = rail.getByRole("region", { name: "Active" });
  await expect(activeGroup.getByRole("link")).toHaveCount(2);
  await expect(activeGroup.getByRole("link", { name: /Split Clinic/ })).toBeVisible();
  await expect(activeGroup.getByRole("link", { name: /Second Studio/ })).toBeVisible();
  // Closed starts folded.
  const closed = rail.locator("details");
  await expect(closed.getByRole("link", { name: /Third Bakery/ })).toBeHidden();
  await closed.locator("summary").click();
  await expect(closed.getByRole("link", { name: /Third Bakery/ })).toBeVisible();
  // No layout switcher or "whose clients" toggle any more.
  await expect(page.getByRole("navigation", { name: "Layout" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "My clients" })).toHaveCount(0);

  // Open the second client's project and move it to In progress.
  await activeGroup.getByRole("link", { name: /Second Studio/ }).click();
  await page.waitForURL(new RegExp(`open=${projectOf(second)}`));
  await expect(page.getByRole("heading", { name: "Second Studio" })).toBeVisible();
  await page.getByLabel("Project status").selectOption("in_progress");
  await expect(page.getByText("Status: In progress")).toBeVisible();
  await expect.poll(async () => (await db<{ status: string }[]>`select status from projects where id = ${projectOf(second)}`)[0]!.status).toBe("in_progress");

  // Archived projects drop off the list.
  await db`update projects set status = 'archived' where id = ${projectOf(first)}`;
  await page.goto(`/agency/${agencyId}/projects`);
  await expect(rail.getByRole("link", { name: /Split Clinic/ })).toHaveCount(0);
});

test("projects split view on a phone: the list, then the project with a way back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { agencyId } = await newWorkspace(page, "Phone");
  await page.goto(`/agency/${agencyId}/projects`);
  const rail = page.getByRole("navigation", { name: "Clients" });
  await expect(rail).toBeVisible();
  await rail.getByRole("link", { name: /Phone Clinic/ }).click();
  await page.waitForURL(/open=[0-9a-f-]{36}/);
  await expect(rail).toBeHidden();
  await expect(page.getByRole("heading", { name: "Phone Clinic" })).toBeVisible();
  await page.locator("main").getByRole("link", { name: "Clients", exact: true }).click();
  await expect(rail).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
