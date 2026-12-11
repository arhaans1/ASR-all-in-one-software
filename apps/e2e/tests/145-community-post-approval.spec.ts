import { expect, test } from "@playwright/test";
import { newWorkspace, studentSignIn, unique, openComposer } from "./helpers";

test("post approval: a member's post waits until the team approves it; declined and deleted ones go away", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Approve");
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Checked cohort");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const groupUrl = page.url().split("?")[0]!;
  const groupId = groupUrl.split("/").pop()!;
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();
  // Turn on approval for this group.
  await page.getByLabel(/Check members' posts before they go up/).check();
  await page.locator("form").filter({ has: page.getByLabel(/Check members' posts before they go up/) }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Members' new posts now wait for approval.")).toBeVisible();
  const email = `${unique("approve")}@gmail.com`;
  await main.getByRole("link", { name: "Members" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Name").fill("Neha Kapoor");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The member posts: it waits, and only they see it.
  const m = await browser.newPage();
  await studentSignIn(m, subAccountId, email);
  await m.goto(`/learn/${subAccountId}/groups/${groupId}`);
  await expect(m.getByText("The team checks new posts here before everyone sees them.")).toBeVisible();
  await openComposer(m);
  await m.getByRole("textbox", { name: "Write a post" }).fill("My first week went really well!");
  await m.getByRole("button", { name: "Post", exact: true }).click();
  await expect(m.getByText(/Sent\. The team checks posts here first/)).toBeVisible();
  const waiting = m.locator("[data-pending-post]");
  await expect(waiting.filter({ hasText: "My first week went really well!" })).toBeVisible();
  await expect(m.locator("article:not([data-pending-post])").filter({ hasText: "My first week went really well!" })).toHaveCount(0);

  // The team approves it from the Feed: it goes up as the member's post.
  await page.goto(groupUrl);
  const queue = page.locator("[data-pending-post]");
  await expect(page.getByText("Waiting for approval (1)")).toBeVisible();
  await queue.filter({ hasText: "My first week went really well!" }).getByRole("button", { name: "Approve" }).click();
  await expect(page.getByText("Approved. It's in the feed now.")).toBeVisible();
  await expect(queue).toHaveCount(0);
  await expect(main.getByText("My first week went really well!")).toBeVisible();
  await m.reload();
  await expect(waiting).toHaveCount(0);
  await expect(m.locator("article").filter({ hasText: "My first week went really well!" })).toBeVisible();

  // A second post is declined: it's gone for both.
  await openComposer(m);
  await m.getByRole("textbox", { name: "Write a post" }).fill("Buy my course at a discount");
  await m.getByRole("button", { name: "Post", exact: true }).click();
  await expect(waiting.filter({ hasText: "Buy my course at a discount" })).toBeVisible();
  await page.reload();
  page.once("dialog", (d) => d.accept());
  await queue.filter({ hasText: "Buy my course at a discount" }).getByRole("button", { name: "Decline" }).click();
  await expect(page.getByText("Declined.")).toBeVisible();
  await expect(queue).toHaveCount(0);
  await m.reload();
  await expect(m.getByText("Buy my course at a discount")).toHaveCount(0);

  // The member deletes their own waiting post.
  await openComposer(m);
  await m.getByRole("textbox", { name: "Write a post" }).fill("Oops, wrong group");
  await m.getByRole("button", { name: "Post", exact: true }).click();
  await expect(waiting.filter({ hasText: "Oops, wrong group" })).toBeVisible();
  await waiting.filter({ hasText: "Oops, wrong group" }).getByRole("button", { name: "Delete" }).click();
  await expect(waiting).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Oops, wrong group")).toHaveCount(0);
});
