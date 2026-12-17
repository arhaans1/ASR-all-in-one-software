import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, studentSignIn, unique } from "./helpers";

// Onboarding (docs/COURSES.md "Onboarding"): a new member sees the welcome pop-up and the guidelines on first sign-in
// and the first-week checklist; once they're done, none of it comes back. New guidelines are asked for again.
test("onboarding: welcome, guidelines and checklist on first sign-in, and not after they're done", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Onboarding");

  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Wheel throwing");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  const email = `${unique("asha")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Asha Rao");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The team turns onboarding on in the main community's settings.
  await page.goto(`/s/${subAccountId}/learning/community`);
  const [main] = await db<{ id: string }[]>`select id from communities where sub_account_id = ${subAccountId} and kind = 'general'`;
  await page.goto(`/s/${subAccountId}/learning/community/${main!.id}?tab=settings`);
  const card = page.getByTestId("onboarding-settings");
  await card.getByLabel(/Show a welcome pop-up once/).check();
  await card.getByLabel(/Pop-up title/).fill("Hello {first_name}!");
  await card.getByLabel(/Pop-up text/).fill("Start with lesson one.");
  await card.getByLabel(/Community guidelines/).fill("Be kind.");
  await card.getByLabel(/Show a first-week checklist/).check();
  await card.getByRole("button", { name: "Save onboarding" }).click();
  await eventually(async () => (await db`select 1 from portal_settings where sub_account_id = ${subAccountId} and checklist and welcome_popup and guidelines = 'Be kind.'`).length > 0, "onboarding saved");

  // First sign-in: the welcome, then the guidelines, then the checklist.
  const member = await (await browser.newContext()).newPage();
  await studentSignIn(member, subAccountId, email);
  const welcome = member.getByTestId("onboarding-welcome");
  await expect(welcome.getByRole("heading", { name: "Hello Asha!" })).toBeVisible();
  await expect(welcome).toContainText("Start with lesson one.");
  await welcome.getByRole("button", { name: "Next" }).click();
  const rules = member.getByTestId("onboarding-guidelines");
  await expect(rules.getByTestId("guidelines-text")).toHaveText("Be kind.");
  await expect(rules.getByRole("button", { name: "Accept and continue" })).toBeDisabled();
  await rules.getByLabel(/I've read the guidelines/).check();
  await rules.getByRole("button", { name: "Accept and continue" }).click();
  await expect(rules).toHaveCount(0);
  const checklist = member.getByTestId("onboarding-checklist");
  await expect(checklist).toContainText("1 of 4 done");
  await expect(checklist.locator('[data-checklist="guidelines"]')).toHaveAttribute("data-done", "true");

  // Next visit: no pop-ups, the checklist stays until it's hidden.
  await member.reload();
  await expect(member.getByTestId("onboarding-checklist")).toBeVisible();
  await expect(member.getByTestId("onboarding-welcome")).toHaveCount(0);
  await expect(member.getByTestId("onboarding-guidelines")).toHaveCount(0);
  await checklist.getByRole("button", { name: "Hide" }).click();
  await expect(member.getByTestId("onboarding-checklist")).toHaveCount(0);
  await member.reload();
  await expect(member.getByRole("link", { name: "Courses", exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(member.getByTestId("onboarding-checklist")).toHaveCount(0);

  // New guidelines: accepted again.
  await page.reload();
  await page.getByTestId("onboarding-settings").getByLabel(/Community guidelines/).fill("Be kind. No selling.");
  await page.getByTestId("onboarding-settings").getByRole("button", { name: "Save onboarding" }).click();
  await expect(page.getByText(/members accept them again/)).toBeVisible();
  await member.reload();
  await expect(member.getByTestId("onboarding-guidelines").getByRole("heading", { name: "Our community guidelines have changed" })).toBeVisible();
});
