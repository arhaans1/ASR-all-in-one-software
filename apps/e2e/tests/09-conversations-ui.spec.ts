import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

test("Conversations: snippet with merge fields, note, send later + cancel, star, assign, unread, close and search", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Desk");
  const email = `${unique("kavya")}@gmail.com`;

  // A snippet with merge fields.
  await page.goto(`/s/${subAccountId}/conversations/snippets`);
  await page.getByRole("button", { name: "New snippet" }).first().click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Prices");
  await dialog.getByLabel(/^Reply/).fill("Hi {{contact.first_name | there}}, our cleaning is ₹1,500.");
  await dialog.getByLabel("Email subject").fill("Our prices");
  await dialog.getByRole("button", { name: "Save snippet" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Prices", { exact: true })).toBeVisible();

  // A contact, then Message.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Add contact" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("First name").fill("Kavya");
  await dialog.getByLabel("Last name").fill("Iyer");
  await dialog.getByLabel("Email").fill(email);
  await dialog.getByLabel("Phone").fill("+91 98450 77777");
  await dialog.getByRole("button", { name: "Add contact" }).click();
  await expect(dialog).toBeHidden();
  const contact = await eventually(async () => (await db`select id from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the contact");
  await page.goto(`/s/${subAccountId}/contacts/${contact.id}`);
  await page.getByRole("button", { name: "Message" }).click();
  await page.waitForURL(/conversations\?c=/);
  const conversationId = new URL(page.url()).searchParams.get("c")!;

  // An internal note: not sent anywhere.
  await page.getByLabel("Send as").selectOption("note");
  await page.getByLabel("Message").fill("Prefers mornings");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.getByText("Prefers mornings")).toBeVisible();
  await expect(page.getByText("Internal note").first()).toBeVisible();

  // Snippet → email with the merge field filled and the snippet's subject.
  await page.getByLabel("Send as").selectOption("email");
  await page.getByLabel("Insert a snippet").selectOption({ label: "Prices" });
  await expect(page.getByLabel("Message")).toHaveValue("Hi Kavya, our cleaning is ₹1,500.");
  await expect(page.getByLabel("Subject")).toHaveValue("Our prices");

  // Send later, then cancel it: nothing goes out.
  await page.getByLabel("Send later").check();
  const inTwoDays = new Date(Date.now() + 2 * 86_400_000);
  const local = new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Kolkata", dateStyle: "short", timeStyle: "short" }).format(inTwoDays).replace(" ", "T");
  await page.getByLabel("Send at").fill(local);
  await page.getByRole("button", { name: "Schedule", exact: true }).click();
  await expect(page.getByText("Scheduled", { exact: true })).toBeVisible();
  const [scheduled] = await db`select id, status, scheduled_for from messages where conversation_id = ${conversationId} and status = 'scheduled'`;
  expect(scheduled).toBeTruthy();
  expect(Math.abs(new Date(scheduled!.scheduled_for).getTime() - inTwoDays.getTime())).toBeLessThan(120_000);
  // The composer is cleared after scheduling.
  await expect(page.getByLabel("Message")).toHaveValue("");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect.poll(async () => (await db`select status from messages where id = ${scheduled!.id}`)[0]!.status).toBe("cancelled");
  expect((await sentTo("ses")).some((r) => JSON.stringify(r.body).includes(email))).toBe(false);

  // Star → shows under Starred.
  await page.getByRole("button", { name: "Star", exact: true }).click();
  await expect(page.getByRole("button", { name: "Unstar" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/conversations?f=starred`);
  await expect(page.getByRole("link", { name: /Kavya Iyer/ })).toBeVisible();

  // Assign to me → shows under Mine.
  await page.goto(`/s/${subAccountId}/conversations?c=${conversationId}`);
  const assign = page.getByLabel("Assigned to");
  const me = await assign.locator("option", { hasText: "(you)" }).getAttribute("value");
  await assign.selectOption(me!);
  await expect.poll(async () => (await db`select assigned_user_id from conversations where id = ${conversationId}`)[0]!.assigned_user_id).toBe(me);
  await page.goto(`/s/${subAccountId}/conversations?f=mine`);
  await expect(page.getByRole("link", { name: /Kavya Iyer/ })).toBeVisible();
  await page.goto(`/s/${subAccountId}/conversations?f=unassigned`);
  await expect(page.getByRole("link", { name: /Kavya Iyer/ })).toBeHidden();

  // Close → leaves Open, shows under Closed; Reopen brings it back.
  await page.goto(`/s/${subAccountId}/conversations?c=${conversationId}`);
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/conversations?f=open`);
  await expect(page.getByRole("link", { name: /Kavya Iyer/ })).toBeHidden();
  await page.goto(`/s/${subAccountId}/conversations?f=closed`);
  await page.getByRole("link", { name: /Kavya Iyer/ }).click();
  await page.getByRole("button", { name: "Reopen" }).click();
  await expect(page.getByRole("button", { name: "Close", exact: true })).toBeVisible();

  // Send now: goes out by email.
  await page.getByLabel("Send as").selectOption("email");
  await page.getByLabel("Subject").fill("Tomorrow");
  await page.getByLabel("Message").fill("See you at 10, Kavya.");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await eventually(async () => (await sentTo("ses")).find((r) => JSON.stringify(r.body).includes(email)), "the SES send");

  // Mark as unread → leaves the thread, shows under Unread.
  await page.getByRole("button", { name: "Mark as unread" }).click();
  await page.waitForURL((u) => !u.searchParams.get("c"));
  await page.goto(`/s/${subAccountId}/conversations?f=unread`);
  await expect(page.getByRole("link", { name: /Kavya Iyer/ })).toBeVisible();

  // Search by name, phone digits and message text.
  // Full name, the phone as people type it, and an older message (the note), not only the latest.
  for (const q of ["Kavya Iyer", "98450 77777", "Prefers mornings"]) {
    await page.goto(`/s/${subAccountId}/conversations?f=open&q=${encodeURIComponent(q)}`);
    await expect(page.getByRole("link", { name: /Kavya Iyer/ }), `search "${q}"`).toBeVisible();
  }
  await page.goto(`/s/${subAccountId}/conversations?f=open&q=nobody-at-all`);
  await expect(page.getByRole("link", { name: /Kavya Iyer/ })).toBeHidden();
});
