import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

async function newCalendar(page: import("@playwright/test").Page, subAccountId: string, name: string) {
  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New calendar" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create calendar" }).click();
  await page.waitForURL(/calendars\/[0-9a-f-]{36}/);
  return /calendars\/([0-9a-f-]{36})/.exec(page.url())![1]!;
}

test("a booking menu lists several calendars on one link, in the chosen order, and each card opens its booking page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Menus");
  await newCalendar(page, subAccountId, "Free consultation");
  const review = await newCalendar(page, subAccountId, "Treatment review");

  await page.goto(`/s/${subAccountId}/calendars?tab=calendars`);
  await page.getByRole("button", { name: "New booking menu" }).click();
  const dialog = page.getByRole("dialog", { name: "New booking menu" });
  await dialog.getByLabel("Name", { exact: true }).fill("Book a visit");
  await dialog.getByLabel("Description").fill("Pick what you need.");
  // Both calendars start ticked; the review goes first.
  await expect(dialog.getByRole("checkbox", { name: "Free consultation" })).toBeChecked();
  await dialog.getByRole("button", { name: "Move Treatment review up" }).click();
  await dialog.getByRole("button", { name: "Create menu" }).click();
  await expect(page.getByText("Booking menu created.")).toBeVisible();
  const link = await page.getByLabel("Link to Book a visit").inputValue();
  expect(link).toMatch(/\/book\/menu\/[0-9a-f-]{36}$/);

  const visitor = await browser.newPage();
  await visitor.goto(new URL(link).pathname);
  await expect(visitor.getByRole("heading", { name: "Book a visit" })).toBeVisible();
  await expect(visitor.getByText("Pick what you need.")).toBeVisible();
  const cards = visitor.getByRole("link", { name: /Pick a time/ });
  await expect(cards).toHaveCount(2);
  await expect(cards.first()).toContainText("Treatment review");
  await expect(cards.first()).toContainText("30 min");
  await cards.first().click();
  await visitor.waitForURL(new RegExp(`/book/${review}$`));
  await expect(visitor.getByRole("heading", { name: "Treatment review" })).toBeVisible();

  // Turned off: the link stops working.
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("dialog", { name: "Edit booking menu" }).getByLabel("Live (the link works)").uncheck();
  await page.getByRole("dialog", { name: "Edit booking menu" }).getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Booking menu saved.")).toBeVisible();
  const res = await visitor.goto(new URL(link).pathname);
  expect(res?.status()).toBe(404);
  await visitor.close();
});
