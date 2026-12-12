import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

test("email signature: saved under My profile → Email, added under inbox emails when ticked, left off when unticked", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Signed");
  const email = `${unique("meera")}@gmail.com`;

  // Without a signature, the composer offers to add one (checked below); save one first.
  // The old address still works: it moved to My profile → Email.
  await page.goto("/account/signature");
  await expect(page).toHaveURL(/\/account\/email$/);
  await expect(page.getByRole("heading", { name: "Your email signature" })).toBeVisible();
  await page.getByLabel("Signature").fill("Asha Rao\nClinic manager, Smile Dental");
  await page.getByRole("button", { name: "Save signature" }).click();
  await expect(page.getByText("Signature saved.")).toBeVisible();

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Meera");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  await page.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  await page.getByRole("button", { name: "Message" }).click();
  await page.waitForURL(/conversations\?c=/);
  const conversationId = new URL(page.url()).searchParams.get("c")!;

  // Ticked by default: the signature goes under the message.
  await page.getByLabel("Send as").selectOption("email");
  await expect(page.getByLabel("Add my signature")).toBeChecked();
  await page.getByLabel("Subject").fill("Your visit");
  await page.getByLabel("Message").fill("See you at 5, Meera.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator("p", { hasText: "Clinic manager, Smile Dental" })).toBeVisible();
  await eventually(async () => (await sentTo("ses")).find((r) => JSON.stringify(r.body).includes(email) && JSON.stringify(r.body).includes("Clinic manager")), "the signed SES send");

  // Unticked: just the message. WhatsApp and notes never show the tickbox.
  await page.getByLabel("Add my signature").uncheck();
  await page.getByLabel("Subject").fill("Quick one");
  await page.getByLabel("Message").fill("Thanks!");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator("p", { hasText: "Thanks!" })).toBeVisible();
  await page.getByLabel("Send as").selectOption("note");
  await expect(page.getByLabel("Add my signature")).toHaveCount(0);

  const bodies = (await db`select body from messages where conversation_id = ${conversationId} and channel = 'email' order by created_at`).map((m) => m.body);
  expect(bodies).toEqual(["See you at 5, Meera.\n\nAsha Rao\nClinic manager, Smile Dental", "Thanks!"]);
});
