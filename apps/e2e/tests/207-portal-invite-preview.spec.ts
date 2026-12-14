import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, sentTo, unique } from "./helpers";

test("portal: a new student gets an invite email that signs them in; the team previews the portal as them, read only", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Invite");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Sleep Better");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Night routine");
  await sheet.getByLabel("Lesson notes").fill("Lights off by ten.");
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
  const main = page.getByRole("main");

  // While the course is a draft, adding a student sends nothing and says why.
  const email = `${unique("invitee")}@gmail.com`;
  await main.getByRole("link", { name: "Students" }).click();
  await expect(page.getByText(/This course is a draft/)).toBeVisible();
  const before = (await sentTo("ses")).length;
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Ritu Sen");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(/no email was sent: "Sleep Better" is a draft/)).toBeVisible();
  await expect(page.getByText(email)).toBeVisible();

  // Published: "Send sign-in link" emails the student a link that signs them in.
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  await main.getByRole("link", { name: "Students" }).click();
  await page.getByRole("button", { name: "Send sign-in link to Ritu Sen" }).click();
  await expect(page.getByText("Sign-in link sent.")).toBeVisible();
  const link = await eventually(async () => {
    for (const r of (await sentTo("ses")).slice(before)) {
      const m = JSON.stringify(r.body).replace(/\\\//g, "/");
      const found = new RegExp(`https?:[^"\\s]*?/learn/${subAccountId}/access/[A-Za-z0-9._~-]+`).exec(m);
      if (found && m.includes(email)) return found[0];
    }
    return null;
  }, "the sign-in email");
  const student = await browser.newPage();
  await student.goto(link);
  await student.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  await expect(student.getByRole("heading", { name: "Night routine" })).toBeVisible();

  // A second student, invited on add: the welcome email names the course.
  const second = `${unique("invitee")}@gmail.com`;
  const mark = (await sentTo("ses")).length;
  await page.getByLabel("Email").fill(second);
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText("Added. They got an email with a link that signs them in to the portal.")).toBeVisible();
  await eventually(async () => (await sentTo("ses")).slice(mark).some((r) => JSON.stringify(r.body).includes("You now have access to Sleep Better") && JSON.stringify(r.body).includes(second)), "the invite email");

  // Preview as Ritu: the course as she sees it, with the preview bar; nothing is recorded.
  const seen = async () => (await db<{ s: string | null }[]>`select e.last_seen_at::text s from course_enrollments e join contacts c on c.id = e.contact_id where c.email = ${email}`)[0]!.s;
  const lastSeen = await seen();
  await page.getByRole("button", { name: "Preview the portal as Ritu Sen" }).click();
  await page.waitForURL(new RegExp(`/learn/${subAccountId}/c/${courseId}`));
  await expect(page.getByRole("heading", { name: "Night routine" })).toBeVisible();
  await expect(page.getByText("Preview as member.")).toBeVisible();
  expect(await seen()).toBe(lastSeen);
  // Marking the lesson done in a preview does nothing.
  await page.getByRole("button", { name: "Mark as complete" }).click();
  await page.goto(`/learn/${subAccountId}/c/${courseId}`);
  await expect(page.getByText("0/1 done")).toBeVisible();
  const [done] = await db<{ n: number }[]>`select count(*)::int n from lesson_progress lp join course_enrollments e on e.id = lp.enrollment_id join contacts c on c.id = e.contact_id where c.email = ${email}`;
  expect(done!.n).toBe(0);
  await page.getByRole("button", { name: "Exit preview" }).click();
  await page.waitForURL(new RegExp(`/s/${subAccountId}/learning/courses/${courseId}\\?tab=students`));
  // After the preview the portal is the team member's own again: their app login signs them in as themselves.
  await page.goto(`/learn/${subAccountId}`);
  await page.waitForURL(new RegExp(`/learn/${subAccountId}/?$`));
  await expect(page.getByRole("button", { name: "Account menu" })).toBeVisible();
  await expect(page.getByText("Preview as member.")).toHaveCount(0);
});
