import { expect, test } from "@playwright/test";
import { db, newWorkspace, unique } from "./helpers";

// Member detail (docs/COURSES.md "Member detail"): one person's course lesson by lesson with watch numbers, the team's
// "Mark complete", "Reset" and "Reset course" (each leaves a contact note), and the contact page's Learning link.
test("member detail: lessons, watch numbers, mark complete, reset lesson and course", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Detail");

  await page.goto(`/s/${subAccountId}/learning/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Hand building");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/learning\/courses\/[0-9a-f-]{36}/);
  const courseId = page.url().split("?")[0]!.split("/").pop()!;
  await db`update courses set status = 'published' where id = ${courseId}`;
  for (const [title, video] of [["Pinching", "https://youtu.be/dQw4w9WgXcQ"], ["Coiling", null]] as const) {
    await db`insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title, video_url, position)
      select m.agency_id, m.sub_account_id, m.course_id, m.id, ${title}, ${video}, ${title === "Pinching" ? 0 : 1} from course_modules m where m.course_id = ${courseId} limit 1`;
  }
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(`${unique("lata")}@gmail.com`);
  await page.getByLabel("Name").fill("Lata Shah");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText("Lata Shah")).toBeVisible();

  const [row] = await db<{ enrollment_id: string; lesson_id: string; agency_id: string; contact_id: string }[]>`
    select e.id as enrollment_id, l.id as lesson_id, e.agency_id, e.contact_id from course_enrollments e
    join course_lessons l on l.course_id = e.course_id and l.title = 'Pinching' where e.course_id = ${courseId}`;
  await db`insert into lesson_watch_stats (agency_id, sub_account_id, enrollment_id, lesson_id, seconds_watched, max_position, last_position, duration_seconds, coverage, percent_watched)
    values (${row!.agency_id}, ${subAccountId}, ${row!.enrollment_id}, ${row!.lesson_id}, 180, 240, 240, 600, ${"1".repeat(40) + "0".repeat(60)}, 40)`;

  await page.goto(`/s/${subAccountId}/learning/members`);
  await page.getByTestId("portal-members").getByRole("link", { name: "Lata Shah" }).click();
  await page.waitForURL(/learning\/members\/[0-9a-f-]{36}$/);
  const detail = page.getByTestId("member-detail");
  const pinching = detail.locator('[data-lesson="Pinching"]');
  await expect(pinching.locator('[data-col="watched"]')).toHaveText("40% · 3m");
  await expect(pinching.locator('[data-col="done"]')).toHaveText("Not done");
  await expect(detail.locator('[data-lesson="Coiling"] [data-col="watched"]')).toHaveText("No video");

  await pinching.getByRole("button", { name: "Mark Pinching complete" }).click();
  await expect(pinching.locator('[data-col="done"]')).toHaveText(/^Done /);
  await expect(detail.locator('[data-member-course="Hand building"]')).toContainText("1 of 2 lessons");

  page.once("dialog", (d) => d.accept());
  await pinching.getByRole("button", { name: "Reset Pinching" }).click();
  await expect(pinching.locator('[data-col="watched"]')).toHaveText("Not watched");
  await expect(pinching.locator('[data-col="done"]')).toHaveText("Not done");

  await detail.locator('[data-lesson="Coiling"]').getByRole("button", { name: "Mark Coiling complete" }).click();
  await expect(detail.locator('[data-member-course="Hand building"]')).toContainText("1 of 2 lessons");
  page.once("dialog", (d) => d.accept());
  await detail.getByRole("button", { name: "Reset course" }).click();
  await expect(detail.locator('[data-member-course="Hand building"]')).toContainText("0 of 2 lessons");

  const notes = await db<{ body: string }[]>`select body from contact_notes where contact_id = ${row!.contact_id} order by created_at`;
  expect(notes.map((n) => n.body)).toEqual([
    'Lesson "Pinching" in Hand building marked complete by the team.',
    'Lesson "Pinching" in Hand building reset by the team: its completion, watch time and video position were cleared.',
    'Lesson "Coiling" in Hand building marked complete by the team.',
    "Hand building reset by the team: 1 completed lesson, watch time and video positions cleared. Quiz results and certificates are kept.",
  ]);

  // The contact page links here.
  await page.goto(`/s/${subAccountId}/contacts/${row!.contact_id}`);
  await page.getByTestId("contact-learning").click();
  await page.waitForURL(new RegExp(`learning/members/${row!.contact_id}$`));
  await expect(page.getByTestId("member-detail")).toContainText("Lata Shah");
});
