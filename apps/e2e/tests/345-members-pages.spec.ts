import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Members & access for a big portal (docs/COURSES.md "Courses & Community area"): 100 people a page, filters and sorting over
// everyone; and a tab that fails to load keeps the area's tabs and has a Retry button (learning/error.tsx).
test("members table: pages, filters over everyone, and Retry when a tab fails", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Crowd");
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Big course");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`with s as (select id, agency_id from sub_accounts where id = ${subAccountId}),
      c as (insert into contacts (agency_id, sub_account_id, first_name, last_name, email)
        select s.agency_id, s.id, 'Person', lpad(n::text, 3, '0'), 'person' || n || '@example.com' from s, generate_series(1, 230) n returning id, agency_id, sub_account_id)
    insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) select agency_id, sub_account_id, ${courseId}, id from c`;

  await page.goto(`/s/${subAccountId}/learning/members?role=member&sort=name&dir=asc`);
  const table = page.getByTestId("portal-members");
  const people = table.locator("tr[data-member]");
  const pages = page.getByTestId("members-pages");
  await expect(people).toHaveCount(100);
  await expect(people.first()).toContainText("Person 001");
  await expect(table).toContainText(/230 of \d+ people · showing 1–100/);
  await expect(pages).toContainText("Page 1 of 3");
  await page.getByLabel("Select everyone shown").check();
  await expect(page.getByTestId("bulk-bar")).toContainText("100 selected");
  await pages.getByRole("link", { name: "Next" }).click();
  await page.waitForURL(/page=2/);
  await expect(people.first()).toContainText("Person 101");
  // Ticks are for the page on screen; the filters and the sort come along.
  await expect(page.getByTestId("bulk-bar")).toHaveCount(0);
  expect(page.url()).toMatch(/role=member/);
  await pages.getByRole("link", { name: "Next" }).click();
  await page.waitForURL(/page=3/);
  await expect(people).toHaveCount(30);
  await expect(table).toContainText("showing 201–230");
  // Sorting starts from the first page again; a page past the end opens the last one.
  await table.locator('[data-sort="name"]').click();
  await page.waitForURL(/dir=desc/);
  expect(page.url()).not.toMatch(/page=/);
  await expect(people.first()).toContainText("Person 230");
  await page.goto(`/s/${subAccountId}/learning/members?role=member&page=99`);
  await page.waitForURL(/page=3/);
  // A search looks at everyone, not the page shown.
  await page.getByLabel("Search").fill("Person 217");
  await page.getByRole("button", { name: "Filter" }).click();
  await expect(people).toHaveCount(1);
  await expect(pages).toHaveCount(0);

  // A time zone nobody has makes the tab fail: the area's tabs stay, and Retry loads it once it works again.
  await db`update sub_accounts set timezone = 'Nowhere/Nope' where id = ${subAccountId}`;
  await page.goto(`/s/${subAccountId}/learning/members`);
  const failed = page.getByTestId("learning-error");
  await expect(failed).toContainText("This page didn't load");
  await expect(page.getByRole("navigation", { name: "Courses & Community" }).getByRole("link", { name: "Members & access" })).toBeVisible();
  await db`update sub_accounts set timezone = 'Asia/Kolkata' where id = ${subAccountId}`;
  await failed.getByRole("button", { name: "Retry" }).click();
  await expect(people).toHaveCount(100);
  await expect(failed).toHaveCount(0);
});
