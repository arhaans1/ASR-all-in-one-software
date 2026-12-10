import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, tick, unique } from "./helpers";

// "YYYY-MM-DDTHH:MM" on a time zone's clock, some minutes from now.
const inZone = (minutes: number, timeZone: string) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(Date.now() + minutes * 60_000)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
};

test("scheduled community posts: the team posts later; members see it only when it goes live; Post now and Move", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Scheduled");
  const [row] = await db<{ timezone: string | null }[]>`select timezone from sub_accounts where id = ${subAccountId}`;
  const tz = row?.timezone || "Asia/Kolkata";
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Cohort 1");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const communityId = /community\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();
  const email = `${unique("sched")}@gmail.com`;
  await main.getByRole("link", { name: "Members" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Name").fill("Neha Kapoor");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // Two posts for later; a time in the past is refused.
  await main.getByRole("link", { name: "Feed" }).click();
  const schedule = async (body: string, minutes: number) => {
    await page.getByRole("textbox", { name: "Post", exact: true }).fill(body);
    if (!(await page.getByLabel("Post on").isVisible())) await page.getByText("Post later").click();
    await page.getByLabel("Post on").fill(inZone(minutes, tz));
    await page.getByRole("button", { name: "Post as team" }).click();
  };
  await schedule("Too late", -10);
  await expect(page.getByText("Pick a time in the future.")).toBeVisible();
  await schedule("Week 2 starts Monday", 120);
  await expect(page.getByText("Scheduled. It goes live at that time.")).toBeVisible();
  const list = page.locator("[data-scheduled-post]");
  // Wait for the first one to be listed (and the form to reset) before writing the second.
  await expect(list).toHaveCount(1);
  await expect(page.getByRole("textbox", { name: "Post", exact: true })).toHaveValue("");
  await schedule("Bonus replay is up", 180);
  await expect(list).toHaveCount(2);
  await expect(list.first()).toContainText("Week 2 starts Monday");
  await expect(page.getByText("No posts yet.")).toBeVisible();

  // The member sees neither.
  const member = await browser.newPage();
  await studentSignIn(member, subAccountId, email);
  await member.goto(`/learn/${subAccountId}/groups/${communityId}`);
  await expect(member.getByRole("heading", { name: "Cohort 1" }).first()).toBeVisible();
  await expect(member.getByText("Week 2 starts Monday")).toHaveCount(0);

  // Move the bonus one earlier than the other, then post it now.
  const bonus = list.filter({ hasText: "Bonus replay is up" });
  await bonus.getByLabel("New time").fill(inZone(60, tz));
  await bonus.getByRole("button", { name: "Move" }).click();
  await expect(page.getByText("Moved.")).toBeVisible();
  await expect(list.first()).toContainText("Bonus replay is up");
  await list.first().getByRole("button", { name: "Post now" }).click();
  await expect(page.getByText("Posted.", { exact: true })).toBeVisible();
  await expect(list).toHaveCount(1);
  await member.reload();
  await expect(member.getByText("Bonus replay is up")).toBeVisible();
  await expect(member.getByText("Week 2 starts Monday")).toHaveCount(0);

  // When its time comes, the jobs tick posts the other one.
  await db`update community_scheduled_posts set publish_at = now() - interval '1 minute' where sub_account_id = ${subAccountId}`;
  const result = await tick();
  expect(result?.communityPosts?.posted).toBeGreaterThanOrEqual(1);
  await member.reload();
  await expect(member.getByText("Week 2 starts Monday")).toBeVisible();
  await page.reload();
  await expect(list).toHaveCount(0);
  await expect(main.getByText("Week 2 starts Monday")).toBeVisible();
});
