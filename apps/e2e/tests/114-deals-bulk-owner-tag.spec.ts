import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONTACTS.md "Deals list view": bulk Assign owner, Tag contacts and Mark lost with a reason ("Lost reasons").
test("Deals list view: bulk assign and clear the owner, tag and untag the deals' contacts", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "DealBulk2");
  const [pipeline] = await db<{ id: string }[]>`select id from pipelines where sub_account_id = ${subAccountId}`;
  const [stage] = await db<{ id: string }[]>`select id from pipeline_stages where pipeline_id = ${pipeline!.id} order by position limit 1`;
  const contact = async (first: string) => {
    const [c] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name) values (${agencyId}, ${subAccountId}, ${first}) returning id`;
    return c!.id;
  };
  const priya = await contact("Priya");
  const rahul = await contact("Rahul");
  const deal = (title: string, contactId: string) =>
    db`insert into opportunities (agency_id, sub_account_id, pipeline_id, stage_id, contact_id, title, value)
      values (${agencyId}, ${subAccountId}, ${pipeline!.id}, ${stage!.id}, ${contactId}, ${title}, 1000)`;
  await deal("Website", priya);
  await deal("Ads", priya);
  await deal("Coaching", rahul);

  await page.goto(`/s/${subAccountId}/opportunities?view=list`);
  await expect(page.locator("[data-deal-row]")).toHaveCount(3);
  const owners = () => db<{ title: string; owner: string | null }[]>`select title, owner_user_id as owner from opportunities where sub_account_id = ${subAccountId} order by title`;

  // Assign the first person on the team to two deals.
  await page.getByLabel("Select Website").check();
  await page.getByLabel("Select Coaching").check();
  await page.getByLabel("Assign owner").selectOption({ index: 1 });
  await expect(page.getByText("Assigned 2 deals.")).toBeVisible();
  await expect.poll(async () => (await owners()).map((r) => [r.title, r.owner !== null])).toEqual([
    ["Ads", false],
    ["Coaching", true],
    ["Website", true],
  ]);

  // Clear it again on one.
  await page.getByLabel("Select Website").check();
  await page.getByLabel("Assign owner").selectOption({ label: "No owner (clear it)" });
  await expect(page.getByText("Removed the owner from 1 deal.")).toBeVisible();
  await expect.poll(async () => (await owners()).find((r) => r.title === "Website")!.owner).toBeNull();

  // Tag the contacts of all three deals: Priya (two deals) and Rahul, each once.
  await page.getByLabel("Select all deals").check();
  await page.locator("[data-deal-bulk]").getByRole("button", { name: "Tag contacts" }).click();
  await page.getByRole("dialog").getByLabel("Tag").fill("hot-lead");
  await page.getByRole("dialog").getByRole("button", { name: "Add tag", exact: true }).click();
  await expect(page.getByText("Tagged 2 contacts.")).toBeVisible();
  const tags = () => db<{ first_name: string; tags: string[] }[]>`select first_name, tags from contacts where sub_account_id = ${subAccountId} order by first_name`;
  expect(await tags()).toEqual([
    { first_name: "Priya", tags: ["hot-lead"] },
    { first_name: "Rahul", tags: ["hot-lead"] },
  ]);

  // Remove it from Rahul's deal's contact only.
  await page.getByLabel("Select Coaching").check();
  await page.locator("[data-deal-bulk]").getByRole("button", { name: "Tag contacts" }).click();
  await page.getByRole("dialog").getByLabel("Tag").fill("hot-lead");
  await page.getByRole("dialog").getByRole("button", { name: "Remove tag", exact: true }).click();
  await expect(page.getByText("Untagged 1 contact.")).toBeVisible();
  expect(await tags()).toEqual([
    { first_name: "Priya", tags: ["hot-lead"] },
    { first_name: "Rahul", tags: [] },
  ]);

  // Mark lost with a reason; the next time, the reason is offered.
  await page.getByLabel("Select Ads").check();
  await page.getByLabel("Set status").selectOption({ label: "Mark lost" });
  await page.getByRole("dialog").getByLabel("Why were they lost?").fill("Budget");
  await page.getByRole("dialog").getByRole("button", { name: "Mark lost", exact: true }).click();
  await expect(page.getByText("1 deal updated.")).toBeVisible();
  const [ads] = await db<{ status: string; lost_reason: string }[]>`select status, lost_reason from opportunities where sub_account_id = ${subAccountId} and title = 'Ads'`;
  expect(ads).toEqual({ status: "lost", lost_reason: "Budget" });
  await page.reload();
  await page.getByLabel("Select Website").check();
  await page.getByLabel("Set status").selectOption({ label: "Mark lost" });
  await page.getByRole("dialog").getByRole("button", { name: "Budget" }).click();
  await expect(page.getByRole("dialog").getByLabel("Why were they lost?")).toHaveValue("Budget");
});
