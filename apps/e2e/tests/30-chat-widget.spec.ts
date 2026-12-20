import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, unique } from "./helpers";

test("website chat: a visitor starts a chat, the team replies from Conversations, the visitor sees it and answers", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Chat");
  await page.goto(`/s/${subAccountId}/conversations/channels`);
  await page.getByRole("tab", { name: /chat and AI/ }).click();
  await page.getByRole("button", { name: "Set up chat" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Talk to Chat Clinic");
  await dialog.getByLabel("Greeting").fill("Hi! Ask us anything.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  const [widget] = await db`select id from messaging_channels where sub_account_id = ${subAccountId} and kind = 'chat'`;
  await expect(page.getByRole("textbox", { name: "Link to copy" }).first()).toHaveValue(new RegExp(`data-chat="${widget!.id}"`));
  expect((await page.request.get("/chat.js")).status()).toBe(200);

  // The visitor (the frame the bubble opens).
  const visitor = await browser.newPage();
  const email = `${unique("chatter")}@gmail.com`;
  await visitor.goto(`/chat/${widget!.id}`);
  await expect(visitor.getByText("Talk to Chat Clinic")).toBeVisible();
  await expect(visitor.getByText("Hi! Ask us anything.")).toBeVisible();
  await visitor.getByRole("textbox", { name: "Your name" }).fill("Sana Sheikh");
  await visitor.getByRole("textbox", { name: "Email" }).fill(email);
  await visitor.getByRole("textbox", { name: "Message" }).fill("Do you have a slot on Saturday?");
  await visitor.getByRole("button", { name: "Start chat" }).click();
  const log = visitor.getByRole("log", { name: "Chat messages" });
  await expect(log.getByText("Do you have a slot on Saturday?")).toBeVisible();
  await expect(log.getByText(/We'll reply here soon/)).toBeVisible();

  // A contact from the chat, with its conversation.
  const contact = await eventually(async () => (await db`select id, first_name, last_name, source from contacts where sub_account_id = ${subAccountId} and email = ${email}`)[0], "the chat contact");
  expect(contact).toMatchObject({ first_name: "Sana", last_name: "Sheikh" });
  const [conv] = await db`select id from conversations where contact_id = ${contact.id}`;

  // The team answers with "Website chat" picked by default.
  await page.goto(`/s/${subAccountId}/conversations?c=${conv!.id}`);
  await expect(page.locator("p").getByText("Do you have a slot on Saturday?")).toBeVisible();
  await expect(page.getByLabel("Send as")).toHaveValue("chat");
  await page.getByLabel("Message").fill("Yes, 11 am works. Shall I book it?");
  await page.getByRole("button", { name: "Send", exact: true }).click();
  await expect(page.locator("p").getByText("Yes, 11 am works. Shall I book it?")).toBeVisible();

  // The open chat picks it up (it checks every few seconds), and the visitor answers.
  await expect(log.getByText("Yes, 11 am works. Shall I book it?")).toBeVisible({ timeout: 15_000 });
  await visitor.getByRole("textbox", { name: "Message" }).fill("Yes please!");
  await visitor.getByRole("button", { name: "Send" }).click();
  await expect(log.getByText("Yes please!")).toBeVisible();

  // The inbox refreshes on its own while a chat is open.
  await expect(page.locator("p").getByText("Yes please!")).toBeVisible({ timeout: 15_000 });
  const msgs = await db`select direction, channel, body from messages where conversation_id = ${conv!.id} order by created_at`;
  expect(msgs.map((m) => `${m.direction}:${m.channel}`)).toEqual(["inbound:chat", "outbound:chat", "inbound:chat"]);

  // "Start a new chat" forgets the session: the earlier messages aren't shown any more.
  await visitor.getByRole("button", { name: "Start a new chat" }).click();
  await expect(visitor.getByRole("button", { name: "Start chat" })).toBeVisible();
  await expect(visitor.getByText("Yes please!")).toHaveCount(0);
});
