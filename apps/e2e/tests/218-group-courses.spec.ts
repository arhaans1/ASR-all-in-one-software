import { expect, test, type Page } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

async function newGroup(page: Page, subAccountId: string, name: string) {
  await page.goto(`/s/${subAccountId}/learning/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill(name);
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const url = page.url().split("?")[0]!;
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();
  return url;
}

// Courses in a group (docs/COURSES.md "Courses in a group"): the group gives a course to its members, they see it in
// the portal, and changing it to a level unlock takes away what the group gave.
test("courses in a group: members get the course and see it on the group's page", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "GroupCourses");
  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Breathwork");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;

  const group = await newGroup(page, subAccountId, "Cohort A");
  const groupId = group.split("/").pop()!;
  const email = `${unique("gc")}@gmail.com`;
  await page.goto(`${group}?tab=members`);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Name").fill("Meera Iyer");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The group gives Breathwork to everyone in it.
  await page.goto(`${group}?tab=settings`);
  const card = page.getByTestId("group-courses");
  await expect(card.getByText("This group doesn't give any other course yet.")).toBeVisible();
  await card.getByLabel("Course to add").selectOption({ label: "Breathwork" });
  await card.getByLabel("How the group gives it").selectOption("included");
  await card.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page.getByText(/Everyone in the group has the course now/)).toBeVisible();
  const row = card.locator('[data-group-course="Breathwork"]');
  await expect(row.getByLabel("How the group gives Breathwork")).toHaveValue("included");
  const enrolled = await db<{ source: string; status: string }[]>`
    select e.source, e.status from course_enrollments e join contacts c on c.id = e.contact_id
    where e.course_id = ${courseId} and lower(c.email) = lower(${email})`;
  expect(enrolled).toEqual([{ source: "group", status: "active" }]);

  // The course settings list the group too.
  await page.goto(`/s/${subAccountId}/learning/courses/${courseId}?tab=settings`);
  await expect(page.getByTestId("course-groups").locator('[data-group-course="Cohort A"]').getByLabel("How the group gives Cohort A")).toHaveValue("included");

  // The member sees it on the group's page, open.
  const m = await browser.newPage();
  await studentSignIn(m, subAccountId, email);
  await m.goto(`/learn/${subAccountId}/groups/${groupId}`);
  const strip = m.getByTestId("group-courses-strip");
  await expect(strip.getByRole("link", { name: /Breathwork/ })).toContainText("Open");

  // Changed to a level unlock: the group's access goes, and the member sees the level.
  await page.goto(`${group}?tab=settings`);
  await row.getByLabel("How the group gives Breathwork").selectOption("level");
  await row.getByLabel("Level for Breathwork").fill("3");
  await row.getByRole("button", { name: "Save Breathwork" }).click();
  await expect(page.getByText(/can unlock it from that level/)).toBeVisible();
  await m.reload();
  await expect(strip.getByRole("link", { name: /Breathwork/ })).toContainText("Unlocks at level 3");

  // From the course's "Who gets this course": everyone in the group, 5 days after joining. Meera joined today, so it
  // opens for her in 5 days; the jobs tick gives it then.
  await page.goto(`/s/${subAccountId}/learning/courses/${courseId}?tab=settings`);
  const access = page.getByTestId("course-access");
  const cohort = access.locator('[data-group-course="Cohort A"]');
  await cohort.getByLabel("How the group gives Cohort A").selectOption("after_days");
  await cohort.getByLabel("Days after joining for Cohort A").fill("5");
  await cohort.getByRole("button", { name: "Save Cohort A" }).click();
  await expect(page.getByText(/that many days after joining the group/)).toBeVisible();
  await expect(access.getByTestId("course-access-summary")).toContainText("Cohort A: everyone in it, 5 days after joining");
  await m.reload();
  await expect(strip.getByRole("link", { name: /Breathwork/ })).toContainText(/Opens in [45] days/);
  // Joined 6 days ago: the tick gives it.
  await db`update community_members set joined_at = now() - interval '6 days' where community_id = ${groupId} and contact_id = (select id from contacts where lower(email) = lower(${email}))`;
  await db`select app.run_group_course_schedule()`;
  await m.reload();
  await expect(strip.getByRole("link", { name: /Breathwork/ })).toContainText("Open");

  // Make private: no group gives it any more, and Meera loses what only the group gave.
  page.once("dialog", (d) => void d.accept());
  await access.getByRole("button", { name: "Make private" }).click();
  await expect(page.getByText("The course is private")).toBeVisible();
  await expect(page.getByTestId("course-access-summary")).toContainText("Private: only people you add");
  const after = await db<{ status: string }[]>`
    select e.status from course_enrollments e join contacts c on c.id = e.contact_id
    where e.course_id = ${courseId} and lower(c.email) = lower(${email})`;
  expect(after).toEqual([{ status: "revoked" }]);
});
