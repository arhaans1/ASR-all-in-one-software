import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("calendar event title: fields added with the buttons are saved; empty goes back to the default", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Titles");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Strategy call");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  const title = page.getByLabel("Event title in connected calendars");
  await expect(title).toHaveAttribute("placeholder", "Strategy call: {{contact.name}}");
  await page.getByRole("group", { name: "Add a field to the event title" }).getByRole("button", { name: "+ First name" }).click();
  await expect(title).toHaveValue("{{contact.first_name}}");
  await expect(title).toBeFocused(); // typing goes on after the field
  await title.pressSequentially(" <> Asha");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Calendar saved.")).toBeVisible();
  expect((await db`select event_title from calendars where id = ${calendarId}`)[0]).toEqual({ event_title: "{{contact.first_name}} <> Asha" });

  await page.reload();
  await expect(title).toHaveValue("{{contact.first_name}} <> Asha");
  await title.fill("");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Calendar saved.")).toBeVisible();
  expect((await db`select event_title from calendars where id = ${calendarId}`)[0]).toEqual({ event_title: null });
});
