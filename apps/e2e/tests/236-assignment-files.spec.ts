import { expect, test } from "@playwright/test";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

const PDF = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF");

test("assignment files: the lesson takes files, the student picks them in the portal, and a written answer still works", async ({
  page,
  browser,
}) => {
  const { subAccountId } = await newWorkspace(page, "AssignFiles");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page
    .getByRole("dialog")
    .getByLabel("Course name")
    .fill("Business Plan Lab");
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Create course" })
    .click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // A lesson whose assignment takes files.
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Your one-page plan");
  await sheet.getByRole("button", { name: "Add assignment" }).click();
  await sheet
    .getByLabel("What should students do?")
    .fill("Upload your one-page plan.");
  await sheet.getByLabel(/Students can attach files/).check();
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();

  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(
    page.locator("span").getByText("Published", { exact: true }),
  ).toBeVisible();
  const email = `${unique("ravi")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Ravi Kumar");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The student sees "Attach files", picks a file (listed, and removable) and can still hand in a written answer.
  // The e2e app has no Storage server key, so a hand-in with a file is refused with a plain message; the upload
  // round trip itself is covered by packages/core/test/assignment-files.test.ts.
  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  const card = student.getByTestId("assignment-card");
  await expect(card.getByText("Upload your one-page plan.")).toBeVisible();
  await expect(
    card.getByText(
      /Up to 3 files: PDF, Word, Excel, PowerPoint or photos, 10 MB each/,
    ),
  ).toBeVisible();
  const picker = card.locator('input[type="file"]');
  await picker.setInputFiles({
    name: "My plan.pdf",
    mimeType: "application/pdf",
    buffer: PDF,
  });
  await expect(
    card.getByRole("list", { name: "Attached files" }).getByText("My plan.pdf"),
  ).toBeVisible();
  await expect(card.getByRole("button", { name: "Hand in" })).toBeEnabled();
  await card.getByRole("button", { name: "Hand in" }).click();
  await expect(card.getByRole("alert")).toContainText(
    "File uploads aren't set up yet",
  );
  expect(
    await db`select 1 from assignment_submissions s join course_enrollments e on e.id = s.enrollment_id where e.course_id = ${courseId}`,
  ).toHaveLength(0);

  // Too big is caught before anything is sent.
  await picker.setInputFiles({
    name: "Huge.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.concat([PDF, Buffer.alloc(10 * 1024 * 1024)]),
  });
  await expect(card.getByRole("alert")).toContainText(
    '"Huge.pdf" is over 10 MB',
  );

  await card.getByRole("button", { name: "Remove My plan.pdf" }).click();
  await expect(card.getByRole("list", { name: "Attached files" })).toHaveCount(
    0,
  );
  await card.getByLabel("Your answer").fill("Plan is in my notebook.");
  await card.getByRole("button", { name: "Hand in" }).click();
  await expect(
    card.getByText("Waiting for the team to review it."),
  ).toBeVisible();

  // The team sees the answer; the lesson editor keeps the setting.
  await page.goto(`/s/${subAccountId}/courses/${courseId}?tab=assignments`);
  await expect(page.getByText("Plan is in my notebook.")).toBeVisible();
  const [row] =
    await db`select l.assignment from course_lessons l where l.course_id = ${courseId}`;
  expect(row!.assignment).toMatchObject({
    prompt: "Upload your one-page plan.",
    files: true,
  });
});
