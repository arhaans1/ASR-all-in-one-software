import { expect, test } from "@playwright/test";
import { db, newWorkspace } from "./helpers";

const DRIVE = "https://drive.google.com/file/d/1AbCdEfGhIjKlMn_op-QrStUv/view?usp=sharing";

// Evergreen webinars (and paid VSLs) take a Library MP4, YouTube or Vimeo, not Google Drive (docs/FUNNELS.md
// "Videos for VSLs and webinars"): the field warns and saving refuses.
test("evergreen webinar video: a Google Drive link is refused, Add from Library is offered, YouTube saves", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "NoDrive");
  await page.goto(`/s/${subAccountId}/webinars`);
  await page.getByRole("button", { name: "New webinar" }).first().click();
  await page.getByRole("dialog").getByLabel("Title").fill("Evergreen class");
  await page.getByRole("dialog").getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/webinars\/[0-9a-f-]{36}/);
  const webinarId = /webinars\/([0-9a-f-]{36})/.exec(page.url())![1]!;

  await page.getByLabel(/^Video link/).fill(DRIVE);
  await expect(page.locator("[data-drive-video]")).toContainText("Google Drive videos aren't supported for VSLs and webinars");
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.getByText(/Google Drive videos aren't supported/).last()).toBeVisible();
  expect((await db`select video_url from webinars where id = ${webinarId}`)[0]!.video_url ?? "").toBe("");

  // "Add from Library" offers the account's videos only.
  await page.getByLabel(/^Video link/).locator("xpath=..").getByRole("button", { name: "Add from Library" }).click();
  const picker = page.getByRole("dialog", { name: "Add from Library" });
  await expect(picker).toContainText("No videos here yet.");
  await page.keyboard.press("Escape");
  await expect(picker).toBeHidden();

  await page.getByLabel(/^Video link/).fill("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  await expect(page.locator("[data-drive-video]")).toHaveCount(0);
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect.poll(async () => (await db`select video_url from webinars where id = ${webinarId}`)[0]!.video_url).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
});
