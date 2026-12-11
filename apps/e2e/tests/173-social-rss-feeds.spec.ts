import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// docs/SOCIAL.md "RSS feeds": the page, a refused address, a feed's items and posts, Check now, Turn off, Remove.
test("social planner: RSS feeds list their items and posts; private addresses are refused", async ({ page }) => {
  const { agencyId, subAccountId } = await newWorkspace(page, "RssFeeds");
  const [acct] = await db`insert into social_accounts (agency_id, sub_account_id, platform, external_id, page_id, name, encrypted_token)
    values (${agencyId}, ${subAccountId}, 'facebook', '5551', '5551', 'Smile Dental', 'sealed') returning id`;

  await page.goto(`/s/${subAccountId}/social`);
  await page.getByRole("link", { name: "RSS feeds" }).click();
  await page.waitForURL(/social\/feeds/);
  await expect(page.getByText("No feeds yet")).toBeVisible();

  // The address is read when the feed is added: a private one is refused.
  await page.getByLabel("Feed address").fill("https://localhost/feed");
  await page.getByLabel("New items").selectOption("schedule");
  await page.getByLabel("When").selectOption("daily");
  await expect(page.getByLabel("Time")).toHaveValue("10:00");
  await expect(page.getByRole("checkbox", { name: "Smile Dental (Facebook)" })).toBeChecked();
  await page.getByRole("button", { name: "Add feed" }).click();
  await expect(page.getByText("Couldn't read that feed: That address isn't public.")).toBeVisible();

  // A feed the jobs tick has read twice: one item remembered, one post made.
  const [feed] = await db`insert into social_feeds (agency_id, sub_account_id, name, url, account_ids, action)
    values (${agencyId}, ${subAccountId}, 'Clinic blog', 'https://blog.example.com/feed', ${[acct!.id]}::uuid[], 'draft') returning id`;
  await db`select app.social_feed_record(${feed!.id}::uuid, ${db.json([{ guid: "a", title: "Old post", link: "https://blog.example.com/a" }])}::jsonb, null)`;
  await db`select app.social_feed_record(${feed!.id}::uuid, ${db.json([{ guid: "b", title: "Whitening myths", link: "https://blog.example.com/b" }, { guid: "a", title: "Old post" }])}::jsonb, null)`;
  await page.reload();
  const card = page.locator(`[data-feed="${feed!.id}"]`);
  await expect(card.getByRole("heading", { name: /Clinic blog/ })).toBeVisible();
  await expect(card.getByText("Save as drafts · Smile Dental (Facebook)")).toBeVisible();
  await expect(card.getByText(/1 post made/)).toBeVisible();
  await expect(card.getByRole("listitem").filter({ hasText: "Old post" }).getByText("Already there")).toBeVisible();
  const made = card.getByRole("listitem").filter({ hasText: "Whitening myths" });
  await expect(made.getByText("Post made")).toBeVisible();
  await made.getByRole("link", { name: "Open post" }).click();
  await expect(page.getByText("https://blog.example.com/b").first()).toBeVisible();
  await page.goBack();

  // Change the text; Check now; Turn off; Remove.
  await card.getByText("Change").click();
  await card.getByLabel("Post text").fill("New on the blog: {{title}} {{link}}");
  await card.getByRole("button", { name: "Save feed" }).click();
  await expect(page.getByText("Feed saved.")).toBeVisible();
  const [saved] = await db`select template from social_feeds where id = ${feed!.id}`;
  expect(saved!.template).toBe("New on the blog: {{title}} {{link}}");
  await card.getByRole("button", { name: "Check now" }).click();
  await expect(page.getByText("It will be read within a minute.")).toBeVisible();
  await card.getByRole("button", { name: "Turn off" }).click();
  await expect(card.getByText("Off", { exact: true })).toBeVisible();
  await card.getByRole("button", { name: "Remove feed" }).click();
  await page.getByRole("dialog", { name: "Remove this feed?" }).getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("No feeds yet")).toBeVisible();
  const [post] = await db`select count(*)::int as n from social_posts where sub_account_id = ${subAccountId}`;
  expect(post!.n).toBe(1);
});
