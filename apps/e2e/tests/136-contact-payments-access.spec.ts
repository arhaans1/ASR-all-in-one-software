import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("contact page: payments, and giving / removing course and community access", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "CAccess");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  const [contact] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Asha", last_name: "Nair", email: "asha.access@e2e.test" })} returning id`;
  await db`insert into courses ${db({ ...ids, title: "Fertility Basics", status: "published" })}`;
  await db`insert into communities ${db({ ...ids, name: "Mums Circle" })}`;
  const [product] = await db<{ id: string }[]>`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Consult', 249900) returning id`;
  await db`insert into orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at)
    values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${product!.id}, 'Consult', ${contact!.id}, 249900, 'INR', 'razorpay', ${`ca-${Date.now()}`}, 'paid', now())`;

  await page.goto(`/s/${subAccountId}/contacts/${contact!.id}`);
  const payments = page.getByRole("list", { name: "Orders and subscriptions" });
  await expect(payments.getByText("Consult")).toBeVisible();
  await expect(payments.getByText("Paid")).toBeVisible();
  await expect(page.getByText(/2,499(\.00)? spent/)).toBeVisible();

  // Give a course and a community from the contact page.
  await expect(page.getByText("No course or community access yet.")).toBeVisible();
  await page.getByRole("button", { name: "Give course" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Course").selectOption({ label: "Fertility Basics" });
  await dialog.getByRole("button", { name: "Give access" }).click();
  await expect(dialog).toBeHidden();
  const access = page.getByRole("list", { name: "Course and community access" });
  await expect(access.locator(`a[href*="/courses/"]`, { hasText: "Fertility Basics" })).toBeVisible();
  await expect(access.getByText(/given by hand/)).toBeVisible();
  // Every course is given, so the button goes away.
  await expect(page.getByRole("button", { name: "Give course" })).toHaveCount(0);

  await page.getByRole("button", { name: "Add to community" }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Community").selectOption({ label: "Mums Circle" });
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(access.getByRole("link", { name: "Mums Circle" })).toBeVisible();
  await expect(access.getByRole("listitem").filter({ hasText: "Mums Circle" }).getByText("Member", { exact: true })).toBeVisible();

  // Remove the course (progress kept), then give it back on the same record.
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Remove access to Fertility Basics" }).click();
  const courseRow = access.getByRole("listitem").filter({ has: page.locator(`a[href*="/courses/"]`) });
  await expect(courseRow.getByText("Removed", { exact: true })).toBeVisible();
  const [enrollment] = await db`select id, status from course_enrollments where contact_id = ${contact!.id}`;
  expect(enrollment).toMatchObject({ status: "revoked" });
  await page.getByRole("button", { name: "Give back access to Fertility Basics" }).click();
  await expect(page.getByRole("button", { name: "Remove access to Fertility Basics" })).toBeVisible();
  const rows = await db`select id, status from course_enrollments where contact_id = ${contact!.id}`;
  expect(rows).toEqual([{ id: enrollment!.id, status: "active" }]);

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Remove from Mums Circle" }).click();
  await expect(page.getByRole("button", { name: "Add back to Mums Circle" })).toBeVisible();
  const [member] = await db`select m.status from community_members m join communities c on c.id = m.community_id where m.contact_id = ${contact!.id} and c.name = 'Mums Circle'`;
  expect(member).toMatchObject({ status: "removed" });
});
