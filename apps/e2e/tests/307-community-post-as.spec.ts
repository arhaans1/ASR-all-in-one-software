import { expect, test } from "@playwright/test";
import { db, inviteTeammate, newWorkspace } from "./helpers";

// "Post as" and "Change author" (docs/COMMUNITY.md "Post as and changing authors", 1496): the owner posts and comments
// as a teammate, changes a post's author, previews and runs Transfer posts, and gets the new-owner prompt. Every
// change is in the activity log; the teammate (not an owner or admin) never sees the pickers.
test("Community: post as a teammate, change author, transfer posts with a preview, new-owner prompt", async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { subAccountId } = await newWorkspace(page, "PostAs");
  const teammateEmail = await inviteTeammate(page, browser, subAccountId, "Sam Writer");
  const [sam] = await db<{ id: string }[]>`select id from profiles where email = ${teammateEmail}`;

  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Cohort PA");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const communityId = /community\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const base = `/s/${subAccountId}/learning/community/${communityId}`;

  // Post as Sam.
  await page.goto(base);
  await page.getByRole("textbox", { name: "Post", exact: true }).fill("Hello from Sam");
  await page.getByRole("combobox", { name: "Post as" }).selectOption(sam!.id);
  await page.getByRole("button", { name: "Post as team" }).click();
  await expect(page.getByText("Posted.", { exact: true })).toBeVisible();
  const card = page.locator("[data-post]").filter({ hasText: "Hello from Sam" });
  await expect(card).toContainText("Sam Writer");
  const [post] = await db<{ id: string; author_user_id: string }[]>`select id, author_user_id from community_posts where community_id = ${communityId} and body = 'Hello from Sam'`;
  expect(post!.author_user_id).toBe(sam!.id);

  // A comment as Sam on its page, then the post's author back to the owner.
  await page.goto(`${base}/p/${post!.id}`);
  await page.getByRole("textbox", { name: "Comment" }).fill("Sam's comment");
  await page.locator("form").filter({ has: page.getByRole("textbox", { name: "Comment" }) }).getByRole("combobox", { name: "Post as" }).selectOption(sam!.id);
  await page.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(page.getByText("Sam's comment")).toBeVisible();
  await expect(page.locator("[data-post-author]")).toHaveText("Sam Writer");
  const changer = page.locator("[data-change-author]").first();
  await changer.locator("summary").click();
  await changer.getByRole("combobox", { name: "New author" }).selectOption({ label: "PostAs Owner (you)" });
  await changer.getByRole("button", { name: "Change author" }).click();
  await expect(page.getByText("Author changed.")).toBeVisible();
  await expect(page.locator("[data-post-author]")).toHaveText("PostAs Owner");
  const [after] = await db<{ author_user_id: string; created_at: Date }[]>`select author_user_id, created_at from community_posts where id = ${post!.id}`;
  expect(after!.author_user_id).not.toBe(sam!.id);

  // Sam becomes an owner: the prompt offers to move the team's posts to them; Transfer posts previews, then moves.
  await db`update memberships set role_id = (select id from roles where key = 'sub_owner' and agency_id is null), created_at = now() where user_id = ${sam!.id} and sub_account_id = ${subAccountId}`;
  await page.goto(base);
  const prompt = page.getByTestId("new-owner-prompt");
  await expect(prompt).toContainText("Move posts written by your team to Sam Writer?");
  await prompt.getByRole("link", { name: "Transfer posts" }).click();
  await page.waitForURL(/tab=settings/);
  const transfer = page.getByTestId("transfer-posts");
  await expect(transfer.getByLabel("To", { exact: true })).toHaveValue(sam!.id);
  await transfer.getByLabel("From", { exact: true }).selectOption({ label: "PostAs Owner (1)" });
  await transfer.getByRole("button", { name: "Preview" }).click();
  await expect(page.getByTestId("transfer-preview")).toHaveText("This moves 1 post, 0 comments and replies and 0 scheduled posts from PostAs Owner to Sam Writer.");
  page.once("dialog", (d) => void d.accept());
  await transfer.getByRole("button", { name: "Transfer posts" }).click();
  await expect(page.getByText("Moved 1 post, 0 comments and replies and 0 scheduled posts to Sam Writer.")).toBeVisible();
  const [moved] = await db<{ author_user_id: string }[]>`select author_user_id from community_posts where id = ${post!.id}`;
  expect(moved!.author_user_id).toBe(sam!.id);

  // The activity log has each change.
  const log = await db<{ label: string }[]>`select metadata->>'label' as label from audit_log where sub_account_id = ${subAccountId} and metadata ? 'to_user_id' order by created_at`;
  expect(log.map((l) => l.label)).toEqual(["Author: Sam Writer → PostAs Owner", "PostAs Owner → Sam Writer: 1 post, 0 comments and replies, 0 scheduled posts (whole account)"]);
});
