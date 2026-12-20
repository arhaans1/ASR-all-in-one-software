import { expect, test, type Page } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

async function fillStepOne(v: Page, name: string, email: string, phone: string) {
  await v.getByRole("textbox", { name: /^First name/ }).fill(name);
  await v.getByRole("textbox", { name: /^Email/ }).fill(email);
  await v.getByRole("textbox", { name: /^Phone/ }).fill(phone);
  await v.getByRole("button", { name: /Next|Continue/ }).click();
}

test("form builder: a two-step form with a required dropdown and a disqualify rule, filled on its public link", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Forms");

  await page.goto(`/s/${subAccountId}/forms`);
  await page.getByRole("button", { name: "New form" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Enquiry");
  await page.getByRole("dialog").getByLabel("Accept responses right away").check();
  await page.getByRole("dialog").getByRole("button", { name: "Create form" }).click();
  await page.waitForURL(/forms\/[0-9a-f-]{36}/);
  const formId = /forms\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Step 2: a required "Budget" dropdown.
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByRole("menuitem", { name: "New step (multi-step form)" }).click();
  await page.getByRole("button", { name: "Add field" }).click();
  await page.getByRole("menuitem", { name: "Dropdown" }).click();
  // The new field opens for editing.
  const editor = page.locator("li").filter({ has: page.getByText("Choices") }).last();
  await editor.getByLabel("Label").fill("Budget");
  await editor.getByLabel("Choices").fill("Under ₹10,000\n₹10,000 or more");
  await editor.getByLabel("Required").check();

  // Disqualify "Under ₹10,000".
  await page.getByRole("button", { name: "Add rule" }).click();
  await page.getByLabel("Question", { exact: true }).selectOption({ label: "Budget" });
  await page.getByLabel("Answer", { exact: true }).selectOption("Under ₹10,000");
  await page.getByLabel("Tag disqualified contacts").fill("low-budget");
  await page.getByLabel("Message for disqualified leads").fill("Thanks! We'll send you our free resources instead.");
  await page.getByLabel("Tag new contacts").fill("enquiry");
  await page.getByLabel("Thank-you message").fill("Thanks, we'll call you today.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("button", { name: "Saved" })).toBeVisible();
  // The Share fields are labelled (a screen reader names each one) and hold this form's link and embed code.
  await expect(page.getByLabel("Link", { exact: true })).toHaveValue(new RegExp(`/f/${formId}$`));
  await expect(page.getByLabel("Embed code", { exact: true })).toHaveValue(new RegExp(`<iframe[^>]*/f/${formId}`));

  // Visitor 1: tries to submit step 2 without a budget, then picks the low one → disqualified.
  const v1 = await browser.newPage();
  const e1 = `${unique("low")}@gmail.com`;
  await v1.goto(`/f/${formId}`);
  await fillStepOne(v1, "Ravi", e1, "98450 00011");
  const budget = v1.getByRole("combobox", { name: /Budget/ });
  await expect(budget).toBeVisible();
  await v1.getByRole("button", { name: /Submit|Send/ }).click();
  // The browser's required check stops it (nothing is sent).
  expect(await budget.evaluate((el: HTMLSelectElement) => el.validity.valueMissing)).toBe(true);
  await v1.waitForTimeout(500);
  expect((await db`select count(*)::int n from form_submissions where form_id = ${formId}`)[0]!.n).toBe(0);
  await budget.selectOption("Under ₹10,000");
  await v1.getByRole("button", { name: /Submit|Send/ }).click();
  await expect(v1.getByText("Thanks! We'll send you our free resources instead.")).toBeVisible();
  const low = await eventually(async () => (await db`select tags, phone from contacts where sub_account_id = ${subAccountId} and email = ${e1}`)[0], "the low-budget contact");
  expect(low.tags).toContain("low-budget");
  expect(low.phone).toBe("+919845000011");

  // Visitor 2: the higher budget → a normal lead with the form's tag and thank-you.
  const v2 = await browser.newPage();
  const e2 = `${unique("high")}@gmail.com`;
  await v2.goto(`/f/${formId}`);
  await fillStepOne(v2, "Sunita", e2, "98450 00022");
  await v2.getByRole("combobox", { name: /Budget/ }).selectOption("₹10,000 or more");
  await v2.getByRole("button", { name: /Submit|Send/ }).click();
  await expect(v2.getByText("Thanks, we'll call you today.")).toBeVisible();
  const high = await eventually(async () => (await db`select id, tags from contacts where sub_account_id = ${subAccountId} and email = ${e2}`)[0], "the lead");
  expect(high.tags).toContain("enquiry");
  expect(high.tags).not.toContain("low-budget");
  const [sub] = await db`select answers from form_submissions where form_id = ${formId} and contact_id = ${high.id}`;
  expect(JSON.stringify(sub!.answers)).toContain("₹10,000 or more");

  // Both show under the form's submissions.
  await page.goto(`/s/${subAccountId}/forms/${formId}/submissions`);
  await expect(page.getByText(e1)).toBeVisible();
  await expect(page.getByText(e2)).toBeVisible();
});
