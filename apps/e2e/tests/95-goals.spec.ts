import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// An admin sets a revenue goal for one product on Reporting and sees this month's progress (refunds and other
// products left out), then changes the target, archives and deletes it.
test("Goals: an admin adds a revenue goal for one product, sees progress, edits, archives and deletes it", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Goals");
  const [course] = await db<{ id: string }[]>`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Course', 250000) returning id`;
  const [other] = await db<{ id: string }[]>`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Other', 900000) returning id`;
  const order = (productId: string, name: string, amount: number) =>
    db`insert into orders (id, agency_id, sub_account_id, product_id, product_name, amount, currency, provider, provider_ref, status, paid_at)
      values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${productId}, ${name}, ${amount}, 'INR', 'razorpay', ${`g-${Date.now()}-${Math.random()}`}, 'paid', now())`;
  await order(course!.id, "Course", 250000);
  await order(other!.id, "Other", 900000);

  await page.goto(`/s/${subAccountId}/reporting`);
  await page.getByRole("button", { name: "Add goal" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name").fill("Course revenue");
  await dialog.getByLabel("What to measure").selectOption("revenue");
  await dialog.getByLabel("Target amount").fill("10000");
  await dialog.getByLabel(/Only count one/).selectOption({ label: "Course" });
  await dialog.getByRole("button", { name: "Add goal" }).click();
  await expect(dialog).toBeHidden();

  const goal = page.getByRole("listitem", { name: "Course revenue" });
  await expect(goal).toContainText("Revenue · Course");
  await expect(goal).toContainText("₹2,500 of ₹10,000");
  await expect(page.getByRole("progressbar", { name: "Course revenue progress" })).toHaveAttribute("aria-valuenow", "25");

  await goal.getByRole("button", { name: "Goal options: Course revenue" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  await dialog.getByLabel("Target amount").fill("2500");
  await dialog.getByRole("button", { name: "Save goal" }).click();
  await expect(goal).toContainText("₹2,500 of ₹2,500");
  await expect(goal).toContainText("Reached");
  await expect.poll(async () => (await db<{ target: string }[]>`select target from goals where sub_account_id = ${subAccountId}`)[0]?.target).toBe("250000");

  await goal.getByRole("button", { name: "Goal options: Course revenue" }).click();
  await page.getByRole("menuitem", { name: "Archive" }).click();
  await expect(goal).toBeHidden();
  await page.getByText("Show archived goals").click();
  await expect(goal).toContainText("Archived");

  page.once("dialog", (d) => d.accept());
  await goal.getByRole("button", { name: "Goal options: Course revenue" }).click();
  await page.getByRole("menuitem", { name: "Delete" }).click();
  await expect(goal).toBeHidden();
  await expect.poll(async () => (await db`select 1 from goals where sub_account_id = ${subAccountId}`).length).toBe(0);
});
