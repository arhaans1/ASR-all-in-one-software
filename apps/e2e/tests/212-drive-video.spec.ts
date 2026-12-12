import { expect, test } from "@playwright/test";
import { newWorkspace } from "./helpers";

const ID = "1AbCdEfGhIjKlMn_op-QrStUvWxYz";

// A Google Drive link plays in the browser's own player, straight from Google (no Drive frame or pop-out button). When
// Google won't stream it (not shared publicly, or its download limit), the player switches to Drive's own player.
// The test browser can't reach Google, so its answers are stubbed here.
test("Google Drive video: native player first, Drive's player when Google refuses the stream; the editor checks the link", async ({ page }) => {
  const { subAccountId } = await newWorkspace(page, "DriveVideo");
  let release: (status: number) => void = () => {};
  const answered = new Promise<number>((resolve) => (release = resolve));
  await page.route("https://drive.usercontent.google.com/**", async (route) => {
    const status = await answered;
    await route.fulfill({ status, contentType: "text/html", body: "<html>Sign in</html>" });
  });
  await page.route("https://drive.google.com/**", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>Drive player</body></html>" }));

  await page.goto(`/s/${subAccountId}/courses`);
  await page.getByRole("button", { name: "New course" }).first().click();
  await page.getByRole("dialog").getByLabel("Course name").fill("Fertility basics");
  await page.getByRole("dialog").getByRole("button", { name: "Create course" }).click();
  await page.waitForURL(/courses\/[0-9a-f-]{36}/);
  await page.getByRole("button", { name: "Add lesson" }).first().click();
  const sheet = page.getByRole("dialog");
  await sheet.getByLabel("Title").fill("Welcome");
  await sheet.getByLabel("Video link").fill(`https://drive.google.com/file/d/${ID}/view?usp=sharing`);

  // The preview plays the file itself, from Google's download address: no Drive frame.
  const video = sheet.locator("video");
  await expect(video).toHaveAttribute("src", `https://drive.usercontent.google.com/download?id=${ID}&export=download&confirm=t`);
  await expect(sheet.locator("iframe")).toHaveCount(0);
  // The hint under the field checks the link on the server (it can't reach Google here either, so it can't tell).
  await expect(sheet.getByTestId("video-link-check")).toBeVisible();
  await expect(sheet.getByTestId("video-link-check")).not.toHaveText("Checking the Google Drive video…", { timeout: 20_000 });

  // Google refuses the stream (a sign-in page): Drive's own player takes over instead of a black box.
  release(403);
  await expect(sheet.locator("iframe")).toHaveAttribute("src", `https://drive.google.com/file/d/${ID}/preview`);
  await expect(video).toHaveCount(0);

  // The lesson saves with the link as pasted.
  await sheet.getByRole("button", { name: "Save lesson" }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByText("Welcome")).toBeVisible();
});
