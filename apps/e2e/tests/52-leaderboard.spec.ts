import { expect, test, type Page } from "@playwright/test";
import { newWorkspace, studentSignIn, unique, openComposer } from "./helpers";

test("leaderboard: points for posts, comments and likes from others (not your own); ranks; deleting a post takes its points back", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Ranks");
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Ranks Circle");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const communityId = /community\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();

  const members = [
    { name: "Neha Kapoor", email: `${unique("neha")}@gmail.com` },
    { name: "Arjun Mehta", email: `${unique("arjun")}@gmail.com` },
  ];
  await main.getByRole("link", { name: "Members" }).click();
  for (const m of members) {
    await page.getByLabel("Email").fill(m.email);
    await page.getByLabel("Name").fill(m.name);
    await page.getByRole("button", { name: "Add member" }).click();
    await expect(page.getByText(m.email)).toBeVisible();
  }

  const neha = await browser.newPage();
  const arjun = await (await browser.newContext()).newPage();
  await studentSignIn(neha, subAccountId, members[0]!.email);
  await studentSignIn(arjun, subAccountId, members[1]!.email);
  const board = (p: Page) => p.locator("ol").filter({ hasText: "(you)" }).first();

  // Nobody has points yet: an invite, not an empty board.
  await neha.goto(`/learn/${subAccountId}/leaderboard`);
  await expect(neha.getByText("Be the first on the board")).toBeVisible();
  // The default level names show with the number (docs/COMMUNITY.md "Engagement").
  await expect(neha.getByText("Level 1 · Newcomer", { exact: true })).toBeVisible();
  await expect(neha.getByText("0 points", { exact: true })).toBeVisible();
  await expect(neha.getByText("5 points to level 2")).toBeVisible();

  // Neha posts (2, and 5 for her first post) and likes her own post (nothing). Arjun likes it (Neha +1) and comments (Arjun
  // +1, and his first comment earns no intro: that's only for posts).
  await neha.goto(`/learn/${subAccountId}/community/${communityId}`);
  await openComposer(neha);
  await neha.getByRole("textbox", { name: "Write a post" }).fill("My first week: three clients signed!");
  await neha.getByRole("button", { name: "Post", exact: true }).click();
  const post = (p: Page) => p.locator("article").filter({ hasText: "My first week: three clients signed!" });
  await expect(post(neha)).toBeVisible();
  await post(neha).getByRole("button", { name: "Like" }).click();
  await expect(post(neha).getByRole("button", { name: "Unlike" })).toBeVisible();

  await arjun.goto(`/learn/${subAccountId}/community/${communityId}`);
  await post(arjun).getByRole("button", { name: "Like" }).click();
  await expect(post(arjun).getByRole("button", { name: "Unlike" })).toBeVisible();
  await post(arjun).getByRole("link", { name: "0 comments" }).click();
  await arjun.getByRole("textbox", { name: "Write a comment" }).fill("Congratulations!");
  await arjun.getByRole("button", { name: "Comment" }).click();
  await expect(arjun.getByRole("heading", { name: "1 comment" })).toBeVisible();

  // Neha: 8 points (level 2), first; Arjun: 1 point, second.
  await neha.goto(`/learn/${subAccountId}/leaderboard?p=7d`);
  await expect(neha.getByText("8 points · #1 this week")).toBeVisible();
  await expect(neha.getByText("12 points to level 3")).toBeVisible();
  const rows = board(neha).getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(rows.nth(0)).toContainText("Neha K");
  await expect(rows.nth(0)).toContainText("(you)");
  await expect(rows.nth(0)).toContainText("+8");
  await expect(rows.nth(1)).toContainText("Arjun M");
  await expect(rows.nth(1)).toContainText("+1");
  await arjun.goto(`/learn/${subAccountId}/leaderboard?p=all`);
  await expect(arjun.getByText("1 point · #2 of all time")).toBeVisible();
  await expect(arjun.getByRole("link", { name: "All time" })).toHaveAttribute("aria-current", "page");

  // Neha deletes her post: its points (and the like's) go; Arjun's comment went with it too. The 5 for her first post stay.
  await neha.goto(`/learn/${subAccountId}/community/${communityId}`);
  await post(neha).getByRole("link", { name: "1 comment" }).click();
  neha.once("dialog", (d) => {
    expect(d.message()).toBe("Delete your post? Its comments go with it.");
    void d.dismiss();
  });
  await neha.getByRole("button", { name: "Delete my post" }).click();
  await neha.reload();
  await expect(neha.getByText("My first week: three clients signed!")).toBeVisible();
  neha.once("dialog", (d) => void d.accept());
  await neha.getByRole("button", { name: "Delete my post" }).click();
  await neha.waitForURL(new RegExp(`/community/${communityId}$`));
  await expect(post(neha)).toHaveCount(0);
  await neha.goto(`/learn/${subAccountId}/leaderboard`);
  await expect(neha.getByText("5 points · #1 this month")).toBeVisible();
  // Arjun has none left: still listed, without a rank.
  await expect(board(neha).getByRole("listitem")).toHaveCount(2);
  await expect(board(neha).getByRole("listitem").nth(1)).toContainText("Not ranked yet");

  // Every level with its rule and who's on it; the period changes the ranking only.
  const levels = neha.locator("[data-levels-grid]");
  await expect(levels.locator('[data-level="2"]')).toHaveAttribute("data-level-state", "current");
  await expect(levels.locator('[data-level="1"]')).toHaveAttribute("data-level-state", "finished");
  await expect(levels.locator('[data-level="3"]')).toContainText("Reach 20 points");
  await expect(levels.locator('[data-level="9"]')).toContainText("Be the first to get here");
  // Search by name keeps their own rank in sight.
  await neha.getByPlaceholder("Search by name").fill("Arjun");
  await expect(neha.locator("[data-board-row]")).toHaveCount(1);
  await expect(neha.locator("[data-my-row]")).toContainText("You");
});
