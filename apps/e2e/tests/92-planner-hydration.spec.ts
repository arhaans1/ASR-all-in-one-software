import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The social planner and a webinar's registration page show times in the device's zone. A device outside the server's zone
// (UTC) must still get a clean page: no hydration error (the server's version thrown away with a flash of other times).
test.use({ timezoneId: "America/New_York" });

test("social planner and webinar registration in a device's own time zone: no hydration error", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { agencyId, subAccountId } = await newWorkspace(page, "Planner");
  for (const view of ["month", "week", "list"]) {
    await page.goto(`/s/${subAccountId}/social?view=${view}`);
    await expect(page.getByText("Times are in your device's time zone (America/New_York).")).toBeVisible();
    await expect(page.getByRole("tab", { name: view })).toHaveAttribute("aria-selected", "true");
  }

  // A live webinar set in India time at 7 pm on 20 Jan 2027: a visitor in New York sees 8:30 am that day.
  const [w] = await db`insert into webinars ${db({ agency_id: agencyId, sub_account_id: subAccountId, title: "Smile makeover masterclass", kind: "live", status: "published", timezone: "Asia/Kolkata", starts_at: new Date("2027-01-20T13:30:00Z"), duration_minutes: 60 })} returning id`;
  await page.goto(`/w/${w!.id}`);
  await expect(page.getByText("Wednesday, 20 January at 8:30 am")).toBeVisible();
  await expect(page.getByText("Times are in your time zone (America/New York).")).toBeVisible();
  expect(errors).toEqual([]);
});
