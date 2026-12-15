import { expect, test } from "@playwright/test";
import { newWorkspace, openComposer, studentSignIn, unique } from "./helpers";

// Links and videos in posts (docs/COMMUNITY.md "Links and videos in posts"): addresses in posts, comments and the
// team's view become links that open in a new tab, and a post's first YouTube link plays under it, with a preview
// card in the feed.
test("links in posts and comments are clickable, and a YouTube link plays under the post", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Links");
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Link circle");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const groupUrl = page.url().split("?")[0]!;
  const groupId = groupUrl.split("/").pop()!;
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();
  const email = `${unique("links")}@gmail.com`;
  await main.getByRole("link", { name: "Members" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Name").fill("Neha Kapoor");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The member posts a page link and a YouTube link.
  const n = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await studentSignIn(n, subAccountId, email);
  await n.goto(`/learn/${subAccountId}/groups/${groupId}`);
  await openComposer(n);
  await n.getByRole("textbox", { name: "Write a post" }).fill("My notes are at www.example.com/notes.\nAnd the replay: https://youtu.be/dQw4w9WgXcQ");
  await n.getByRole("button", { name: "Post", exact: true }).click();
  const card = n.locator("article").filter({ hasText: "My notes are at" });
  await expect(card).toBeVisible();
  // The feed card is one link to the post, so its text stays plain; the video shows as a preview.
  await expect(card.locator('[data-post-video-preview="YouTube"]')).toBeVisible();
  await expect(card.getByRole("link", { name: "www.example.com/notes", exact: true })).toHaveCount(0);
  await card.screenshot({ path: "test-results/portal-shots/post-links/feed-card-390.png" });

  await card.locator('[data-post-video-preview="YouTube"]').click();
  await n.waitForURL(/\/p\/[0-9a-f-]{36}/);
  const notes = n.getByRole("link", { name: "www.example.com/notes", exact: true });
  await expect(notes).toHaveAttribute("href", "https://www.example.com/notes");
  await expect(notes).toHaveAttribute("target", "_blank");
  await expect(notes).toHaveAttribute("rel", "noopener noreferrer nofollow ugc");
  await expect(n.getByRole("link", { name: "https://youtu.be/dQw4w9WgXcQ" })).toBeVisible();
  await expect(n.locator('[data-post-video="YouTube"]')).toBeVisible();

  // A comment's link is clickable too.
  await n.getByRole("textbox", { name: "Write a comment" }).fill("Slides: https://example.org/slides (page 3)");
  await n.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(n.getByRole("link", { name: "https://example.org/slides" })).toHaveAttribute("href", "https://example.org/slides");
  await n.screenshot({ path: "test-results/portal-shots/post-links/post-390.png", fullPage: true });

  // The team's feed shows the links too.
  await page.goto(groupUrl);
  await expect(main.getByRole("link", { name: "www.example.com/notes", exact: true })).toHaveAttribute("href", "https://www.example.com/notes");
  // The team's post page plays the video under the post too (live test: it showed only the link).
  await main.locator("[data-post]").filter({ hasText: "My notes are at" }).getByRole("link", { name: "1 comment" }).click();
  await page.waitForURL(/\/p\/[0-9a-f-]{36}/);
  await expect(main.locator('[data-post-video="YouTube"]')).toBeVisible();
  await expect(main.getByRole("link", { name: "https://youtu.be/dQw4w9WgXcQ", exact: true })).toBeVisible();
});
