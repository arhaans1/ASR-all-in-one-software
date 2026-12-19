import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

test("contacts: add, edit, tag, note, search, then a deal moved through the pipeline to won", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Crm");
  const email = `${unique("anita")}@gmail.com`;

  // Add a contact with tags.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Anita");
  await dialog.getByLabel("Last name").fill("Desai");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Phone").fill("98450 22334");
  await dialog.getByLabel("Tags").fill("lead, Diwali Offer");
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("link", { name: /Anita Desai/ })).toBeVisible();
  const [c] = await db`select id, phone, tags from contacts where sub_account_id = ${subAccountId} and email = ${email}`;
  expect(c).toMatchObject({ phone: "+919845022334" });
  expect([...c!.tags].sort()).toEqual(["Diwali Offer", "lead"].sort());

  // Search by phone digits and by name.
  await page.getByLabel("Search contacts").fill("22334");
  await page.getByLabel("Search contacts").press("Enter");
  await expect(page.getByRole("link", { name: /Anita Desai/ })).toBeVisible();
  await page.getByLabel("Search contacts").fill("nobody-here");
  await page.getByLabel("Search contacts").press("Enter");
  await expect(page.getByRole("link", { name: /Anita Desai/ })).toBeHidden();

  // Edit on the contact page.
  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  // The browser tab names the contact.
  await expect(page).toHaveTitle("Anita Desai · ASR All-in-One");
  // About saves each field as you leave it (Enter here), with an Undo in the toast.
  await page.getByLabel("Company", { exact: true }).fill("Desai Dental");
  await page.getByLabel("Company", { exact: true }).press("Enter");
  await expect(page.getByText("Company saved.")).toBeVisible();
  await page.getByLabel("Last name", { exact: true }).fill("Desai-Rao");
  await page.getByLabel("Last name", { exact: true }).press("Enter");
  await expect(page.getByText("Last name saved.")).toBeVisible();
  await expect
    .poll(async () => (await db`select last_name, company_name, email, phone from contacts where id = ${c!.id}`)[0])
    .toMatchObject({ last_name: "Desai-Rao", company_name: "Desai Dental", email, phone: "+919845022334" });

  // A note.
  await page.getByLabel("New note").fill("Wants a quote for implants");
  await page.getByRole("button", { name: "Add note" }).click();
  // .first(): the note card (the Activity timeline shows it too).
  await expect(page.getByText("Wants a quote for implants").first()).toBeVisible();
  await page.reload();
  await expect(page.getByText("Wants a quote for implants").first()).toBeVisible();

  // A deal for her on the default pipeline, then moved and won.
  await page.goto(`/s/${subAccountId}/opportunities`);
  await page.getByRole("button", { name: "Add deal" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Deal name").fill("Implants package");
  await dialog.getByLabel("Contact").selectOption({ label: "Anita Desai-Rao" });
  await dialog.getByLabel("Value (₹)").fill("45000");
  await dialog.getByRole("button", { name: /Add deal|Create|Save/ }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Implants package", { exact: true })).toBeVisible();
  // The card shows at once; the deal is saved a moment later.
  const deal = await eventually(async () => (await db`select o.id, o.value, o.status, s.name as stage from opportunities o join pipeline_stages s on s.id = o.stage_id where o.contact_id = ${c!.id}`)[0], "the saved deal");
  expect(deal).toMatchObject({ status: "open", stage: "New lead" });
  expect(Number(deal.value)).toBe(45000);
  await expect(page.getByText(/₹45,000/).first()).toBeVisible();

  // The contact name (with its avatar) and the deal title open the contact drawer without leaving the board; the X
  // closes it. The card's white space and its Open deal button open the deal.
  const card = page.locator("[data-deal-card='Implants package']");
  await card.locator("[data-contact-link]").click();
  const drawer = page.getByRole("dialog", { name: "Anita Desai-Rao" });
  await expect(drawer.getByText("Wants a quote for implants")).toBeVisible();
  await expect(drawer.getByRole("link", { name: "Open full contact page" })).toHaveAttribute("href", `/s/${subAccountId}/contacts/${c!.id}`);
  await expect(page).toHaveURL(/\/opportunities/);
  await drawer.getByRole("button", { name: "Close" }).click();
  await expect(drawer).toBeHidden();
  await card.locator("[data-contact-title]").click();
  await expect(drawer.getByText("Wants a quote for implants")).toBeVisible();
  await drawer.getByRole("button", { name: "Close" }).click();
  await expect(drawer).toBeHidden();

  await card.locator("> div").first().click({ position: { x: 4, y: 4 } });
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Stage").selectOption({ label: "Proposal sent" });
  await dialog.getByRole("button", { name: /Save/ }).click();
  await expect(dialog).toBeHidden();
  const [moved] = await db`select s.name as stage from opportunities o join pipeline_stages s on s.id = o.stage_id where o.id = ${deal.id}`;
  expect(moved!.stage).toBe("Proposal sent");

  await page.getByRole("button", { name: /^Implants package, .*Open deal$/ }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Status").selectOption("won");
  await dialog.getByRole("button", { name: /Save/ }).click();
  await expect(dialog).toBeHidden();
  const [won] = await db`select status from opportunities where id = ${deal.id}`;
  expect(won!.status).toBe("won");
  // Won deals leave the Open board and show under Won.
  await expect(page.getByText("Implants package")).toBeHidden();
  await page.getByRole("link", { name: "Won" }).click();
  await expect(page.getByText("Implants package", { exact: true })).toBeVisible();

  // The contact page shows the deal.
  await page.goto(`/s/${subAccountId}/contacts/${c!.id}`);
  await expect(page.getByText("Implants package", { exact: true })).toBeVisible();

  // Delete the contact from the ⋯ menu (confirmed in the app's dialog).
  await page.getByRole("button", { name: "More actions" }).first().click();
  await page.getByRole("menuitem", { name: "Delete contact" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete contact" }).click();
  await page.waitForURL(/\/contacts(\?|$)/);
  await eventually(async () => (await db`select id from contacts where id = ${c!.id}`).length === 0, "contact deleted");
  // Her deal goes with her (or loses its contact) rather than blocking the delete.
  const [d] = await db`select contact_id from opportunities where id = ${deal.id}`;
  expect(d === undefined || d.contact_id === null).toBe(true);
});
