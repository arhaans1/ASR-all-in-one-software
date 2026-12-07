import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

test("Inbox: an email with Cc and Bcc goes to everyone, and the thread shows the copies", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "CcBcc");
  const email = `${unique("kavya")}@gmail.com`;

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Kavya");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByRole("button", { name: "Add contact" }).click();
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");

  await page.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  await page.getByRole("button", { name: "Message" }).click();
  await page.waitForURL(/conversations\?c=/);
  await page.getByLabel("Send as").selectOption("email");
  await page.getByLabel("Subject").fill("Your quote");
  await page.getByRole("button", { name: "Cc / Bcc" }).click();
  // A bad address is named and nothing goes out.
  await page.getByLabel("Cc", { exact: true }).fill("partner@example.com, nope");
  await page.getByLabel("Message").fill("Hi Kavya, the quote is below.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText(`Cc: "nope" isn't a valid email address.`)).toBeVisible();

  await page.getByLabel("Cc", { exact: true }).fill("Partner@Example.com");
  await page.getByLabel("Bcc", { exact: true }).fill("boss@example.com");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Hi Kavya, the quote is below.")).toBeVisible();
  await expect(page.getByText("Cc: partner@example.com · Bcc: boss@example.com")).toBeVisible();

  const sent = await eventually(async () => (await sentTo("ses")).find((r) => r.path === "/v2/email/outbound-emails" && JSON.stringify(r.body).includes(email)), "the SES send");
  expect((sent.body as { Destination: unknown }).Destination).toEqual({ ToAddresses: [email], CcAddresses: ["partner@example.com"], BccAddresses: ["boss@example.com"] });
  const [out] = await db`select m.cc, m.bcc, m.status from messages m join conversations c on c.id = m.conversation_id where c.contact_id = ${contact.id} and m.direction = 'outbound'`;
  expect(out).toMatchObject({ cc: ["partner@example.com"], bcc: ["boss@example.com"], status: "sent" });
});
