import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONTACTS.md "Manage tags": rename a tag everywhere (merging into an existing one) and delete a tag.
test("tags: see where a tag is used, rename it into another tag, delete one", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Tags");
  await db`insert into contacts (agency_id, sub_account_id, first_name, email, tags) values
    (${agencyId}, ${subAccountId}, 'Asha', 'asha@example.com', ${["lead", "vip"]}),
    (${agencyId}, ${subAccountId}, 'Ravi', 'ravi@example.com', ${["lead", "Customer"]}),
    (${agencyId}, ${subAccountId}, 'Meera', 'meera@example.com', ${["Old webinar"]})`;
  const [wf] = await db`insert into workflows (agency_id, sub_account_id, name, status, trigger, steps)
    values (${agencyId}, ${subAccountId}, 'Lead nurture', 'draft', ${db.json({ type: "tag_added", tag: "lead" })}, ${db.json([{ id: "s1", type: "remove_tag", tag: "lead" }])}) returning id`;

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Tags", exact: true }).click();
  await page.waitForURL(/contacts\/tags/);
  const list = page.locator("[data-tag-list]");
  // In any order: where "Old webinar" goes next to "lead" depends on the database's own sort rules.
  await expect(list.getByRole("link")).toHaveCount(4);
  for (const tag of [/Customer\s*1/, /lead\s*2/, /Old webinar\s*1/, /vip\s*1/]) await expect(list.getByRole("link").filter({ hasText: tag })).toHaveCount(1);

  // Pick "lead": its automation is listed.
  await list.getByRole("link", { name: /^lead/ }).click();
  const detail = page.locator('[data-tag-detail="lead"]');
  await expect(detail.locator("[data-tag-uses]")).toContainText("Lead nurture");

  // Rename it into "Customer": the two merge, and the automation follows.
  await detail.getByRole("button", { name: "Rename" }).click();
  await page.getByRole("dialog").getByLabel("New name").fill("Customer");
  await page.getByRole("dialog").getByRole("button", { name: "Rename" }).click();
  await page.waitForURL(/tag=Customer/);
  await expect(page.locator('[data-tag-detail="Customer"]')).toContainText("2 contacts");
  const rows = await db`select first_name, tags from contacts where sub_account_id = ${subAccountId} order by first_name`;
  expect(rows.map((r) => [r.first_name, r.tags])).toEqual([
    ["Asha", ["Customer", "vip"]],
    ["Meera", ["Old webinar"]],
    ["Ravi", ["Customer"]],
  ]);
  const [w] = await db`select trigger, steps from workflows where id = ${wf!.id}`;
  expect(w).toMatchObject({ trigger: { tag: "Customer" }, steps: [{ tag: "Customer" }] });

  // Delete a tag.
  await list.getByRole("link", { name: /^Old webinar/ }).click();
  await page.locator('[data-tag-detail="Old webinar"]').getByRole("button", { name: "Delete" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete tag" }).click();
  await expect(list.getByRole("link")).toHaveText([/Customer\s*2/, /vip\s*1/]);
  const [m] = await db`select tags from contacts where sub_account_id = ${subAccountId} and first_name = 'Meera'`;
  expect(m!.tags).toEqual([]);
});
