import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

test("community polls: the team posts a poll; a member votes, changes and takes back the vote; the team sees the counts and closes it", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Polls");
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Live Calls");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const communityId = /community\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();

  // A post with a poll; one answer only is refused.
  await main.getByRole("link", { name: "Feed" }).click();
  await page.getByRole("textbox", { name: "Post" }).fill("Which time suits you for the live call?");
  await page.getByText("Add a poll").click();
  await page.getByLabel("Poll answers").fill("Morning");
  await page.getByRole("button", { name: "Post as team" }).click();
  await expect(page.getByText("A poll needs at least 2 answers, one per line.")).toBeVisible();
  await page.getByLabel("Poll answers").fill("Morning\nEvening\nWeekend");
  await page.getByRole("button", { name: "Post as team" }).click();
  const results = page.getByRole("group", { name: "Poll results" });
  await expect(results).toBeVisible();
  await expect(results.getByText("0 votes", { exact: true })).toBeVisible();

  const email = `${unique("voter")}@gmail.com`;
  await main.getByRole("link", { name: "Members" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Name").fill("Neha Kapoor");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The member votes, changes the vote, then takes it back and votes again.
  const member = await browser.newPage();
  await studentSignIn(member, subAccountId, email);
  await member.goto(`/learn/${subAccountId}/groups/${communityId}`);
  const poll = member.getByRole("group", { name: "Poll" });
  await expect(poll.getByText("0 votes")).toBeVisible();
  await poll.getByRole("button", { name: "Vote Evening" }).click();
  await expect(poll.getByLabel("Your vote")).toBeVisible();
  await expect(poll.getByText("1 vote", { exact: true })).toBeVisible();
  await expect(poll.getByText("100%")).toBeVisible();
  await poll.getByRole("button", { name: "Vote Morning" }).click();
  await expect(poll.getByRole("button", { name: "Vote Evening" })).toBeVisible();
  const [vote] = await db`select choice from community_poll_votes where sub_account_id = ${subAccountId}`;
  expect(vote).toMatchObject({ choice: 0 });
  await poll.getByRole("button", { name: "Take back my vote" }).click();
  await expect(poll.getByText("0 votes")).toBeVisible();
  await poll.getByRole("button", { name: "Vote Weekend" }).click();
  await expect(poll.getByText("1 vote", { exact: true })).toBeVisible();

  // The team sees it and closes the poll; the member can't vote any more.
  await page.goto(`/s/${subAccountId}/community/${communityId}`);
  await expect(results.getByText("1 vote · 100%")).toBeVisible();
  await page.getByRole("button", { name: "Close poll" }).click();
  await expect(page.getByText("Poll closed.")).toBeVisible();
  await expect(results.getByText("1 vote · Closed")).toBeVisible();
  await member.reload();
  await expect(poll.getByText(/Poll closed/)).toBeVisible();
  await expect(poll.getByRole("button", { name: /^Vote / })).toHaveCount(0);
  await expect(poll.getByRole("button", { name: "Take back my vote" })).toHaveCount(0);
});
