import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo } from "./helpers";

// docs/CONVERSATIONS.md "Broadcasts": "Send test" emails the draft to you (or your team) before it goes out.
test("broadcasts: send a test email to yourself, with [Test] in the subject; outsiders are refused", async ({ page }) => {
  const { email, subAccountId } = await newWorkspace(page, "BcTest");

  await page.goto(`/s/${subAccountId}/broadcasts`);
  await page.getByRole("button", { name: "New broadcast" }).first().click();
  await page.getByRole("dialog").getByLabel("Name (only you see this)").fill("Launch");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/broadcasts\/[0-9a-f-]{36}/);
  const id = /broadcasts\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByLabel("Subject").fill("Doors open, {{contact.first_name | friend}}");
  await page.getByLabel("Message").fill("Hi {{contact.first_name | there}}, the course is live.");

  await page.getByRole("button", { name: "Send test" }).click();
  const dialog = page.locator("[data-broadcast-test]");
  await expect(dialog.getByLabel("Send to")).toHaveValue(email.toLowerCase());
  await dialog.getByRole("button", { name: "Send test" }).click();
  await expect(page.getByText(`Test sent to ${email.toLowerCase()}`)).toBeVisible();

  const mail = await eventually(async () => (await sentTo("ses")).map((r) => JSON.stringify(r.body)).find((b) => b.includes(email.toLowerCase()) && b.includes("Doors open")), "the test email");
  expect(mail).toContain("[Test] Doors open, friend");
  expect(mail).toContain("Hi there, the course is live.");
  // The draft was saved, and nothing was sent to contacts.
  const [b] = await db`select status, subject, recipients from broadcasts where id = ${id}`;
  expect(b).toMatchObject({ status: "draft", subject: "Doors open, {{contact.first_name | friend}}", recipients: 0 });

  // Someone outside the team can't be sent a test.
  await page.getByRole("button", { name: "Send test" }).click();
  await dialog.getByLabel("Send to").fill("stranger@gmail.com");
  await dialog.getByRole("button", { name: "Send test" }).click();
  await expect(page.getByText(/stranger@gmail\.com isn't on the team/)).toBeVisible();
});
