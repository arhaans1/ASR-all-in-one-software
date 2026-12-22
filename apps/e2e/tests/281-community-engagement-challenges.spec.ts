import { expect, test } from "@playwright/test";
import { newWorkspace, studentSignIn, unique } from "./helpers";

// Engagement (docs/COMMUNITY.md "Engagement"): the team sets points and builds a challenge in Courses & Community →
// Engagement; a member joins it in the portal, ticks today's task (tomorrow's stays locked), checks in, and sees their
// points on the leaderboard with the dated log and "How to earn".

const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

test("engagement: points rules, a challenge with daily tasks, check-ins and the leaderboard", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Engage");
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Stretch Circle");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();
  const email = `${unique("priya")}@gmail.com`;
  await main.getByRole("link", { name: "Members" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Priya Nair");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // Points: the defaults are listed; a task is worth 3 from now on.
  await page.goto(`/s/${subAccountId}/learning/engagement`);
  const rules = page.getByTestId("points-rules");
  await expect(rules).toContainText("Finish a challenge task");
  await expect(rules.getByLabel("Points for Write a post")).toHaveValue("2");
  await rules.getByLabel("Points for Finish a challenge task").fill("3");
  await page.getByRole("button", { name: "Save points" }).click();
  await expect(page.getByText("Points saved. New activity earns the new amounts.")).toBeVisible();

  // A challenge from today: two days, a task each, then published.
  await page.getByRole("link", { name: "Challenges", exact: true }).click();
  await expect(page.getByText("No challenges yet")).toBeVisible();
  await page.getByLabel("Name").fill("Two-day stretch");
  await page.getByLabel("First day").fill(today);
  await page.getByLabel("Days").fill("2");
  await page.getByRole("button", { name: "Create challenge" }).click();
  await page.waitForURL(/tab=challenges&c=[0-9a-f-]{36}/);
  await page.getByLabel("Tasks").fill("1 | Stretch for 5 minutes\n2 | Stretch for 10 minutes | Slowly");
  await page.getByRole("button", { name: "Save tasks" }).click();
  await expect(page.getByText("2 tasks saved.")).toBeVisible();
  await page.getByLabel("Status").selectOption("published");
  await page.getByRole("button", { name: "Set" }).click();
  await expect(page.getByText("Published. Members see it under Challenges.")).toBeVisible();

  // The member joins and ticks day 1; day 2 is locked.
  const member = await (await browser.newContext({ viewport: { width: 1440, height: 1000 } })).newPage();
  await studentSignIn(member, subAccountId, email);
  await member.goto(`/learn/${subAccountId}/challenges`);
  await expect(member.getByRole("region", { name: "Happening now" })).toContainText("Two-day stretch");
  await member.getByRole("link", { name: /Two-day stretch/ }).click();
  await member.getByRole("button", { name: "Join the challenge" }).click();
  const day1 = member.getByRole("button", { name: 'Mark "Stretch for 5 minutes" done' });
  await expect(day1).toBeEnabled();
  await expect(member.getByRole("button", { name: 'Mark "Stretch for 10 minutes" done' })).toBeDisabled();
  await expect(member.getByText("Opens on day 2")).toBeVisible();
  await day1.click();
  await expect(member.getByRole("button", { name: 'Mark "Stretch for 5 minutes" not done' })).toHaveAttribute("aria-pressed", "true");
  await member.reload();
  await expect(member.getByText("Your progress: 1 of 2 tasks")).toBeVisible();
  await expect(member.getByRole("complementary", { name: "Everyone's progress" })).toContainText("Priya");

  // Check in once (the second click says so), then the leaderboard: 3 + 1 points this month, with the log.
  await member.goto(`/learn/${subAccountId}/leaderboard`);
  await member.getByRole("button", { name: "Check in for today" }).click();
  await expect(member.getByText("Checked in: +1 point")).toBeVisible();
  await member.reload();
  await expect(member.locator("[data-my-rank]")).toContainText("4 points · #1 this month");
  await expect(member.locator("[data-my-points]")).toContainText("Check in for the day");
  await expect(member.locator("[data-my-points]")).toContainText("Finish a challenge task");
  await expect(member.getByRole("button", { name: "Checked in today" })).toBeVisible();
  // "How to earn" shows the portal's own amounts.
  await member.getByText("Points log").click();
  await expect(member.locator("[data-my-points]").getByText("Finish a challenge task").first()).toBeVisible();
  await expect(member.locator("[data-how-to-earn]")).toContainText("Finish a challenge task");

  // The team sees the progress and the engagement numbers.
  await page.reload();
  await expect(page.getByText("1 joined · 0 completed")).toBeVisible();
  await page.goto(`/s/${subAccountId}/learning/analytics?view=engagement`);
  const stats = page.getByTestId("engagement-analytics");
  await expect(stats).toContainText("Members who earned points");
  await expect(stats).toContainText("Upgrade funnel");
  // The moderation queue is empty, and its own address opens it.
  await page.goto(`/s/${subAccountId}/learning/engagement/moderation`);
  await expect(page).toHaveURL(/engagement\?tab=moderation/);
  await expect(page.getByText("Nothing waiting")).toBeVisible();
});
