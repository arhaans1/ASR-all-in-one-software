import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

test("member chat: the team turns it on; one member messages another from Members; the other sees it, replies, and blocks", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Chat");
  // A group with two members gives both of them the main community.
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Cohort 1");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();
  const emailA = `${unique("chat-a")}@gmail.com`;
  const emailB = `${unique("chat-b")}@gmail.com`;
  await main.getByRole("link", { name: "Members" }).click();
  for (const [email, name] of [[emailA, "Neha Kapoor"], [emailB, "Ravi Sharma"]] as const) {
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Add member" }).click();
    await expect(page.getByText(email)).toBeVisible();
  }

  // Off by default: no Chats tab and no Message buttons.
  const a = await browser.newPage();
  await studentSignIn(a, subAccountId, emailA);
  await a.goto(`/learn/${subAccountId}/members`);
  await expect(a.locator("li[data-member]").filter({ hasText: "Ravi Sharma" })).toBeVisible();
  // The Chat button still shows on each card, and says chat is off when tapped (no conversation link).
  await expect(a.getByRole("link", { name: /^Chat with/ })).toHaveCount(0);
  await a.getByRole("button", { name: /^Chat with Ravi S/ }).click();
  await expect(a.getByRole("status").filter({ hasText: "Chat isn't turned on in this community yet." })).toBeVisible();
  await expect(a.getByRole("link", { name: /^Messages/ })).toHaveCount(0);

  // The team turns it on in the main community's settings.
  await page.goto(`/s/${subAccountId}/community`);
  await main.getByText("Main community · everyone with access").click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByLabel(/Let members message each other/).check();
  await page.getByRole("button", { name: "Save member chat" }).click();
  await expect(page.getByText("Members can message each other.")).toBeVisible();

  // Member A messages member B from the Members page.
  await a.reload();
  await a.getByRole("listitem").filter({ hasText: "Ravi S" }).getByRole("link", { name: "Chat with Ravi S" }).click();
  await a.waitForURL(/\/chats\/[0-9a-f-]{36}/);
  await expect(a.getByRole("heading", { name: "Ravi S" })).toBeVisible();
  await a.getByRole("textbox", { name: "Message" }).fill("Hi Ravi, want to study together this week?");
  await a.getByRole("button", { name: "Send" }).click();
  const threadA = a.getByRole("list", { name: "Messages with Ravi S" });
  await expect(threadA.locator('[data-chat-message="mine"]').getByText("Hi Ravi, want to study together this week?")).toBeVisible();

  // B was emailed, without the message text (besides the invite to the portal sent when the team added them).
  const mails = await db`select m.body from messages m join conversations c on c.id = m.conversation_id join contacts k on k.id = c.contact_id
    where k.sub_account_id = ${subAccountId} and lower(k.email) = ${emailB} and m.direction = 'outbound' and m.body not like '%has given you access to%'`;
  expect(mails.length).toBe(1);
  expect(String(mails[0]!.body)).not.toContain("study together");

  // B sees the unread badge, opens the chat, and replies.
  const b = await browser.newPage();
  await studentSignIn(b, subAccountId, emailB);
  await b.goto(`/learn/${subAccountId}/members`);
  await expect(b.locator("[data-chat-unread]").first()).toHaveText("1");
  await b.getByRole("link", { name: /^Messages/ }).filter({ visible: true }).first().click();
  await b.waitForURL(/\/chats$/);
  const row = b.locator('[data-chat="Neha K"]');
  await expect(row.getByText("Hi Ravi, want to study together this week?")).toBeVisible();
  await expect(row.getByLabel("1 unread")).toBeVisible();
  await row.getByRole("link").click();
  await b.getByRole("textbox", { name: "Message" }).fill("Yes! Thursday evening?");
  await b.getByRole("button", { name: "Send" }).click();
  await expect(b.getByRole("list", { name: "Messages with Neha K" }).locator('[data-chat-message="mine"]').getByText("Yes! Thursday evening?")).toBeVisible();
  await expect(b.locator("[data-chat-unread]")).toHaveCount(0);

  // A sees the reply (the page refreshes itself).
  await expect(threadA.locator('[data-chat-message="theirs"]').getByText("Yes! Thursday evening?")).toBeVisible({ timeout: 20_000 });

  // B blocks A: neither can message the other until it's undone.
  b.once("dialog", (d) => d.accept());
  await b.getByRole("button", { name: "Block" }).click();
  await expect(b.getByText("You blocked Neha K. Unblock to message them.")).toBeVisible();
  await a.reload();
  await expect(a.getByText("You can't message Ravi S right now.")).toBeVisible();
  await expect(a.getByRole("textbox", { name: "Message" })).toHaveCount(0);
  await b.getByRole("button", { name: "Unblock" }).click();
  await expect(b.getByRole("textbox", { name: "Message" })).toBeVisible();

  // The team can't see the chats anywhere: nothing about them in the account's conversations.
  const [leak] = await db`select count(*)::int as n from messages m join conversations c on c.id = m.conversation_id
    join contacts k on k.id = c.contact_id where k.sub_account_id = ${subAccountId} and (m.body like '%study together%' or m.body like '%Thursday evening%')`;
  expect(leak).toMatchObject({ n: 0 });
});
