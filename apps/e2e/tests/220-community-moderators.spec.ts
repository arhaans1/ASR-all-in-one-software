import { expect, test } from "@playwright/test";
import { newWorkspace, openComposer, studentSignIn, unique } from "./helpers";

// Roles and moderation (docs/COMMUNITY.md "Roles and moderation"): the team makes a member a moderator of a group,
// and they approve, pin and delete right in the member portal, without touching the team's own posts.
test("a moderator approves, pins and deletes in the portal", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Mods");
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Mod circle");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const groupUrl = page.url().split("?")[0]!;
  const groupId = groupUrl.split("/").pop()!;
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();
  await page.getByLabel(/Check members' posts before they go up/).check();
  await page.locator("form").filter({ has: page.getByLabel(/Check members' posts before they go up/) }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Members' new posts now wait for approval.")).toBeVisible();

  // Two members; one becomes the group's moderator.
  const modEmail = `${unique("mod")}@gmail.com`;
  const memberEmail = `${unique("member")}@gmail.com`;
  await main.getByRole("link", { name: "Members" }).click();
  for (const [email, name] of [[modEmail, "Asha Rao"], [memberEmail, "Neha Kapoor"]] as const) {
    await page.getByLabel("Email", { exact: true }).fill(email);
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Add member" }).click();
    await expect(page.getByText(email)).toBeVisible();
  }
  await page.getByRole("button", { name: "Make Asha Rao a moderator" }).click();
  await expect(page.getByText(/They're a moderator here now/)).toBeVisible();
  await expect(page.getByTestId("community-roles").getByText("Asha Rao")).toBeVisible();
  await expect(page.getByRole("button", { name: "Remove Asha Rao as moderator" }).first()).toBeVisible();

  // The team posts; the member posts (it waits).
  await main.getByRole("link", { name: "Feed" }).click();
  await page.getByRole("textbox", { name: "Post" }).fill("Welcome from the team");
  await page.getByRole("button", { name: "Post as team" }).click();
  await expect(main.getByText("Welcome from the team")).toBeVisible();

  const n = await browser.newPage();
  await studentSignIn(n, subAccountId, memberEmail);
  await n.goto(`/learn/${subAccountId}/groups/${groupId}`);
  await openComposer(n);
  await n.getByRole("textbox", { name: "Write a post" }).fill("Neha's first win");
  await n.getByRole("button", { name: "Post", exact: true }).click();
  await expect(n.getByText(/Sent\. The team checks posts here first/)).toBeVisible();
  await expect(n.getByRole("button", { name: "Moderate this post" })).toHaveCount(0);

  // The moderator approves it in the portal, pins it, then deletes it.
  const m = await browser.newPage();
  await studentSignIn(m, subAccountId, modEmail);
  await m.goto(`/learn/${subAccountId}/groups/${groupId}`);
  const queue = m.getByTestId("mod-queue");
  await expect(queue.getByText("Waiting for a moderator (1)")).toBeVisible();
  await queue.getByRole("button", { name: /Approve Neha/ }).click();
  await expect(m.getByText("Approved. It's in the feed now.")).toBeVisible();
  await expect(queue).toHaveCount(0);
  const post = m.locator("article").filter({ hasText: "Neha's first win" });
  await expect(post).toBeVisible();

  await post.getByRole("button", { name: "Moderate this post" }).click();
  await post.getByRole("button", { name: "Pin to the top" }).click();
  await expect(m.getByText("Pinned to the top.")).toBeVisible();
  await expect(m.locator("article").first()).toContainText("Pinned");
  await expect(m.locator("article").first()).toContainText("Neha's first win");

  // The team's post: a moderator can pin it but not delete it.
  const teamPost = m.locator("article").filter({ hasText: "Welcome from the team" });
  await expect(teamPost.getByText("Team", { exact: true })).toBeVisible();
  await teamPost.getByRole("button", { name: "Moderate this post" }).click();
  await expect(teamPost.getByRole("button", { name: "Pin to the top" })).toBeVisible();
  await expect(teamPost.getByRole("button", { name: "Delete post" })).toHaveCount(0);
  await teamPost.getByRole("button", { name: "Moderate this post" }).click();

  // Their own post goes straight up, with the Moderator badge.
  await openComposer(m);
  await m.getByRole("textbox", { name: "Write a post" }).fill("Mod check-in");
  await m.getByRole("button", { name: "Post", exact: true }).click();
  const own = m.locator("article").filter({ hasText: "Mod check-in" });
  await expect(own).toBeVisible();
  await expect(own.getByText("Moderator", { exact: true })).toBeVisible();

  // A member's comment on the team post can be removed.
  await n.goto(`/learn/${subAccountId}/groups/${groupId}`);
  await n.locator("article").filter({ hasText: "Welcome from the team" }).getByRole("link", { name: "0 comments" }).click();
  await n.getByRole("textbox", { name: "Write a comment" }).fill("Thanks so much");
  await n.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(n.getByText("Thanks so much")).toBeVisible();
  await m.goto(n.url());
  m.once("dialog", (d) => d.accept());
  await m.locator("li").filter({ hasText: "Thanks so much" }).getByRole("button", { name: "Remove" }).click();
  await expect(m.getByText("Comment deleted.")).toBeVisible();
  await expect(m.getByText("Thanks so much")).toHaveCount(0);

  // Deleting the member's post.
  await m.goto(`/learn/${subAccountId}/groups/${groupId}`);
  await post.getByRole("button", { name: "Moderate this post" }).click();
  m.once("dialog", (d) => d.accept());
  await post.getByRole("button", { name: "Delete post" }).click();
  await expect(m.getByText("Post deleted.")).toBeVisible();
  await expect(m.locator("article").filter({ hasText: "Neha's first win" })).toHaveCount(0);

  // The team takes the role away: no more moderation.
  await page.goto(`${groupUrl}?tab=members`);
  await page.getByRole("button", { name: "Remove Asha Rao as moderator" }).first().click();
  await expect(page.getByText(/not a moderator here any more/)).toBeVisible();
  await m.reload();
  await expect(m.getByRole("button", { name: "Moderate this post" })).toHaveCount(0);
});

test("Members & access: bulk Make moderator and the Moderators filter", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "BulkMods");
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Inner circle");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  await page.goto(`/s/${subAccountId}/learning/members`);
  await page.getByRole("button", { name: "Add people" }).first().click();
  const dialog = page.getByRole("dialog");
  const a = `${unique("ravi")}@gmail.com`;
  await dialog.getByLabel("Email addresses").fill(`Ravi Kumar, ${a}`);
  await dialog.getByLabel("Add to the group").selectOption({ label: "Inner circle (draft)" });
  await dialog.getByLabel(/Email each of them a sign-in link/).uncheck();
  await dialog.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(/Added 1 person/)).toBeVisible();
  const row = page.locator(`[data-member="${a}"]`);
  await expect(row).toBeVisible();
  await row.getByRole("checkbox").check();
  await page.getByLabel("Bulk action").selectOption("moderator");
  await page.getByLabel("Where they moderate").selectOption({ label: "Inner circle (draft)" });
  await page.getByTestId("bulk-bar").getByRole("button", { name: "Apply" }).click();
  await expect(page.getByText(/1 person can moderate there now/)).toBeVisible();
  await expect(row.getByText("Moderator")).toBeVisible();
  await page.getByLabel("Role").selectOption("moderator");
  await page.getByRole("button", { name: "Filter", exact: true }).click();
  await expect(page.locator("[data-member]")).toHaveCount(1);
  await expect(row).toBeVisible();
});
