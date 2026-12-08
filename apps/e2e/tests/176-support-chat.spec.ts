import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Support chat (docs/SUPPORT.md "Support chat"): the Help chat in the sidebar answers from the help articles (with no
// AI key in tests it lists matching articles), "Talk to a person" hands it to the support inbox, staff answer there and
// the customer reads the answer in the chat, which is remembered when the panel opens again.
test("Support chat: ask the assistant, hand over to a person, staff answer in the chat", async ({ page }) => {
  const { email, subAccountId } = await newWorkspace(page, "Chatting");
  const [me] = await db`select id from profiles where email = lower(${email})`;
  const question = `How do I import contacts ${Date.now()}?`;

  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Ask for help" }).click();
  const chat = page.getByRole("dialog", { name: "Help chat" });
  await chat.getByLabel("Your message").fill(question);
  await chat.getByLabel("Your message").press("Enter");
  await expect(chat.getByText(question)).toBeVisible();
  await expect(chat.getByText(/pass this chat to the support team/)).toBeVisible();
  const [thread] = await db`select id, kind, status from support_threads where subject = ${question}`;
  expect(thread).toMatchObject({ kind: "chat", status: "bot" });
  // Nobody on staff is told while the assistant has it.
  expect((await db`select count(*)::int as n from support_notifications where thread_id = ${thread!.id}`)[0]!.n).toBe(0);

  await chat.getByRole("button", { name: "Talk to a person" }).click();
  await expect(chat.getByText("Passed to the support team.", { exact: false })).toBeVisible();
  await expect.poll(async () => (await db`select status from support_threads where id = ${thread!.id}`)[0]!.status).toBe("open");

  // Support staff answer from the inbox.
  await db`insert into platform_admins (user_id, role) values (${me!.id}, 'support') on conflict (user_id) do update set role = 'support'`;
  try {
    await page.goto("/admin/support");
    await page.getByRole("link", { name: question }).click();
    await page.waitForURL(`**/admin/support/${thread!.id}`);
    await page.getByLabel("Reply").fill("Open Contacts, then Import, and choose your CSV.");
    await page.getByRole("button", { name: "Send" }).click();
    await expect(page.getByText("Open Contacts, then Import, and choose your CSV.")).toBeVisible();
  } finally {
    await db`delete from platform_admins where user_id = ${me!.id}`;
  }

  // Back in the account, the chat opens where it was, with the answer; the next message goes to the person.
  await page.goto(`/s/${subAccountId}/contacts`);
  await page.getByRole("button", { name: "Ask for help" }).click();
  await expect(chat.getByText("Open Contacts, then Import, and choose your CSV.")).toBeVisible();
  await chat.getByLabel("Your message").fill("Thanks, that worked");
  await chat.getByRole("button", { name: "Send" }).click();
  await expect(chat.locator('[data-chat-message="you"]', { hasText: "Thanks, that worked" })).toBeVisible();
  await expect(chat.getByLabel("Your message")).toHaveValue("");
  await expect
    .poll(async () => (await db`select author_kind from support_messages where thread_id = ${thread!.id} order by created_at`).map((m) => m.author_kind))
    .toEqual(["customer", "ai", "system", "staff", "customer"]);

  // It shows in the account's support tickets as a chat.
  await page.goto(`/s/${subAccountId}/help/tickets`);
  await expect(page.getByRole("link", { name: question })).toBeVisible();
});
