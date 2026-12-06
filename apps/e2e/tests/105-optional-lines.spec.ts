import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

test("optional lines: the client ticks an add-on and picks a quantity on an estimate; what they picked becomes the lines", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Choices");

  const email = `${unique("anita")}@gmail.com`;
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const add = page.getByRole("dialog");
  await add.getByLabel("First name").fill("Anita");
  await add.getByLabel("Email").fill(email);
  await add.getByRole("button", { name: "Add contact" }).click();
  await expect(add).toBeHidden();
  const contact = await eventually(async () => (await db<{ id: string }[]>`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");

  // A non-GST estimate: pages (the client picks how many, up to 5) and an SEO add-on that starts unticked.
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption("estimate");
  await nd.getByLabel("Client").selectOption(contact.id);
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  const id = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Tax").selectOption("non_gst");
  if (!(await page.getByLabel("Line 1 item").count())) await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Line 1 item").fill("Website page");
  await page.getByLabel("Line 1 quantity").fill("1");
  await page.getByLabel("Line 1 unit price in rupees").fill("10000");
  await page.getByLabel("Line 1 client picks quantity").check();
  await page.getByLabel("Line 1 most the client can pick").fill("5");
  await page.getByRole("button", { name: "Add a line" }).click();
  await page.getByLabel("Line 2 item").fill("SEO add-on");
  await page.getByLabel("Line 2 unit price in rupees").fill("5000");
  await page.getByLabel("Line 2 optional").check();
  await page.getByLabel("Line 2 ticked to start").uncheck();
  await expect(page.getByText("(not in total)")).toBeVisible();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db<{ total: number }[]>`select total from billing_documents where id = ${id}`)[0]!.total).toBe(1_000_000);
  const saved = (await db<{ lines: Record<string, unknown>[] }[]>`select lines from billing_documents where id = ${id}`)[0]!.lines;
  expect(saved[0]).toMatchObject({ qtyEditable: true, maxQty: 5 });
  expect(saved[1]).toMatchObject({ optional: true, selected: false });

  // The client's page: the add-on shows as not included; picking changes their total.
  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  const box = page.getByRole("textbox", { name: "Link to copy" });
  await expect(box).toHaveValue(/\/doc\//);
  const client = await browser.newPage();
  await client.goto(await box.inputValue());
  await expect(client.locator('[data-optional-line="not-included"]')).toContainText("SEO add-on");
  const choices = client.locator("[data-line-choices]");
  await expect(choices.locator("[data-chosen-total]")).toHaveText("₹10,000.00");
  await choices.getByLabel("SEO add-on").check();
  await expect(choices.locator("[data-chosen-total]")).toHaveText("₹15,000.00");
  await choices.getByLabel("Quantity of Website page").fill("9");
  await expect(choices.getByText(/within the limits/)).toBeVisible();
  await expect(client.getByRole("button", { name: "Accept", exact: true })).toBeDisabled();
  await choices.getByLabel("Quantity of Website page").fill("3");
  await expect(choices.locator("[data-chosen-total]")).toHaveText("₹35,000.00");
  await client.getByLabel("Your full name").fill("Anita Shah");
  await client.getByLabel(/I have read this estimate/).check();
  await client.getByRole("button", { name: "Accept", exact: true }).click();
  await expect(client.getByText("Accepted. Thank you!")).toBeVisible();

  // What she picked is now the estimate: 3 pages and the add-on, no choices left.
  const doc = (await db<{ status: string; total: number; lines: Record<string, unknown>[] }[]>`select status, total, lines from billing_documents where id = ${id}`)[0]!;
  expect(doc).toMatchObject({ status: "accepted", total: 3_500_000 });
  expect(doc.lines.map((l) => [l.name, l.qty])).toEqual([["Website page", 3], ["SEO add-on", 1]]);
  expect(doc.lines.some((l) => "optional" in l || "qtyEditable" in l)).toBe(false);
  await client.reload();
  await expect(client.locator("[data-line-choices]")).toHaveCount(0);
  await expect(client.getByText("₹35,000.00").first()).toBeVisible();
});
