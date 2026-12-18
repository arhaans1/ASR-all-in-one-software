import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique, openComposer } from "./helpers";

test("community: a live group with a team post and an event; a member posts, likes and comments; the team sees it and moderates", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Circle");
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Coaching Circle");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const communityId = /community\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  const main = page.getByRole("main");

  // Go live.
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();

  // A team post, and an event for tomorrow.
  await main.getByRole("link", { name: "Feed" }).click();
  await page.getByRole("textbox", { name: "Title" }).fill("Welcome!");
  await page.getByRole("textbox", { name: "Post" }).fill("Introduce yourself below.");
  await page.getByRole("button", { name: "Post as team" }).click();
  await expect(page.getByText("Introduce yourself below.")).toBeVisible();
  await expect(main.getByRole("link", { name: "0 comments" })).toBeVisible();

  await main.getByRole("link", { name: "Events" }).click();
  await page.getByLabel("Name").first().fill("Weekly live Q&A");
  const tomorrow = new Date(Date.now() + 86_400_000);
  await page.getByLabel("Starts").fill(`${tomorrow.toISOString().slice(0, 10)}T18:30`);
  await page.getByLabel("Meeting link or place").fill("https://meet.google.com/abc-defg-hij");
  await page.getByRole("group", { name: "Email members a reminder" }).getByLabel("An hour before").check();
  await page.getByRole("button", { name: "Add event" }).click();
  await expect(page.getByText("Weekly live Q&A").first()).toBeVisible();
  await expect(page.getByText("Reminder emails: an hour before")).toBeVisible();

  // A member, added by hand.
  const email = `${unique("member")}@gmail.com`;
  await main.getByRole("link", { name: "Members" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Neha Kapoor");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The member signs in, sees the team post and the event, posts, likes and comments.
  const member = await browser.newPage();
  await studentSignIn(member, subAccountId, email);
  await member.goto(`/learn/${subAccountId}/community/${communityId}`);
  await expect(member.getByText("Introduce yourself below.")).toBeVisible();
  await openComposer(member);
  await member.getByRole("textbox", { name: "Write a post" }).fill("Hi all, I'm Neha from Pune.");
  await member.getByRole("button", { name: "Post", exact: true }).click();
  await expect(member.getByText("Hi all, I'm Neha from Pune.")).toBeVisible();

  const teamPost = member.locator("article").filter({ hasText: "Introduce yourself below." });
  await teamPost.getByRole("button", { name: "Like" }).click();
  await expect(teamPost.getByRole("button", { name: "Unlike" })).toBeVisible();
  await teamPost.getByRole("link", { name: "0 comments" }).click();
  await member.getByRole("textbox", { name: "Write a comment" }).fill("Thanks for having me!");
  await member.getByRole("button", { name: "Comment" }).click();
  await expect(member.getByText("Thanks for having me!")).toBeVisible();
  await expect(member.getByRole("heading", { name: "1 comment" })).toBeVisible();

  await member.goto(`/learn/${subAccountId}/calendar`);
  await expect(member.getByText("Weekly live Q&A").first()).toBeVisible();

  // The team sees it all: the member's post, and 1 like and 1 comment on their own.
  await page.goto(`/s/${subAccountId}/community/${communityId}?tab=feed`);
  await expect(page.getByText("Hi all, I'm Neha from Pune.")).toBeVisible();
  await main.getByRole("link", { name: "1 comment" }).click();
  await expect(page.getByText("Thanks for having me!")).toBeVisible();
  // …and how many members follow the post (docs/COMMUNITY.md "Following posts").
  // Reactions show by kind (one heart here).
  await expect(page.getByLabel("1 reaction: 1 Like")).toBeVisible();
  await expect(page.getByText(/· \d+ members? following$/)).toBeVisible();

  // Moderation: the member's post is removed and disappears for members.
  await page.goto(`/s/${subAccountId}/community/${communityId}?tab=feed`);
  const theirs = main.locator("[data-post]").filter({ hasText: "Hi all, I'm Neha from Pune." });
  page.once("dialog", (d) => void d.accept());
  await theirs.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Hi all, I'm Neha from Pune.")).toHaveCount(0);
  await member.goto(`/learn/${subAccountId}/community/${communityId}`);
  await expect(member.getByText("Hi all, I'm Neha from Pune.")).toHaveCount(0);
  await expect(member.getByText("Introduce yourself below.")).toBeVisible();

  const [likes] = await db`select like_count from community_posts where community_id = ${communityId} and title = 'Welcome!'`;
  expect(likes).toMatchObject({ like_count: 1 });
});
