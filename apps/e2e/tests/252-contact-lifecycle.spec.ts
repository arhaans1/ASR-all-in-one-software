import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Lifecycle stage (docs/CONTACTS.md "Lifecycle stage"): set from payments and deals, shown on the contact page with
// the reason, and filterable and shown as a column in the contacts list.
test("contact lifecycle stage: pill with the reason, list filter and column", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Lifecycle");
  const ids = { agency_id: agencyId, sub_account_id: subAccountId };
  const [asha] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Asha", email: "asha.lifecycle@e2e.test" })} returning id`;
  const [bala] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Bala", email: "bala.lifecycle@e2e.test" })} returning id`;
  const [old] = await db<{ id: string }[]>`insert into contacts ${db({ ...ids, first_name: "Chitra", email: "chitra.lifecycle@e2e.test" })} returning id`;
  const [product] = await db<{ id: string }[]>`insert into products (agency_id, sub_account_id, name, amount) values (${agencyId}, ${subAccountId}, 'Consult', 249900) returning id`;
  const order = (contactId: string, paidAt: string) => db`insert into orders (id, agency_id, sub_account_id, product_id, product_name, contact_id, amount, currency, provider, provider_ref, status, paid_at)
    values (gen_random_uuid(), ${agencyId}, ${subAccountId}, ${product!.id}, 'Consult', ${contactId}, 249900, 'INR', 'razorpay', ${`lc-${contactId}`}, 'paid', ${paidAt}::timestamptz)`;
  await order(asha!.id, new Date(Date.now() - 10 * 86_400_000).toISOString());
  await order(old!.id, new Date(Date.now() - 400 * 86_400_000).toISOString());

  // The contact page: the stage next to the name, and why on hover.
  await page.goto(`/s/${subAccountId}/contacts/${asha!.id}`);
  const pill = page.getByTestId("lifecycle-stage");
  await expect(pill).toHaveAttribute("data-stage", "customer");
  await expect(pill).toContainText("Customer");
  await pill.hover();
  await expect(pill.getByRole("tooltip")).toBeVisible();
  await expect(pill.getByRole("tooltip")).toContainText(/Customer: paid ₹2,499 on/);

  await page.goto(`/s/${subAccountId}/contacts/${bala!.id}`);
  await expect(page.getByTestId("lifecycle-stage")).toHaveAttribute("data-stage", "lead");
  await page.goto(`/s/${subAccountId}/contacts/${old!.id}`);
  await expect(page.getByTestId("lifecycle-stage")).toHaveAttribute("data-stage", "past_customer");

  // The list: filter by stage.
  const person = (name: string) => page.getByRole("table").getByRole("link", { name, exact: true });
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: /^Filters/ }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Customer", { exact: true }).check();
  await dialog.getByLabel("Past customer", { exact: true }).check();
  await dialog.getByRole("button", { name: "Show contacts" }).click();
  await expect(dialog).toBeHidden();
  await page.waitForURL(/[?&]f=/);
  await expect(page.getByText("Lifecycle stage: Customer or Past customer")).toBeVisible();
  await expect(person("Asha")).toBeVisible();
  await expect(person("Chitra")).toBeVisible();
  await expect(person("Bala")).toBeHidden();

  // And the column.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Columns", exact: true }).click();
  const cols = page.getByRole("dialog");
  await cols.getByRole("button", { name: "+ Lifecycle stage" }).click();
  await cols.getByRole("button", { name: "Save columns" }).click();
  await expect(page.locator("table thead th").filter({ hasText: "Lifecycle stage" })).toBeVisible();
  await expect(page.locator("table tbody tr").filter({ hasText: "Asha" })).toContainText("Customer");
  await expect(page.locator("table tbody tr").filter({ hasText: "Bala" })).toContainText("Lead");
  await expect(page.locator("table tbody tr").filter({ hasText: "Chitra" })).toContainText("Past customer");
});
