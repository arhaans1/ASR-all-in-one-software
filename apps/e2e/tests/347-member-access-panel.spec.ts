import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// Members & access with many courses and groups (docs/COURSES.md "Members table"): every row keeps one height, and the
// Courses and Groups buttons open a panel with all of them, their progress and a search box.
test("members table: compact courses and groups, and the panel with all of them", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Collector");
  const [account] = await db<{ agency_id: string; portal_id: string }[]>`
    select agency_id, app.portal_or_first(id) as portal_id from sub_accounts where id = ${subAccountId}`;
  const { agency_id: agencyId, portal_id: portalId } = account!;
  const [meera, arjun] = await db<{ id: string }[]>`
    insert into contacts (agency_id, sub_account_id, first_name, last_name, email) values
      (${agencyId}, ${subAccountId}, 'Meera', 'Iyer', 'meera@example.com'), (${agencyId}, ${subAccountId}, 'Arjun', 'Rao', 'arjun@example.com') returning id`;
  // Meera has 42 courses (the third from a bundle, the first half done) and 83 groups (the main community, one per course and 40 circles); Arjun has one course.
  await db`with c as (insert into courses (agency_id, sub_account_id, portal_id, title, status)
      select ${agencyId}, ${subAccountId}, ${portalId}, 'Workshop ' || lpad(n::text, 2, '0') || ' with a long name that would wrap', 'published' from generate_series(1, 42) n returning id, title)
    insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id, source)
      select ${agencyId}, ${subAccountId}, c.id, ${meera!.id}, case when c.title like 'Workshop 03%' then 'bundle' else 'manual' end from c`;
  const [first] = await db<{ course_id: string; enrollment_id: string }[]>`
    select c.id as course_id, e.id as enrollment_id from courses c join course_enrollments e on e.course_id = c.id where c.sub_account_id = ${subAccountId} and c.title like 'Workshop 01%'`;
  await db`with m as (insert into course_modules (agency_id, sub_account_id, course_id, title) values (${agencyId}, ${subAccountId}, ${first!.course_id}, 'Start') returning id),
      l as (insert into course_lessons (agency_id, sub_account_id, course_id, module_id, title)
        select ${agencyId}, ${subAccountId}, ${first!.course_id}, m.id, 'Lesson ' || n from m, generate_series(1, 2) n returning id)
    insert into lesson_progress (agency_id, sub_account_id, enrollment_id, lesson_id) select ${agencyId}, ${subAccountId}, ${first!.enrollment_id}, id from l limit 1`;
  await db`insert into course_enrollments (agency_id, sub_account_id, course_id, contact_id) values (${agencyId}, ${subAccountId}, ${first!.course_id}, ${arjun!.id})`;
  await db`with g as (insert into communities (agency_id, sub_account_id, portal_id, kind, name, status)
      select ${agencyId}, ${subAccountId}, ${portalId}, 'group', 'Circle ' || lpad(n::text, 2, '0'), 'published' from generate_series(1, 40) n returning id)
    insert into community_members (agency_id, sub_account_id, community_id, contact_id, status) select ${agencyId}, ${subAccountId}, id, ${meera!.id}, 'active' from g`;

  await page.goto(`/s/${subAccountId}/learning/members?role=member&sort=name&dir=desc`);
  const table = page.getByTestId("portal-members");
  const row = table.locator('tr[data-member="meera@example.com"]');
  const other = table.locator('tr[data-member="arjun@example.com"]');
  const courses = row.locator('td[data-label="Courses"]').getByRole("button");
  await expect(courses).toContainText("Workshop 01");
  await expect(courses).toContainText("+41 more");
  await expect(row.locator('td[data-label="Groups"]').getByRole("button")).toContainText("+82 more");
  await expect(other.locator('td[data-label="Courses"]').getByRole("button")).not.toContainText("more");
  // The same height as someone with one course, and the other names aren't in the table.
  const [tall, short] = [await row.boundingBox(), await other.boundingBox()];
  expect(tall!.height).toBe(short!.height);
  expect(tall!.height).toBeLessThan(64);
  expect(await table.innerHTML()).not.toContain("Workshop 02");

  // Nothing runs off the table's edge on a desktop, a laptop, an iPad or a phone, with long names and a moderator too.
  await db`update contacts set first_name = 'Venkataraghavan', last_name = 'Subramaniam Krishnamurthy' where id = ${meera!.id}`;
  await db`insert into community_roles (agency_id, sub_account_id, community_id, contact_id, role)
    select agency_id, sub_account_id, id, ${meera!.id}, 'moderator' from communities where sub_account_id = ${subAccountId} and name like 'Circle 0%'`;
  await db`update communities set name = 'The workshop makers main community' where sub_account_id = ${subAccountId} and kind = 'general'`;
  await page.reload();
  await expect(row).toContainText("Moderator");
  const overflow = () => table.locator(".scroll-cue").evaluate((el) => el.scrollWidth - el.clientWidth);
  for (const width of [1920, 1536, 1440, 1366, 1280, 820, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await overflow(), `${width}px wide`).toBeLessThanOrEqual(0);
    if (width >= 1280) await expect(row.getByRole("button", { name: /^Remove member/ })).toBeInViewport({ ratio: 1 });
  }
  await page.setViewportSize({ width: 1366, height: 844 });

  await courses.click();
  const panel = page.getByTestId("member-access");
  await expect(panel.getByRole("heading", { name: "Venkataraghavan Subramaniam Krishnamurthy" })).toBeVisible();
  await expect(panel).toContainText("meera@example.com");
  const list = panel.getByTestId("member-access-courses").getByRole("listitem");
  await expect(list).toHaveCount(42);
  await expect(list.first()).toContainText("50%");
  await expect(list.first()).toContainText("1 of 2 lessons");
  await expect(list.first().getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
  await expect(list.nth(2)).toContainText("Bundle");
  // The first course starts below the search box, not under it.
  const [box, top] = [await panel.getByRole("searchbox").boundingBox(), await list.first().boundingBox()];
  expect(top!.y).toBeGreaterThanOrEqual(box!.y + box!.height);
  await panel.getByRole("searchbox").fill("workshop 17");
  await expect(list).toHaveCount(1);
  await panel.getByRole("searchbox").fill("circle 0");
  await expect(panel).toContainText("No courses match");
  await panel.getByRole("button", { name: /^Groups/ }).click();
  await expect(panel.getByTestId("member-access-groups").getByRole("listitem")).toHaveCount(9);
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(courses).toBeFocused();

  // The Groups button opens on groups; someone with only a few gets no search box.
  await row.locator('td[data-label="Groups"]').getByRole("button").click();
  await expect(panel.getByTestId("member-access-groups")).toContainText("Circle 40");
  await panel.getByRole("button", { name: "Close" }).click();
  await other.locator('td[data-label="Courses"]').getByRole("button").click();
  await expect(list).toHaveCount(1);
  await expect(panel.getByRole("searchbox")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // On a phone the card stays short and the panel fits the screen.
  await page.setViewportSize({ width: 390, height: 844 });
  expect((await row.boundingBox())!.height).toBeLessThan(260);
  await courses.click();
  await expect(list).toHaveCount(42);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(Math.round((await panel.boundingBox())!.width)).toBeLessThanOrEqual(390);
});
