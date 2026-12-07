import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// A post is written in Markdown, previewed, published, read on the public blog (list, category, post, RSS), edited
// live, taken offline and deleted. Scheduled posts stay off the blog.
test("Blog: write, preview, publish, read publicly with RSS, unpublish and delete a post", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Blog");

  await page.goto(`/s/${subAccountId}/pages`);
  await page.getByRole("link", { name: "Blog" }).click();
  await expect(page.getByRole("heading", { name: "Blog", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "New post" }).first().click();
  await page.getByRole("dialog").getByLabel("Title").fill("Five ways to grow your list");
  await page.getByRole("dialog").getByRole("button", { name: "Create post" }).click();
  await expect(page).toHaveURL(/\/pages\/blog\/[0-9a-f-]{36}$/);
  await expect(page.getByLabel("Web address")).toHaveValue("five-ways-to-grow-your-list");

  await page.getByRole("textbox", { name: /^Summary/ }).fill("Simple ideas that work.");
  await page.getByLabel("Post", { exact: true }).fill("## First idea\n\nOffer a **free** guide.\n\n<script>window.hacked = 1</script>");
  await page.getByLabel("Categories").fill("Email, Growth");
  await page.getByRole("tab", { name: "Preview" }).click();
  await expect(page.getByRole("heading", { name: "First idea" })).toBeVisible();
  await page.getByRole("tab", { name: "Write" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.getByText("Post published.")).toBeVisible();
  await expect(page.getByText(/^Live since/)).toBeVisible();

  // A scheduled post doesn't show yet.
  await db`insert into blog_posts (agency_id, sub_account_id, title, slug, body, status, published_at)
    select agency_id, id, 'Coming soon', 'coming-soon', 'Later', 'published', now() + interval '1 day' from sub_accounts where id = ${subAccountId}`;

  // The public blog (signed out).
  const visitor = await page.context().browser()!.newPage();
  await visitor.goto(`/b/${subAccountId}`);
  await expect(visitor.getByRole("heading", { name: "Blog", level: 1 })).toBeVisible();
  await expect(visitor.getByRole("heading", { name: "Five ways to grow your list" })).toBeVisible();
  await expect(visitor.getByText("Coming soon")).toHaveCount(0);
  await visitor.getByRole("navigation", { name: "Categories" }).getByRole("link", { name: "Growth", exact: true }).click();
  await expect(visitor).toHaveURL(/category=Growth/);
  await visitor.getByRole("link", { name: /Five ways to grow your list/ }).click();
  await expect(visitor.getByRole("heading", { name: "First idea" })).toBeVisible();
  await expect(visitor.locator(".blog-body strong")).toHaveText("free");
  expect(await visitor.evaluate(() => (window as unknown as { hacked?: number }).hacked)).toBeUndefined();
  await expect(visitor).toHaveTitle(/^Five ways to grow your list · /);
  const rss = await visitor.request.get(`/b/${subAccountId}/rss.xml`);
  expect(rss.headers()["content-type"]).toContain("application/rss+xml");
  expect(await rss.text()).toContain(`/b/${subAccountId}/five-ways-to-grow-your-list</link>`);
  expect((await visitor.request.get(`/b/${subAccountId}/coming-soon`)).status()).toBe(404);

  // Edit live, then take it offline: the blog answers "not found" again.
  await page.getByLabel("Title", { exact: true }).fill("Six ways to grow your list");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();
  await visitor.reload();
  await expect(visitor.getByRole("heading", { name: "Six ways to grow your list", level: 1 })).toBeVisible();
  await page.getByRole("button", { name: "Unpublish" }).click();
  await expect(page.getByText("Post is a draft again.")).toBeVisible();
  expect((await visitor.request.get(`/b/${subAccountId}/five-ways-to-grow-your-list`)).status()).toBe(404);

  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "Delete post" }).click();
  await expect(page).toHaveURL(new RegExp(`/s/${subAccountId}/pages/blog$`));
  await expect(page.getByRole("link", { name: "Six ways to grow your list" })).toHaveCount(0);
  await visitor.close();
});
