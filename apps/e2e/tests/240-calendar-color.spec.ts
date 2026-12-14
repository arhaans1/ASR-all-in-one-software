import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

/** The legend chip's dot colour for a calendar on the Calendar view. */
async function dot(page: Page, subAccountId: string, name: string) {
  await page.goto(`/s/${subAccountId}/calendars?tab=calendar`);
  const chip = page.getByRole("link", { name, exact: true });
  await expect(chip).toBeVisible();
  return chip.locator("span").first().evaluate((el) => getComputedStyle(el).backgroundColor);
}

test("calendar colours: pick one in Settings and the Calendar view uses it; Automatic goes back to the list", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Colours");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Consultation");
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  const calendarId = /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const settings = page.url();

  // The only calendar takes the first colour in the list (#4f46e5).
  expect(await dot(page, subAccountId, "Consultation")).toBe("rgb(79, 70, 229)");

  await page.goto(settings);
  await page.getByRole("button", { name: "Colour #db2777" }).click();
  await expect(page.getByRole("button", { name: "Colour #db2777" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Calendar saved.")).toBeVisible();
  expect((await db`select color from calendars where id = ${calendarId}`)[0]).toEqual({ color: "#db2777" });
  expect(await dot(page, subAccountId, "Consultation")).toBe("rgb(219, 39, 119)");

  await page.goto(settings);
  await expect(page.getByRole("button", { name: "Colour #db2777" })).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Automatic" }).click();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Calendar saved.")).toBeVisible();
  expect((await db`select color from calendars where id = ${calendarId}`)[0]).toEqual({ color: null });
  expect(await dot(page, subAccountId, "Consultation")).toBe("rgb(79, 70, 229)");
});
