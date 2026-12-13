import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// One search in the portal's header (docs/COURSES.md "Portal search"): a member finds a lesson of their course and a
// course they don't have yet, and opens the lesson from the results.
test("portal search: lessons and courses from the header's search", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "PortalSearch");

  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Wheel throwing");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  const [c] = await db<{ agency_id: string }[]>`update courses set status = 'published' where id = ${courseId} returning agency_id`;
  const [m] = await db<{ id: string }[]>`insert into course_modules (agency_id, sub_account_id, course_id, title, position) values (${c!.agency_id}, ${subAccountId}, ${courseId}, 'Basics', 0) returning id`;
  const [l] = await db<{ id: string }[]>`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title, position) values (${c!.agency_id}, ${subAccountId}, ${courseId}, ${m!.id}, 'Centring the clay', 0) returning id`;
  await db`insert into courses (agency_id, sub_account_id, title, status) values (${c!.agency_id}, ${subAccountId}, 'Glazing clay', 'published')`;
  const email = `${unique("asha")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Asha Rao");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  const member = await (await browser.newContext()).newPage();
  await studentSignIn(member, subAccountId, email);
  await member.getByRole("link", { name: "Search", exact: true }).click();
  await member.getByLabel("Search the community").fill("clay");
  await member.getByLabel("Search the community").press("Enter");
  await expect(member.getByTestId("search-lessons")).toContainText("Centring the clay");
  await expect(member.getByTestId("search-courses")).toContainText("Glazing clay");
  await expect(member.getByTestId("search-courses")).toContainText("Not in your courses yet");
  await member.getByTestId("search-lessons").getByRole("link", { name: /Centring the clay/ }).click();
  await member.waitForURL((u) => u.pathname.endsWith(`/c/${courseId}`) && u.searchParams.get("l") === l!.id);

  await member.goto(`/learn/${subAccountId}/search?q=nothing-like-this`);
  await expect(member.getByTestId("search-empty")).toBeVisible();
});
