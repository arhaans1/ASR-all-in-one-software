import { expect, test } from "@playwright/test";
import { crc32, deflateSync } from "node:zlib";
import { db, newWorkspace, studentSignIn, unique } from "./helpers";

// Community banners and lesson thumbnails (docs/COMMUNITY.md "Banner", docs/COURSES.md "Lesson thumbnails"): the team
// uploads a banner for a group and gives a lesson a thumbnail; members see both in the portal.

/** A plain-colour PNG (no image library in this package). */
function png(width: number, height: number, rgb: [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])));
    return Buffer.concat([len, Buffer.from(type), data, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr.set([8, 2, 0, 0, 0], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())]);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}

test("a group's uploaded banner and a lesson's thumbnail show in the member portal", async ({ page, browser }) => {
  const { subAccountId } = await newWorkspace(page, "Covers");
  const email = `${unique("asha")}@gmail.com`;

  // A course with a lesson that has a thumbnail (a link here; the banner below is uploaded).
  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Calm Mornings");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  const courseId = /courses\/([0-9a-f-]{36})/.exec(page.url())![1]!;
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Breathe in");
  await sheet.getByLabel(/^Thumbnail/).fill("https://cdn.example.com/breathe.png");
  await expect(sheet.getByRole("img", { name: "Thumbnail preview" })).toBeVisible();
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
  const [stored] = await db`select thumbnail_url from course_lessons where course_id = ${courseId}`;
  expect(stored!.thumbnail_url).toBe("https://cdn.example.com/breathe.png");
  await page.getByRole("main").getByRole("link", { name: "Settings" }).click();
  await page.getByLabel("Visibility").selectOption("published");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.locator("span").getByText("Published", { exact: true })).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Students" }).click();
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Name").fill("Asha Nair");
  await page.getByRole("button", { name: "Give access" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // A group banner: Upload puts the image in the Library and fills the field.
  await page.goto(`/s/${subAccountId}/community`);
  await page.getByRole("button", { name: "New group" }).first().click();
  await page.getByRole("dialog").getByLabel("Name").fill("Morning circle");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/community\/[0-9a-f-]{36}/);
  const groupId = page.url().split("?")[0]!.split("/").pop()!;
  const main = page.getByRole("main");
  await main.getByRole("link", { name: "Settings" }).click();
  await page.getByRole("button", { name: "Publish", exact: true }).click();
  await expect(page.locator("span").getByText("Live", { exact: true })).toBeVisible();
  await page.getByLabel("Upload an image").first().setInputFiles({ name: "banner.png", mimeType: "image/png", buffer: png(160, 40, [20, 120, 200]) });
  await expect(page.getByText("Image uploaded. It's in your Library too.")).toBeVisible();
  await expect(page.getByLabel(/^Cover image/)).toHaveValue(/\/media\/[0-9a-f-]{36}\/lms_banners\/[0-9a-f-]{36}\.png$/);
  const [asset] = await db`select folder from media_assets where sub_account_id = ${subAccountId} and name = 'banner.png'`;
  expect(asset!.folder).toBe("lms_banners");
  // (Saving needs an https address: in production the Library's public addresses are https; here storage is http.)
  const bannerUrl = "https://cdn.example.com/morning-banner.png";
  await page.getByLabel(/^Cover image/).fill(bannerUrl);
  await page.getByRole("button", { name: "Save details" }).click();
  await expect(page.getByRole("img", { name: "Current cover image" })).toBeVisible();
  await expect.poll(async () => (await db`select cover_image_url from communities where id = ${groupId}`)[0]?.cover_image_url).toBe(bannerUrl);
  await main.getByRole("link", { name: "Members" }).click();
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Name").fill("Asha Nair");
  await page.getByRole("button", { name: "Add member" }).click();
  await expect(page.getByText(email)).toBeVisible();

  // The member sees the banner on the group and the thumbnail beside the lesson.
  const student = await browser.newPage();
  await studentSignIn(student, subAccountId, email);
  await student.goto(`/learn/${subAccountId}/groups/${groupId}`);
  const banner = student.getByTestId("community-banner");
  await expect(banner).toBeVisible();
  expect(await banner.getAttribute("style")).toContain(bannerUrl);
  await student.goto(`/learn/${subAccountId}/c/${courseId}`);
  const thumb = student.locator("[data-lesson-thumb]").first();
  await expect(thumb).toBeAttached();
  expect(await thumb.getAttribute("style")).toContain("https://cdn.example.com/breathe.png");
});
