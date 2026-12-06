import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// The social planner shows days and times in the device's zone. A device outside the server's zone (UTC) must still get a
// clean page: no hydration error (the server's version thrown away), and the calendar on the device's own clock.
test.use({ timezoneId: "America/New_York" });

test("social planner in a device's own time zone: no hydration error", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { subAccountId } = await newWorkspace(page, "Planner");
  for (const view of ["month", "week", "list"]) {
    await page.goto(`/s/${subAccountId}/social?view=${view}`);
    await expect(page.getByText("Times are in your device's time zone (America/New_York).")).toBeVisible();
    await expect(page.getByRole("tab", { name: view })).toHaveAttribute("aria-selected", "true");
  }
  expect(errors).toEqual([]);
});
