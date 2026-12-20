import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/CONVERSATIONS.md "Office hours".
test("website chat: office hours show an away message outside them, and the button can sit on the left", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Away");
  await page.goto(`/s/${subAccountId}/conversations/channels`);
  await page.getByRole("tab", { name: /chat and AI/ }).click();
  await page.getByRole("button", { name: "Set up chat" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Title").fill("Talk to Away Clinic");
  await dialog.getByRole("radio", { name: "Left" }).check();
  await dialog.getByLabel("Show when you're away").check();
  // Open every day but today (in India, the account's zone), so the team is away now.
  const today = new Intl.DateTimeFormat("en-US", { timeZone: "Asia/Kolkata", weekday: "short" }).format(new Date()).toLowerCase();
  for (const d of ["mon", "tue", "wed", "thu", "fri", "sat", "sun"]) await dialog.getByRole("checkbox", { name: d, exact: true }).setChecked(d !== today);
  await dialog.getByLabel("From").fill("09:30");
  await dialog.getByLabel("Until").fill("18:00");
  await dialog.getByLabel("Away message").fill("We're closed today. Leave a message and we'll call you back.");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  const [widget] = await db`select id, settings from messaging_channels where sub_account_id = ${subAccountId} and kind = 'chat'`;
  expect(widget!.settings).toMatchObject({ position: "left", hoursOn: true, hoursFrom: "09:30", hoursTo: "18:00" });

  // Saved settings come back in the form.
  await page.locator("[data-chat-card]").getByRole("button", { name: "Edit" }).click();
  await expect(page.getByRole("dialog").getByLabel("From")).toHaveValue("09:30");
  await expect(page.getByRole("dialog").getByRole("checkbox", { name: today, exact: true })).not.toBeChecked();
  await page.keyboard.press("Escape");

  // What the loader script gets: the side and that the team is away.
  const look = await (await page.request.get(`/api/chat/${widget!.id}`)).json();
  expect(look.widget).toMatchObject({ position: "left", away: true, awayMessage: "We're closed today. Leave a message and we'll call you back." });
  expect(look.widget.backAt).toMatch(/at 9:30 am$/);

  // The visitor sees the away note (and can still write).
  const visitor = await browser.newPage();
  await visitor.goto(`/chat/${widget!.id}`);
  await expect(visitor.getByText("Talk to Away Clinic")).toBeVisible();
  const note = visitor.getByRole("status").filter({ hasText: "We're closed today." });
  await expect(note).toBeVisible();
  await expect(note).toContainText("Office hours:");
  await expect(note).toContainText("9:30 am – 6:00 pm");
  await expect(visitor.getByRole("button", { name: "Start chat" })).toBeEnabled();

  // Turning office hours off: never away.
  await page.locator("[data-chat-card]").getByRole("button", { name: "Edit" }).click();
  await page.getByRole("dialog").getByLabel("Show when you're away").uncheck();
  await page.getByRole("dialog").getByRole("button", { name: "Save" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  expect((await (await page.request.get(`/api/chat/${widget!.id}`)).json()).widget).toMatchObject({ away: false, awayMessage: null });
});
