import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

test("social planner: Bulk upload turns a CSV into one post per row, reporting rows it couldn't add", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "SocialCsv");
  await page.goto(`/s/${subAccountId}/social`);
  await page.getByRole("link", { name: "Bulk upload" }).click();
  await expect(page.getByRole("heading", { name: "Bulk upload posts" })).toBeVisible();

  // The sample file downloads.
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download a sample file" }).click();
  expect((await download).suggestedFilename()).toBe("social-posts-sample.csv");

  // A picture in the media library, named in the Image column.
  const [account] = await db`select agency_id from sub_accounts where id = ${subAccountId}`;
  await db`insert into media_assets (agency_id, sub_account_id, folder, name, path, mime) values (${account!.agency_id}, ${subAccountId}, 'social', 'christmas.jpg', ${`${subAccountId}/social/e2e-christmas.jpg`}, 'image/jpeg')`;
  const csv = ["Date,Time,Text,First comment,Image", '25/12/2026,10:00,"Merry Christmas, from all of us!",Book now,christmas.jpg', ",,Idea for later,,", "31/02/2027,9 am,Bad date,,", ",,Missing picture,,nope.jpg"].join("\n");
  await page.getByLabel("CSV file").setInputFiles({ name: "posts.csv", mimeType: "text/csv", buffer: Buffer.from(csv) });
  await expect(page.getByText("4 posts in posts.csv")).toBeVisible();
  await expect(page.getByRole("cell", { name: "Merry Christmas, from all of us!" })).toBeVisible();
  // No accounts connected: drafts only.
  await expect(page.getByText("No accounts are connected yet")).toBeVisible();
  await expect(page.getByLabel("Add them as")).toHaveValue("draft");
  await page.getByRole("button", { name: "Add 4 posts" }).click();

  const status = page.getByRole("status").filter({ hasText: "Added 2 posts." });
  await expect(status).toBeVisible();
  await expect(status.getByText("Row 4: \"31/02/2027\" isn't a date (use 2026-12-25 or 25/12/2026).")).toBeVisible();
  await expect(status.getByText('Row 5: No file named "nope.jpg" in the media library.')).toBeVisible();
  const posts = await db`select body, status, first_comment, scheduled_at, media from social_posts where sub_account_id = ${subAccountId} order by body`;
  expect(posts.map((p) => [p.body, p.status, p.first_comment])).toEqual([
    ["Idea for later", "draft", null],
    ["Merry Christmas, from all of us!", "draft", "Book now"],
  ]);
  expect(posts[1]!.media.map((m: { path: string }) => m.path)).toEqual([`${subAccountId}/social/e2e-christmas.jpg`]);
  // 10:00 India time.
  expect(new Date(posts[1]!.scheduled_at).toISOString()).toBe("2026-12-25T04:30:00.000Z");

  await page.getByRole("link", { name: "See them in the planner" }).click();
  await expect(page.getByText("Idea for later").first()).toBeVisible();
});
