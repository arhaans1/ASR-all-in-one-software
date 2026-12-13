import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

// Team in the portal (docs/COURSES.md): "Open member portal" signs the team member in to the account's member portal as
// themselves, in a new tab; their Team contact isn't counted as a student.
test("Open member portal: the team member is signed in as themselves and isn't counted as a student", async ({ page, context }) => {
  const { subAccountId } = await newWorkspace(page, "TeamPortal");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Team course");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);

  await page.goto(`/s/${subAccountId}/community`);
  const [portal] = await Promise.all([context.waitForEvent("page"), page.getByTestId("open-member-portal").click()]);
  await portal.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(portal.getByRole("button", { name: "Sign out" })).toBeVisible();
  await expect(portal.getByRole("button", { name: "Email me a sign-in link" })).toHaveCount(0);

  // Their portal profile is a contact tagged Team, but not a student.
  await page.goto(`/s/${subAccountId}/courses`);
  await expect(page.getByText("0 students")).toBeVisible();
  await page.goto(`/s/${subAccountId}/contacts`);
  await expect(page.getByRole("link", { name: /TeamPortal Owner/ }).first()).toBeVisible();

  // Opening it again from Courses uses the same session and contact.
  const [again] = await Promise.all([context.waitForEvent("page"), page.goto(`/s/${subAccountId}/courses`).then(() => page.getByTestId("open-member-portal").click())]);
  await again.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(again.getByRole("button", { name: "Sign out" })).toBeVisible();
  await page.goto(`/s/${subAccountId}/contacts`);
  await expect(page.getByRole("link", { name: /TeamPortal Owner/ })).toHaveCount(1);
});
