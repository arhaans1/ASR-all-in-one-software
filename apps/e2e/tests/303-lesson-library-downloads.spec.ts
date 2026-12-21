import { expect, test, type Page } from "@playwright/test";
import { AUTH_URL } from "../servers/env";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Library files as lesson downloads (docs/COURSES.md "Library files as downloads"): the team picks a PDF from the
// account's Library in the Course Editor; an enrolled member downloads it through the portal's route (a fresh signed
// link on every click); signed-out visitors and members without the course are refused; renaming or moving the file
// keeps the download working under its new name; deleting it flags the download in the editor and hides it in the
// portal without breaking the lesson.
test("lesson downloads from the Library: attach, download, refuse others, rename and move, deleted warning", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "LessonFiles");
  const agencyId = (await db`select agency_id from sub_accounts where id = ${subAccountId}`)[0]!.agency_id as string;
  const pdfPath = `${subAccountId}/docs/${crypto.randomUUID()}.pdf`;
  const pdfBytes = "%PDF-1.4 e2e bonus workbook";
  // The file in (fake) Storage's private "library" bucket, and its Library row; a video the picker mustn't offer.
  const put = await fetch(`${AUTH_URL}/storage/v1/object/library/${pdfPath}`, { method: "POST", headers: { "content-type": "application/pdf" }, body: pdfBytes });
  expect(put.ok).toBe(true);
  const [pdf] = await db`insert into media_assets ${db([
    { agency_id: agencyId, sub_account_id: subAccountId, folder: "other", bucket: "library", name: "Bonus workbook.pdf", path: pdfPath, mime: "application/pdf", size_bytes: pdfBytes.length },
  ])} returning id`;
  await db`insert into media_assets ${db([
    { agency_id: agencyId, sub_account_id: subAccountId, folder: "other", bucket: "media", name: "Intro clip.mp4", path: `${subAccountId}/other/${crypto.randomUUID()}.mp4`, mime: "video/mp4", size_bytes: 100 },
  ])}`;
  const fileId = pdf!.id as string;

  // The Course Editor: a lesson with the Library PDF as a download.
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Bonus course");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog").filter({ has: page.getByLabel("Lesson notes") });
  await sheet.getByLabel("Title").fill("Worksheets");
  await sheet.getByRole("button", { name: "Add a download from Library" }).click();
  const picker = page.getByRole("dialog", { name: "Add from Library" });
  await expect(picker.getByRole("button", { name: "Pick Bonus workbook.pdf" })).toBeVisible();
  await expect(picker.getByRole("button", { name: /Intro clip/ })).toHaveCount(0);
  await picker.getByRole("button", { name: "Pick Bonus workbook.pdf" }).click();
  await expect(picker).toBeHidden();
  const row = sheet.locator(`[data-library-download="${fileId}"]`);
  await expect(row.getByText("Bonus workbook.pdf")).toBeVisible();
  await expect(row.getByText("PDF", { exact: true })).toBeVisible();
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
  const [lessonRow] = await db`select id, attachments from course_lessons where course_id = ${courseId}`;
  expect(lessonRow!.attachments).toEqual([{ name: "", file_id: fileId }]);
  const lessonId = lessonRow!.id as string;

  // Publish, and give two members access; the second loses it again.
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  const giveAccess = async (email: string, name: string) => {
    await page.getByRole("main").getByRole("link", { name: "Students" }).click();
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Name").fill(name);
    await page.getByRole("button", { name: "Give access" }).click();
    await expect(page.getByText(email)).toBeVisible();
  };
  const memberEmail = `${unique("asha")}@gmail.com`;
  const otherEmail = `${unique("ravi")}@gmail.com`;
  await giveAccess(memberEmail, "Asha Nair");
  await giveAccess(otherEmail, "Ravi Iyer");

  const member = await browser.newPage();
  await studentSignIn(member, subAccountId, memberEmail);
  const other = await browser.newPage();
  await studentSignIn(other, subAccountId, otherEmail);
  await db`update course_enrollments e set status = 'revoked' from contacts c where c.id = e.contact_id and e.course_id = ${courseId} and c.email = ${otherEmail}`;

  // The member downloads it: the lesson's link goes through the portal's route to a fresh signed link.
  const lessonUrl = `/learn/${subAccountId}/c/${courseId}?l=${lessonId}`;
  const openLesson = async (p: Page) => {
    await p.goto(lessonUrl);
    await expect(p.getByRole("heading", { name: "Worksheets" })).toBeVisible();
  };
  await openLesson(member);
  const download = member.locator("[data-library-download]");
  await expect(download).toHaveText(/Bonus workbook\.pdf\s*PDF/);
  const href = (await download.getAttribute("href"))!;
  expect(href).toContain(`/lesson-file?lesson=${lessonId}&file=${fileId}`);
  const first = await member.request.get(href, { maxRedirects: 0 });
  expect(first.status()).toBe(303);
  expect(first.headers()["location"]).toMatch(/\/storage\/v1\/object\/sign\/library\/.+download=Bonus%20workbook\.pdf/);
  expect(first.headers()["cache-control"]).toContain("no-store");
  expect(await (await member.request.get(href)).text()).toBe(pdfBytes);
  // Every click makes a new link.
  const again = await member.request.get(href, { maxRedirects: 0 });
  expect(again.headers()["location"]).not.toBe(first.headers()["location"]);

  // Signed out: 401. A member without the course: 403. Neither gets a link.
  const anon = await browser.newContext();
  const signedOut = await anon.request.get(new URL(href, member.url()).toString(), { maxRedirects: 0 });
  expect(signedOut.status()).toBe(401);
  expect(signedOut.headers()["location"]).toBeUndefined();
  await anon.close();
  const refused = await other.request.get(new URL(href, member.url()).toString(), { maxRedirects: 0 });
  expect(refused.status()).toBe(403);
  expect(refused.headers()["location"]).toBeUndefined();

  // Renamed and moved to another Library folder: the same link still works, under the new name.
  const [folder] = await db`insert into media_folders (agency_id, sub_account_id, name) values (${agencyId}, ${subAccountId}, 'Bonuses') returning id`;
  await db`update media_assets set name = 'Bonus workbook v2.pdf', folder_id = ${folder!.id} where id = ${fileId}`;
  await openLesson(member);
  await expect(download).toHaveText(/Bonus workbook v2\.pdf/);
  const moved = await member.request.get(href, { maxRedirects: 0 });
  expect(moved.status()).toBe(303);
  expect(moved.headers()["location"]).toContain("download=Bonus%20workbook%20v2.pdf");
  expect(await (await member.request.get(href)).text()).toBe(pdfBytes);

  // Deleted from the Library: the editor flags it, the lesson still opens without it, and the link stops working.
  await db`update media_assets set deleted_at = now() where id = ${fileId}`;
  await page.goto(`/s/${subAccountId}/courses/${courseId}`);
  await expect(page.locator("[data-deleted-download]")).toContainText("File deleted from Library");
  await page.getByRole("button", { name: "Worksheets", exact: true }).click();
  await expect(sheet.locator(`[data-library-download="${fileId}"][data-deleted="true"]`).getByText("File deleted from Library")).toBeVisible();
  await expect(sheet.getByRole("button", { name: "Replace the deleted file from Library" })).toBeVisible();
  await openLesson(member);
  await expect(member.locator("[data-library-download]")).toHaveCount(0);
  expect((await member.request.get(href, { maxRedirects: 0 })).status()).toBe(404);
});
