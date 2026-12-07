import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

async function draw(page: Page) {
  const pad = page.getByRole("img", { name: /Signature box/ }).last();
  await pad.scrollIntoViewIfNeeded();
  const box = (await pad.boundingBox())!;
  await page.mouse.move(box.x + 20, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2, box.y + 15, { steps: 8 });
  await page.mouse.move(box.x + box.width - 20, box.y + box.height - 15, { steps: 8 });
  await page.mouse.up();
}

test("fields for the client: set in the editor, filled when signing, shown on the contract", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Fields");
  const tag = unique("fd");
  const [client] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subAccountId}, 'Vikram', 'Rao', ${`${tag}@gmail.com`}) returning id`;

  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption("contract");
  await nd.getByLabel("Client").selectOption(client!.id);
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  const id = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Agreement text").fill("We agree to the terms.");

  // Three fields: a company name, a start date (optional) and a box to tick.
  const card = page.locator("[data-document-fields]");
  for (let i = 0; i < 3; i++) await card.getByRole("button", { name: "Add a field" }).click();
  await card.getByLabel("Field 1 label").fill("Company name");
  await card.getByLabel("Field 2 label").fill("Start date");
  await card.getByLabel("Field 2 type").selectOption("date");
  await card.getByLabel("Field 2 required").uncheck();
  await card.getByLabel("Field 3 label").fill("I agree to the refund policy");
  await card.getByLabel("Field 3 type").selectOption("checkbox");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => ((await db`select fields from billing_documents where id = ${id}`)[0]!.fields as unknown[]).length).toBe(3);
  await page.reload();
  await expect(card.getByLabel("Field 2 type")).toHaveValue("date");
  await expect(card.getByLabel("Field 2 required")).not.toBeChecked();

  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  const linkBox = page.getByRole("textbox", { name: "Link to copy" });
  await expect(linkBox).toHaveValue(/\/doc\//);
  const url = await linkBox.inputValue();

  // The client fills them in and signs.
  const vikram = await browser.newPage();
  await vikram.goto(url);
  const details = vikram.locator("[data-client-fields]");
  await expect(details.getByLabel("Company name")).toBeVisible();
  await details.getByLabel("Company name").fill("Rao Exports");
  await details.getByLabel(/Start date/).fill("2027-01-15");
  await details.getByLabel("I agree to the refund policy").check();
  await vikram.getByLabel("Your full name").fill("Vikram Rao");
  await draw(vikram);
  await vikram.getByRole("checkbox", { name: /I have read this/ }).check();
  await vikram.getByRole("button", { name: "Sign", exact: true }).click();
  await expect(vikram.getByText("Signed. Thank you!")).toBeVisible();
  await vikram.reload();
  const answers = vikram.locator("[data-field-answers]");
  await expect(answers).toContainText("Company name: Rao Exports");
  await expect(answers).toContainText("Start date: 15 Jan 2027");
  await expect(answers).toContainText("I agree to the refund policy: Yes");

  // The team sees the answers too.
  await page.reload();
  await expect(page.locator("[data-field-answers]")).toContainText("Rao Exports");
});
