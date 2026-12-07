import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

/** Draws a short stroke in the page's signature box. */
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

async function sign(page: Page, name: string) {
  await page.getByLabel("Your full name").fill(name);
  await draw(page);
  await page.getByRole("checkbox").check();
  await page.getByRole("button", { name: "Sign", exact: true }).click();
}

test("more signers: a contract waits for the client, a second signer and our countersignature, then turns signed", async ({ page, browser }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "Signers");
  const tag = unique("sg");
  const [client] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subAccountId}, 'Vikram', 'Rao', ${`${tag}-v@gmail.com`}) returning id`;
  const [partner] = await db<{ id: string }[]>`insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values (${agencyId}, ${subAccountId}, 'Priya', 'Shah', ${`${tag}-p@gmail.com`}) returning id`;

  // A contract for Vikram, with Priya signing too and our countersignature.
  await page.goto(`/s/${subAccountId}/payments/documents`);
  await page.getByRole("button", { name: "New document" }).first().click();
  const nd = page.getByRole("dialog");
  await nd.getByLabel("Type").selectOption("contract");
  await nd.getByLabel("Client").selectOption(client!.id);
  await nd.getByRole("button", { name: "Create draft" }).click();
  await page.waitForURL(/documents\/[0-9a-f-]{36}/);
  const id = /documents\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Agreement text").fill("Both partners agree to the terms.");
  await page.getByLabel(/We sign it too/).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect.poll(async () => (await db`select countersign from billing_documents where id = ${id}`)[0]!.countersign).toBe(true);

  const signers = page.locator("[data-document-signers]");
  await signers.getByRole("button", { name: "Add signer" }).click();
  const add = page.getByRole("dialog");
  await add.getByLabel("Contact").selectOption(partner!.id);
  await add.getByRole("button", { name: "Add" }).click();
  await expect(signers.locator('[data-signer="Priya Shah"]')).toBeVisible();

  // Out with the client: each signer gets their own link.
  await page.getByRole("button", { name: "Mark sent and get the link" }).click();
  const clientBox = page.getByRole("textbox", { name: "Link to copy" });
  await expect(clientBox).toHaveValue(/\/doc\//);
  const clientUrl = await clientBox.inputValue();
  const priyaBox = page.getByRole("textbox", { name: "Priya Shah's link" });
  await expect(priyaBox).toHaveValue(/\/doc\/s\./);
  const priyaUrl = await priyaBox.inputValue();

  // The client signs: it waits for the others.
  const vikram = await browser.newPage();
  await vikram.goto(clientUrl);
  await expect(vikram.getByText("Both partners agree to the terms.")).toBeVisible();
  await sign(vikram, "Vikram Rao");
  await expect(vikram.getByText("Signed. Thank you!")).toBeVisible();
  await expect(vikram.getByText(/complete once everyone else has signed/)).toBeVisible();
  await vikram.reload();
  await expect(vikram.getByText(/You've signed\. Thank you!/)).toBeVisible();
  await expect(vikram.getByText(/Priya Shah/).first()).toBeVisible();
  await expect(vikram.locator("[data-signatures]")).toContainText("Vikram Rao");
  expect((await db`select status from billing_documents where id = ${id}`)[0]!.status).toBe("viewed");

  // Signed by someone: the team's editor is locked and signers can't change.
  await page.reload();
  await expect(page.getByText("Someone has signed, so it can't be changed now.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save", exact: true })).toHaveCount(0);
  await expect(signers.getByRole("button", { name: "Add signer" })).toHaveCount(0);

  // Priya signs on her own link.
  const priya = await browser.newPage();
  await priya.goto(priyaUrl);
  await expect(priya.getByText("Both partners agree to the terms.")).toBeVisible();
  await expect(priya.getByLabel("Your full name")).toHaveValue("Priya Shah");
  await sign(priya, "Priya Shah");
  await expect(priya.getByText("Signed. Thank you!")).toBeVisible();
  await priya.reload();
  await expect(priya.getByText(/You've signed\. Thank you!/)).toBeVisible();

  // We countersign last: it's signed by everyone.
  await page.reload();
  await page.getByRole("button", { name: "Countersign" }).click();
  const cs = page.getByRole("dialog");
  await cs.getByLabel("Your full name").fill("Studio Owner");
  await draw(page);
  await cs.getByRole("button", { name: "Sign", exact: true }).click();
  await expect(page.getByText("Countersigned. Everyone has signed.")).toBeVisible();
  const done = (await db`select status, signer_name, countersigner_name from billing_documents where id = ${id}`)[0]!;
  expect(done).toMatchObject({ status: "signed", signer_name: "Vikram Rao", countersigner_name: "Studio Owner" });
  expect((await db`select signer_name from billing_document_signers where document_id = ${id}`)[0]!.signer_name).toBe("Priya Shah");

  await vikram.reload();
  await expect(vikram.locator("[data-signatures]")).toContainText("Signed by everyone");
  for (const name of ["Vikram Rao", "Priya Shah", "Studio Owner"]) await expect(vikram.locator("[data-signatures]")).toContainText(name);
});
