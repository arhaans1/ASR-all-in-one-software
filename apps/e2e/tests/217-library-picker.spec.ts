import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

// "Add from Library" on media fields: the picker lists only the account's public images or videos (never private
// documents or archived files), searches by name, and picking fills the field with the file's public address.
test("Add from Library: pick a lesson video and a course cover from the Library", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "Picker");
  const agencyId = (await db`select agency_id from sub_accounts where id = ${subAccountId}`)[0]!.agency_id as string;
  const file = (name: string, ext: string, mime: string, bucket = "media", deleted = false) => ({
    agency_id: agencyId,
    sub_account_id: subAccountId,
    folder: "other",
    bucket,
    name,
    path: `${subAccountId}/${bucket === "library" ? "docs" : "other"}/${crypto.randomUUID()}.${ext}`,
    mime,
    size_bytes: 1000,
    deleted_at: deleted ? new Date() : null,
  });
  await db`insert into media_assets ${db([
    file("Welcome clip.mp4", "mp4", "video/mp4"),
    file("Second take.mov", "mov", "video/quicktime"),
    file("Course banner.png", "png", "image/png"),
    file("Old banner.png", "png", "image/png", "media", true),
    file("Brochure.pdf", "pdf", "application/pdf", "library"),
  ])}`;

  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Picker course");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  // A lesson's video: only videos are offered.
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog").filter({ has: page.getByLabel("Lesson notes") });
  await sheet.getByLabel("Title").fill("Welcome");
  await sheet.getByRole("button", { name: "Add from Library" }).click();
  const picker = page.getByRole("dialog", { name: "Add from Library" });
  await expect(picker.getByRole("button", { name: "Pick Welcome clip.mp4" })).toBeVisible();
  await expect(picker.getByRole("button", { name: "Pick Second take.mov" })).toBeVisible();
  await expect(picker.getByRole("button", { name: /Pick Course banner/ })).toHaveCount(0);
  await expect(picker.getByRole("button", { name: /Brochure/ })).toHaveCount(0);
  await picker.getByLabel("Search the Library").fill("welcome");
  await expect(picker.getByRole("button", { name: "Pick Second take.mov" })).toBeHidden();
  await picker.getByRole("button", { name: "Pick Welcome clip.mp4" }).click();
  await expect(picker).toBeHidden();
  await expect(sheet.getByLabel("Video link")).toHaveValue(/\/media\/[0-9a-f-]{36}\/other\/[0-9a-f-]{36}\.mp4$/);
  // (Saving needs an https address: in production the Library's public addresses are https; here storage is http.)
  await page.goto(`/s/${subAccountId}/courses/${courseId}`);

  // The course cover: only images, never an archived one.
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Add from Library" }).click();
  await expect(picker.getByRole("button", { name: "Pick Course banner.png" })).toBeVisible();
  await expect(picker.getByRole("button", { name: /Old banner|Welcome clip/ })).toHaveCount(0);
  await picker.getByRole("button", { name: "Pick Course banner.png" }).click();
  await expect(page.getByLabel(/^Cover image/)).toHaveValue(/\/media\/[0-9a-f-]{36}\/other\/[0-9a-f-]{36}\.png$/);
});
