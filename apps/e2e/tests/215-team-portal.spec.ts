import { expect, test } from "@playwright/test";
import { newWorkspace, openMemberPortal } from "./helpers";

// Team in the portal (docs/COURSES.md): "Open member portal" signs the team member in to the account's member portal as
// themselves, in the same tab (signed in ahead when the pointer rests on it); their Team contact isn't counted as a student.
test("Open member portal: the team member is signed in as themselves and isn't counted as a student", async ({ page, context }) => {
  const { subAccountId, email } = await newWorkspace(page, "TeamPortal");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Team course");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);

  // The pointer rests on it: the sign-in runs ahead; the click opens the portal in this tab, no new one.
  const portal = await context.newPage();
  await portal.goto(`/s/${subAccountId}/community`);
  const tabs = context.pages().length;
  const ahead = portal.waitForResponse((r) => r.url().endsWith(`/s/${subAccountId}/open-portal`) && r.request().method() === "POST");
  await portal.getByTestId("open-member-portal").hover();
  expect(await (await ahead).json()).toEqual({ home: `/learn/${subAccountId}` });
  await portal.getByTestId("open-member-portal").click();
  await portal.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  expect(context.pages()).toHaveLength(tabs);
  // The sign-in ahead only answers the app's own pages (not a form or script on another site).
  expect((await portal.request.post(`/s/${subAccountId}/open-portal`)).status()).toBe(403);
  await expect(portal.getByRole("button", { name: "Account menu" })).toBeVisible();
  await expect(portal.getByRole("button", { name: "Email me a sign-in link" })).toHaveCount(0);

  // Their portal profile is a contact tagged Team, but not a student.
  await page.goto(`/s/${subAccountId}/courses`);
  await expect(page.getByText("0 students")).toBeVisible();
  await page.goto(`/s/${subAccountId}/contacts`);
  await expect(page.getByRole("link", { name: /TeamPortal Owner/ }).first()).toBeVisible();

  // Opening it again from Courses uses the same session and contact.
  await page.goto(`/s/${subAccountId}/courses`);
  const again = await openMemberPortal(page);
  await again.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(again.getByRole("button", { name: "Account menu" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/contacts`);
  await expect(page.getByRole("link", { name: /TeamPortal Owner/ })).toHaveCount(1);

  // The same login: going to the portal's address signs them straight in; after signing out of the portal it asks
  // first, with their app login as one button.
  await again.close();
  await portal.goto(`/learn/${subAccountId}`);
  await portal.getByRole("button", { name: "Account menu" }).click();
  await portal.getByRole("menuitem", { name: "Sign out" }).click();
  await portal.waitForURL(/signedout=1/);
  // Signing out sticks: a portal link opened afterwards (here a page inside the portal) doesn't sign them back in.
  await portal.goto(`/learn/${subAccountId}/leaderboard`);
  await portal.waitForURL(new RegExp(`/learn/${subAccountId}/?(\\?(?!signedout).*)?$`));
  await expect(portal.getByRole("button", { name: "Account menu" })).toHaveCount(0);
  const cont = portal.getByTestId("team-portal-continue");
  await expect(cont).toContainText(new RegExp(email.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"));
  await cont.click();
  await portal.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(portal.getByRole("button", { name: "Account menu" })).toBeVisible();
  await page.goto(`/learn/${subAccountId}`);
  await page.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();

  // The team earns no points: My points says so, with no check-in, level progress or rank to chase.
  await page.goto(`/learn/${subAccountId}/leaderboard`);
  await expect(page.locator("[data-team-points]")).toContainText("Team accounts don't earn points");
  await expect(page.locator("[data-my-rank]")).toContainText("Team accounts don't earn points");
  await expect(page.getByRole("button", { name: "Check in for today" })).toHaveCount(0);
  await expect(page.getByRole("progressbar", { name: "Progress to the next level" })).toHaveCount(0);
});
