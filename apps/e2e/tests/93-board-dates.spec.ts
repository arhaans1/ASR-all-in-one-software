import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// The agency team board on a device east of India (Tokyo): a task's due day is the day it was set for (not the day before),
// a task due yesterday on the device's own calendar is marked overdue, and the page hydrates without an error.
test.use({ timezoneId: "Asia/Tokyo" });

test("team board in Tokyo: due days as set, yesterday's task overdue, no hydration error", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  const { agencyId, email } = await newWorkspace(page, "BoardTz");
  const [me] = await db<{ id: string }[]>`select id from profiles where email = lower(${email})`;
  const yesterday = new Date(Date.now() - 86_400_000).toLocaleDateString("en-CA", { timeZone: "Asia/Tokyo" });
  const label = (d: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(`${d}T00:00:00Z`));
  await db`insert into team_tasks ${db([
    { agency_id: agencyId, board_user_id: me!.id, title: "Send the January report", due_on: "2027-01-20", created_by: me!.id },
    { agency_id: agencyId, board_user_id: me!.id, title: "Call back Dr. Rao", due_on: yesterday, created_by: me!.id },
  ])}`;

  await page.goto(`/agency/${agencyId}/board`);
  const report = page.getByRole("button", { name: /Send the January report/ });
  await expect(report).toContainText("20 Jan");
  await expect(report.getByText("20 Jan")).not.toHaveClass(/text-danger/);
  const late = page.getByRole("button", { name: /Call back Dr\. Rao/ });
  await expect(late.getByText(label(yesterday))).toHaveClass(/text-danger/);
  expect(errors).toEqual([]);
});
