import { expect, test } from "@playwright/test";
import { db, eventually, newWorkspace, studentSignIn, unique } from "./helpers";

test("courses: build a course with a required quiz, give a student access; they finish it and get a certificate", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Course");
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Calm Mind in 7 Days");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // Content: a module with two lessons, the second with a required quiz.
  // A new course starts with "Module 1".
  await expect(page.getByRole("textbox", { name: "Module name" })).toHaveValue("Module 1");
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Welcome");
  await sheet.getByLabel("Video link").fill("https://youtu.be/dQw4w9WgXcQ");
  await sheet.getByLabel("Lesson notes").fill("Start here.");
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(page.getByText("Lesson saved.")).toBeVisible();
  await expect(sheet).toBeHidden();

  await page.getByRole("button", { name: "Add lesson" }).first().click();
  await sheet.getByLabel("Title").fill("Box breathing");
  await sheet.getByRole("button", { name: "Add a quiz" }).click();
  await sheet.getByLabel("Students must pass to complete the lesson").check();
  await sheet.getByLabel("Question 1").fill("How long is each side of the box?");
  await sheet.getByLabel("Answer 1", { exact: true }).fill("4 seconds");
  await sheet.getByLabel("Answer 2", { exact: true }).fill("20 seconds");
  await sheet.getByLabel("Answer 1 is right").check();
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("button", { name: "Box breathing", exact: true })).toBeVisible();
  await expect(page.getByText("1 module · 2 lessons")).toBeVisible();

  // Settings: publish with a certificate.
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByLabel(/Give students a certificate/).check();
  await page.getByLabel("Signed by").fill("Dr. Meera, Founder");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();

  // Students: give access by email.
  const email = `${unique("student")}@gmail.com`;
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Kavya Iyer");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The student signs in and finds the course.
  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  await expect(student.getByText("Calm Mind in 7 Days").first()).toBeVisible();
  await expect(student.getByText("0/2 done")).toBeVisible();
  await student.getByRole("button", { name: "Mark as complete" }).click();
  // Completing a lesson moves on to the next one.
  await expect(student.getByText("1/2 done")).toBeVisible();
  await expect(student.getByRole("heading", { name: "Box breathing" })).toBeVisible();

  // Lesson 2: the quiz must be passed; a wrong answer doesn't complete it.
  await expect(student.getByText("Pass the quiz to complete this lesson.")).toBeVisible();
  await student.getByLabel("20 seconds").check();
  await student.getByRole("button", { name: "Check my answers" }).click();
  await expect(student.getByText(/You got 0%\. You need 70% to pass\./)).toBeVisible();
  await student.getByRole("button", { name: /Try again/ }).click();
  await student.getByLabel("4 seconds").check();
  await student.getByRole("button", { name: "Check my answers" }).click();
  await expect(student.getByText(/You passed with 100%!/)).toBeVisible();

  // Both lessons done → certificate, which anyone can check by its link.
  await student.reload();
  await expect(student.getByText("2/2 done")).toBeVisible();
  const cert = student.getByRole("link", { name: "View your certificate" });
  await expect(cert).toBeVisible();
  const anon = await browser.newPage();
  await anon.goto((await cert.getAttribute("href"))!);
  await expect(anon.getByText("Kavya Iyer").first()).toBeVisible();
  await expect(anon.getByText("Calm Mind in 7 Days").first()).toBeVisible();
  // Issued at 1:30 am India time on 1 Dec (still 30 Nov in UTC): the page and LinkedIn both say December.
  await db`update course_certificates set issued_at = '2026-11-30T20:00:00Z' where enrollment_id in (select e.id from course_enrollments e join contacts c on c.id = e.contact_id where c.email = ${email})`;
  await anon.reload();
  await expect(anon.getByText("1 December 2026")).toBeVisible();
  const linkedIn = new URL((await anon.getByRole("link", { name: "Add to LinkedIn" }).getAttribute("href"))!);
  expect([linkedIn.searchParams.get("issueYear"), linkedIn.searchParams.get("issueMonth")]).toEqual(["2026", "12"]);

  // The admin sees the student's progress and quiz result.
  const [progress] = await db`select count(*)::int n from lesson_progress lp join course_enrollments e on e.id = lp.enrollment_id join contacts c on c.id = e.contact_id where c.email = ${email}`;
  expect(progress!.n).toBe(2);
  await page.goto(`/s/${subAccountId}/courses/${courseId}?tab=quizzes`);
  await expect(page.getByText("Kavya Iyer").first()).toBeVisible();

  // Staff remove access: the student can't open the lessons any more.
  await page.goto(`/s/${subAccountId}/courses/${courseId}?tab=students`);
  await page.getByRole("button", { name: "Remove access" }).click();
  await expect(page.getByText(/access removed/)).toBeVisible();
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  await expect(student.getByRole("button", { name: /Mark as complete|Completed/ })).toHaveCount(0);
  await expect(student.getByRole("heading", { name: "Box breathing" })).toHaveCount(0);
});

test("memberships: a course sold as a product; the buyer pays, is enrolled and signs in to it", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Member");
  await page.goto(`/s/${subAccountId}/payments/gateways`);
  await page.getByRole("button", { name: "Connect Razorpay" }).click();
  let dialog = page.getByRole("dialog");
  await dialog.getByLabel("Key id").fill("rzp_test_e2e123");
  await dialog.getByLabel("Key secret").fill("e2e_test_secret");
  await dialog.getByLabel("Webhook secret").fill("e2e_webhook_secret");
  await dialog.getByRole("button", { name: "Check and save" }).click();
  await expect(page.getByRole("button", { name: "Manage Razorpay" })).toBeVisible();

  // A published course with one lesson.
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Yoga Basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  await page.getByRole("dialog").getByLabel("Title").fill("Sun salutation");
  await page.getByRole("dialog").getByRole("button", { name: "Save lesson" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();

  // The product that gives the course.
  await page.goto(`/s/${subAccountId}/payments`);
  await page.getByRole("button", { name: "New product" }).first().click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Yoga Basics course");
  await dialog.getByLabel("Price", { exact: true }).fill("499");
  await dialog.getByLabel("Gives access to course").selectOption({ label: "Yoga Basics" });
  await dialog.getByRole("button", { name: "Create product" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByText("Gives: Yoga Basics")).toBeVisible();
  const [product] = await db`select id from products where sub_account_id = ${subAccountId} and name = 'Yoga Basics course'`;

  // The buyer pays.
  const buyer = await browser.newPage();
  const email = `${unique("yogi")}@gmail.com`;
  await buyer.goto(`/pay/${product!.id}`);
  await buyer.getByLabel(/name/i).first().fill("Arjun Mehta");
  await buyer.getByLabel(/email/i).first().fill(email);
  await buyer.getByLabel(/phone|whatsapp/i).first().fill("98450 12348");
  await buyer.getByRole("button", { name: /pay/i }).first().click();
  await buyer.waitForURL(/localhost:4010\/rzp\//);
  await buyer.getByRole("link", { name: "Pay now" }).click();
  await buyer.waitForURL(/\/pay\/return/);
  await expect(buyer.getByText(/thank|payment received|paid/i).first()).toBeVisible();

  // Enrolled from the order; they sign in and the course is open.
  const enrolled = await eventually(async () => (await db`select e.status, e.source from course_enrollments e join contacts c on c.id = e.contact_id where e.course_id = ${courseId} and c.email = ${email}`)[0], "the enrollment");
  expect(enrolled.status).toBe("active");
  await studentSignIn(buyer, subAccountId, email);
  await buyer.goto(`/learn/${subAccountId}/learning`);
  await expect(buyer.getByText("Yoga Basics").first()).toBeVisible();
  await buyer.goto(`/learn/${subAccountId}/c/${courseId}`);
  await expect(buyer.getByRole("heading", { name: "Sun salutation" })).toBeVisible();
  await expect(buyer.getByRole("button", { name: "Mark as complete" })).toBeVisible();

  // Staff see the student, added by the purchase.
  await page.goto(`/s/${subAccountId}/courses/${courseId}?tab=students`);
  await expect(page.getByText(email)).toBeVisible();
});
