import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONTACTS.md / help "Opportunities": with no pipeline in the address, the page opens the pipeline last picked in
// the switcher, else the first pipeline that has open deals (not an empty default one). Opening the page pins nothing.
test("Opportunities opens the pipeline with deals, then the one last picked", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "PipeDefault");
  const switcher = page.getByRole("button", { name: /pipeline|Coaching/i }).filter({ hasText: /Sales pipeline|Coaching/ });

  // Only the empty default pipeline: it opens, and that visit doesn't pin it.
  await page.goto(`/s/${subAccountId}/opportunities`);
  await expect(switcher).toHaveText(/Sales pipeline/);

  const [p] = await db<{ id: string }[]>`insert into pipelines (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Coaching') returning id`;
  const [s] = await db<{ id: string }[]>`insert into pipeline_stages (agency_id, sub_account_id, pipeline_id, name, position) values (${agencyId}, ${subAccountId}, ${p!.id}, 'New', 0) returning id`;
  const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subAccountId}, 'Meera') returning id`;
  await db`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value) values (${agencyId}, ${subAccountId}, ${p!.id}, ${s!.id}, ${c!.id}, 'Coaching deal', 45000)`;

  await page.goto(`/s/${subAccountId}/opportunities`);
  await expect(switcher).toHaveText(/Coaching/);
  await expect(page.getByText("Coaching deal")).toBeVisible();

  // Picking the empty one in the switcher is remembered.
  await switcher.click();
  await page.getByRole("menuitem", { name: /Sales pipeline/ }).click();
  await expect(page).toHaveURL(/pipeline=/);
  await page.goto(`/s/${subAccountId}/opportunities`);
  await expect(switcher).toHaveText(/Sales pipeline/);
});
