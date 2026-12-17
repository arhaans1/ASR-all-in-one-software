import { expect, test } from "@playwright/test";
import { newWorkspace, unique, openMemberPortal } from "./helpers";

// Team in the portal, Phase 1c (docs/COURSES.md "Team in the portal" and "Preview as member"): the team opens draft
// courses in their own portal with a Draft badge (students never see them), and "View as" previews the portal as a
// member found by search, or as a new member who has nothing.
test("draft courses show to the team with a Draft badge; View as a member or a new member", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Drafts");
  const email = `${unique("asha")}@gmail.com`;

  // A live course with a student, and a draft with a lesson.
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Live basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Asha Nair");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Coming soon");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const draftId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  await page.getByRole("dialog").getByLabel("Title").fill("Sneak peek");
  await page.getByRole("dialog").getByRole("button", { name: "Save lesson" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  // The team's own portal: the draft is there, marked Draft, and opens.
  await page.goto(`/s/${subAccountId}/learning`);
  const portal = await openMemberPortal(page);
  await portal.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await portal.goto(`/learn/${subAccountId}/learning`);
  const draftCard = portal.getByRole("link", { name: /Coming soon/ });
  await expect(draftCard.getByTestId("draft-badge")).toBeVisible();
  await expect(portal.getByRole("link", { name: /Live basics/ }).getByTestId("draft-badge")).toHaveCount(0);
  await draftCard.click();
  await portal.waitForURL(new RegExp(`/c/${draftId}`));
  await expect(portal.getByRole("navigation", { name: "Course outline" }).getByTestId("draft-badge")).toBeVisible();
  await expect(portal.getByText("Sneak peek").first()).toBeVisible();
  await portal.close();

  // View as a member found by search: the live course only, never the draft.
  await page.goto(`/s/${subAccountId}/learning`);
  await page.getByTestId("view-as").click();
  const dialog = page.getByRole("dialog", { name: "View as" });
  await dialog.getByLabel("Search members").fill("asha");
  await dialog.getByRole("button", { name: "View as Asha Nair" }).click();
  await page.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(page.getByRole("status").getByText("Preview as member.")).toBeVisible();
  await page.goto(`/learn/${subAccountId}/learning`);
  await expect(page.locator("#portal-main").getByRole("link", { name: /Live basics/ })).toBeVisible();
  await expect(page.locator("#portal-main").getByRole("link", { name: /Coming soon/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Exit preview" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/learning$`));

  // View as a new member who has nothing: the live course is locked, the draft isn't there, nothing was created.
  await page.getByTestId("view-as").click();
  await page.getByRole("dialog", { name: "View as" }).getByRole("button", { name: "Preview as a new member who has nothing" }).click();
  await page.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(page.getByRole("status").getByText("Preview as a new member.")).toBeVisible();
  await page.goto(`/learn/${subAccountId}/learning`);
  await expect(page.locator("#portal-main").getByRole("link", { name: /Live basics/ }).getByLabel("Locked")).toBeVisible();
  await expect(page.locator("#portal-main").getByRole("link", { name: /Coming soon/ })).toHaveCount(0);
  await page.getByRole("button", { name: "Exit preview" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/learning$`));
});
